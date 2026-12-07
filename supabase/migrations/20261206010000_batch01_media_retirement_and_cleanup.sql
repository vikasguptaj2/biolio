-- =============================================================================
-- BIOLIO BATCH 01 — TRANSACTIONAL MEDIA RETIREMENT & BOUNDED CLEANUP COORDINATION
-- File: supabase/migrations/20261206010000_batch01_media_retirement_and_cleanup.sql
--
-- Purpose & Scope:
--   1. Coordinates media retirement, Studio persistence, publication, and
--      upload finalization on a shared per-workspace PostgreSQL transaction
--      boundary (`pg_advisory_xact_lock` + deterministic `FOR UPDATE` row locking).
--   2. Resolves all draft and current published-snapshot media references inside
--      PostgreSQL without PostgREST row-cap truncation (covering avatar, cover,
--      gallery, collaboration logos, blog covers, and TipTap inline image URLs).
--   3. Coordinates abandoned upload cleanup (`claim_stale_media_upload_intents`
--      with `SKIP LOCKED` and bounded claim lease) so `/api/jobs/purge` never
--      deletes unprocessed or provider-failed reservations, never races with
--      `finalize_media_upload`, and `reserve_media_upload` never orphans
--      unfinalized Cloudinary uploads.
-- =============================================================================

BEGIN;

-- 1. Schema support for bounded, crash-safe stale intent claiming
ALTER TABLE public.media_upload_intents
  ADD COLUMN IF NOT EXISTS cleanup_claimed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_media_upload_intents_created_at
  ON public.media_upload_intents (created_at, id);

CREATE INDEX IF NOT EXISTS idx_media_assets_workspace_lifecycle
  ON public.media_assets (workspace_id, lifecycle_state, updated_at, id);

-- 2. Keep unfinalized stale intents intact for `/api/jobs/purge` Cloudinary destruction;
--    only prune >1 day intents that already finalized into `media_assets`.
CREATE OR REPLACE FUNCTION public.reserve_media_upload(
  p_workspace uuid,
  p_actor uuid,
  p_purpose text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  ticket uuid;
BEGIN
  PERFORM 1 FROM public.workspaces WHERE id = p_workspace FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace unavailable';
  END IF;

  DELETE FROM public.media_upload_intents mui
   WHERE mui.workspace_id = p_workspace
     AND mui.created_at < now() - interval '1 day'
     AND EXISTS (
       SELECT 1 FROM public.media_assets ma WHERE ma.id = mui.id
     );

  IF (
    SELECT count(*)
      FROM public.media_upload_intents
     WHERE workspace_id = p_workspace
       AND created_at >= now() - interval '1 hour'
  ) >= 40 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.media_upload_intents (workspace_id, actor_id, purpose)
  VALUES (p_workspace, p_actor, p_purpose)
  RETURNING id INTO ticket;

  RETURN ticket;
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_media_upload(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_media_upload(uuid, uuid, text) TO service_role;

-- 3. Claim a bounded batch of expired upload intents without dropping >50 or failed rows
CREATE OR REPLACE FUNCTION public.claim_stale_media_upload_intents(
  p_older_than timestamptz,
  p_limit integer DEFAULT 50
)
RETURNS TABLE(id uuid, workspace_id uuid, purpose text, has_media_asset boolean)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: maintenance claim requires service_role.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidate AS (
    SELECT i.id
      FROM public.media_upload_intents i
     WHERE i.created_at < p_older_than
       AND (
         i.cleanup_claimed_at IS NULL
         OR i.cleanup_claimed_at < pg_catalog.clock_timestamp() - interval '5 minutes'
       )
     ORDER BY i.created_at ASC, i.id ASC
     FOR UPDATE OF i SKIP LOCKED
     LIMIT v_limit
  ),
  claimed AS (
    UPDATE public.media_upload_intents mui
       SET cleanup_claimed_at = pg_catalog.clock_timestamp()
      FROM candidate c
     WHERE mui.id = c.id
     RETURNING mui.id, mui.workspace_id, mui.purpose, mui.created_at
  )
  SELECT
    cl.id,
    cl.workspace_id,
    cl.purpose,
    EXISTS (
      SELECT 1 FROM public.media_assets ma WHERE ma.id = cl.id
    ) AS has_media_asset
  FROM claimed cl
  ORDER BY cl.created_at ASC, cl.id ASC;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_stale_media_upload_intents(timestamptz, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_stale_media_upload_intents(timestamptz, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.release_failed_media_upload_intents(p_ids uuid[])
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: maintenance release requires service_role.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.media_upload_intents
     SET cleanup_claimed_at = NULL
   WHERE id = ANY(COALESCE(p_ids, ARRAY[]::uuid[]));
END;
$$;
REVOKE ALL ON FUNCTION public.release_failed_media_upload_intents(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_failed_media_upload_intents(uuid[]) TO service_role;

-- 4. Pure SQL helpers for safe UUID parsing & TipTap inline media extraction
CREATE OR REPLACE FUNCTION public.try_parse_uuid(p_text text)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_text ~* '^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN p_text::uuid
    ELSE NULL
  END;
$$;

CREATE OR REPLACE FUNCTION public.extract_inline_media_asset_ids(p_content jsonb)
RETURNS SETOF uuid
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  WITH RECURSIVE nodes(node) AS (
    SELECT p_content
     WHERE p_content IS NOT NULL
       AND pg_catalog.jsonb_typeof(p_content) = 'object'
    UNION ALL
    SELECT elem.val
      FROM nodes n
      CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
        CASE
          WHEN pg_catalog.jsonb_typeof(n.node -> 'content') = 'array' THEN n.node -> 'content'
          ELSE '[]'::jsonb
        END
      ) AS elem(val)
     WHERE pg_catalog.jsonb_typeof(elem.val) = 'object'
  )
  SELECT DISTINCT (
    pg_catalog.regexp_match(
      n.node #>> '{attrs,src}',
      '^/api/media/assets/([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$',
      'i'
    )
  )[1]::uuid
    FROM nodes n
   WHERE n.node ->> 'type' = 'image'
     AND (n.node #>> '{attrs,src}') ~* '^/api/media/assets/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$';
$$;

-- 5. Complete non-truncated workspace reference scanner (draft + current live snapshot)
CREATE OR REPLACE FUNCTION public.get_workspace_media_references(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.bio_profiles%ROWTYPE;
  v_snapshot jsonb := NULL;
  v_draft_ids uuid[];
  v_live_ids uuid[];
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: media reference inspection requires service_role.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile
    FROM public.bio_profiles
   WHERE workspace_id = p_workspace_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('draftIds', '[]'::jsonb, 'liveIds', '[]'::jsonb);
  END IF;

  SELECT COALESCE(array_agg(DISTINCT ref_id), ARRAY[]::uuid[])
    INTO v_draft_ids
    FROM (
      SELECT v_profile.avatar_media_id AS ref_id
       WHERE v_profile.avatar_media_id IS NOT NULL
      UNION
      SELECT v_profile.cover_media_id AS ref_id
       WHERE v_profile.cover_media_id IS NOT NULL
      UNION
      SELECT g.media_asset_id AS ref_id
        FROM public.bio_gallery_items g
       WHERE g.workspace_id = p_workspace_id
         AND g.media_asset_id IS NOT NULL
      UNION
      SELECT c.logo_media_id AS ref_id
        FROM public.bio_collaborations c
       WHERE c.workspace_id = p_workspace_id
         AND c.logo_media_id IS NOT NULL
      UNION
      SELECT b.cover_media_id AS ref_id
        FROM public.bio_blog_posts b
       WHERE b.workspace_id = p_workspace_id
         AND b.cover_media_id IS NOT NULL
      UNION
      SELECT inline_id AS ref_id
        FROM public.bio_blog_posts b
        CROSS JOIN LATERAL public.extract_inline_media_asset_ids(b.content_json) AS inline_id
       WHERE b.workspace_id = p_workspace_id
    ) draft_refs
   WHERE ref_id IS NOT NULL;

  IF v_profile.is_published IS TRUE AND v_profile.current_published_version_id IS NOT NULL THEN
    SELECT pv.snapshot_payload
      INTO v_snapshot
      FROM public.bio_published_versions pv
     WHERE pv.id = v_profile.current_published_version_id
       AND pv.workspace_id = p_workspace_id
       AND pv.bio_profile_id = v_profile.id;
  END IF;

  IF v_snapshot IS NOT NULL THEN
    SELECT COALESCE(array_agg(DISTINCT ref_id), ARRAY[]::uuid[])
      INTO v_live_ids
      FROM (
        SELECT public.try_parse_uuid(v_snapshot #>> '{profile,avatar_media_id}') AS ref_id
        UNION
        SELECT public.try_parse_uuid(v_snapshot #>> '{profile,cover_media_id}') AS ref_id
        UNION
        SELECT public.try_parse_uuid(g.elem ->> 'media_asset_id') AS ref_id
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(v_snapshot -> 'gallery') = 'array' THEN v_snapshot -> 'gallery' ELSE '[]'::jsonb END
          ) g(elem)
        UNION
        SELECT public.try_parse_uuid(c.elem ->> 'logo_media_id') AS ref_id
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(v_snapshot -> 'collaborations') = 'array' THEN v_snapshot -> 'collaborations' ELSE '[]'::jsonb END
          ) c(elem)
        UNION
        SELECT public.try_parse_uuid(b.elem ->> 'cover_media_id') AS ref_id
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(v_snapshot -> 'blog_posts') = 'array' THEN v_snapshot -> 'blog_posts' ELSE '[]'::jsonb END
          ) b(elem)
        UNION
        SELECT inline_id AS ref_id
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(v_snapshot -> 'blog_posts') = 'array' THEN v_snapshot -> 'blog_posts' ELSE '[]'::jsonb END
          ) b(elem)
          CROSS JOIN LATERAL public.extract_inline_media_asset_ids(b.elem -> 'content_json') AS inline_id
      ) live_refs
     WHERE ref_id IS NOT NULL;
  ELSE
    v_live_ids := ARRAY[]::uuid[];
  END IF;

  RETURN jsonb_build_object(
    'draftIds', pg_catalog.to_jsonb(COALESCE(v_draft_ids, ARRAY[]::uuid[])),
    'liveIds', pg_catalog.to_jsonb(COALESCE(v_live_ids, ARRAY[]::uuid[]))
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_workspace_media_references(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_workspace_media_references(uuid) TO service_role;

-- 6. Atomic transaction boundary for finalize_media_upload vs purge & retirement
CREATE OR REPLACE FUNCTION public.finalize_media_upload(
  p_id uuid,
  p_workspace_id uuid,
  p_actor_id uuid,
  p_purpose text,
  p_alt_text text,
  p_cloudinary_asset_id text,
  p_cloudinary_public_id text,
  p_format text,
  p_bytes integer,
  p_width integer,
  p_height integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_asset public.media_assets%ROWTYPE;
  v_intent public.media_upload_intents%ROWTYPE;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: media finalization requires service_role.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('biolio_bio_media:' || p_workspace_id::text, 0));

  SELECT * INTO v_asset
    FROM public.media_assets
   WHERE id = p_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_asset.workspace_id <> p_workspace_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'VALIDATION_ERROR', 'message', 'Cloudinary asset conflict detected for this workspace.');
    END IF;
    IF v_asset.lifecycle_state IN ('pending_delete', 'deleted') THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ASSET_RETIRED', 'message', 'This image asset has already been removed. Upload a new image instead.');
    END IF;
    IF v_asset.uploaded_by = p_actor_id
       AND v_asset.cloudinary_public_id = p_cloudinary_public_id
       AND v_asset.lifecycle_state IN ('finalized', 'published') THEN
      RETURN jsonb_build_object(
        'ok', true,
        'mediaAsset', jsonb_build_object(
          'id', v_asset.id,
          'alt_text', v_asset.alt_text,
          'secure_url', v_asset.secure_url,
          'purpose', v_asset.purpose,
          'resource_type', v_asset.resource_type,
          'format', v_asset.format,
          'bytes', v_asset.bytes,
          'width', v_asset.width,
          'height', v_asset.height
        )
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'VALIDATION_ERROR', 'message', 'Cloudinary asset conflict detected for this workspace.');
  END IF;

  SELECT * INTO v_intent
    FROM public.media_upload_intents
   WHERE id = p_id
     AND workspace_id = p_workspace_id
     AND actor_id = p_actor_id
     AND purpose = p_purpose
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'RESERVATION_NOT_FOUND', 'message', 'Could not verify this upload reservation.');
  END IF;

  IF v_intent.cleanup_claimed_at IS NOT NULL OR v_intent.created_at < pg_catalog.clock_timestamp() - interval '1 day' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ASSET_RETIRED', 'message', 'This upload reservation expired during cleanup. Upload the image again.');
  END IF;

  INSERT INTO public.media_assets (
    id,
    workspace_id,
    uploaded_by,
    alt_text,
    purpose,
    cloudinary_asset_id,
    cloudinary_public_id,
    resource_type,
    delivery_type,
    format,
    bytes,
    width,
    height,
    secure_url,
    lifecycle_state
  ) VALUES (
    p_id,
    p_workspace_id,
    p_actor_id,
    COALESCE(p_alt_text, ''),
    p_purpose,
    p_cloudinary_asset_id,
    p_cloudinary_public_id,
    'image',
    'authenticated',
    p_format,
    p_bytes,
    p_width,
    p_height,
    '/api/media/assets/' || p_id::text,
    'finalized'
  )
  RETURNING * INTO v_asset;

  RETURN jsonb_build_object(
    'ok', true,
    'mediaAsset', jsonb_build_object(
      'id', v_asset.id,
      'alt_text', v_asset.alt_text,
      'secure_url', v_asset.secure_url,
      'purpose', v_asset.purpose,
      'resource_type', v_asset.resource_type,
      'format', v_asset.format,
      'bytes', v_asset.bytes,
      'width', v_asset.width,
      'height', v_asset.height
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.finalize_media_upload(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_media_upload(uuid, uuid, uuid, text, text, text, text, text, integer, integer, integer) TO service_role;

-- 7. Atomic transaction boundary for reference check + transition to pending_delete
CREATE OR REPLACE FUNCTION public.begin_media_asset_retirement(
  p_workspace_id uuid,
  p_asset_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_asset public.media_assets%ROWTYPE;
  v_profile public.bio_profiles%ROWTYPE;
  v_refs jsonb;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: media retirement requires service_role.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_asset_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'not_found');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('biolio_bio_media:' || p_workspace_id::text, 0));

  SELECT * INTO v_profile
    FROM public.bio_profiles
   WHERE workspace_id = p_workspace_id
   FOR UPDATE;

  SELECT * INTO v_asset
    FROM public.media_assets
   WHERE id = p_asset_id
     AND workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND OR v_asset.resource_type <> 'image' THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'not_found');
  END IF;

  IF v_asset.lifecycle_state = 'deleted' THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'deleted', 'alreadyDeleted', true, 'providerDeleted', true);
  END IF;

  IF v_asset.lifecycle_state = 'pending_delete' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'marked_pending_delete',
      'id', v_asset.id,
      'cloudinary_public_id', v_asset.cloudinary_public_id
    );
  END IF;

  IF v_asset.lifecycle_state NOT IN ('finalized', 'published') THEN
    RETURN jsonb_build_object('ok', true, 'outcome', 'not_found');
  END IF;

  v_refs := public.get_workspace_media_references(p_workspace_id);

  IF COALESCE(v_refs -> 'liveIds', '[]'::jsonb) @> pg_catalog.to_jsonb(p_asset_id::text) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'in_use',
      'scope', 'live',
      'message', 'This image is still used on your live published website. Remove it from your site and publish changes before deleting it.'
    );
  END IF;

  IF COALESCE(v_refs -> 'draftIds', '[]'::jsonb) @> pg_catalog.to_jsonb(p_asset_id::text) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'outcome', 'in_use',
      'scope', 'draft',
      'message', 'This image is still used in your website or article draft. Detach or remove it from the draft before deleting it.'
    );
  END IF;

  UPDATE public.media_assets
     SET lifecycle_state = 'pending_delete',
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = v_asset.id
     AND workspace_id = p_workspace_id
     AND lifecycle_state IN ('finalized', 'published');

  RETURN jsonb_build_object(
    'ok', true,
    'outcome', 'marked_pending_delete',
    'id', v_asset.id,
    'cloudinary_public_id', v_asset.cloudinary_public_id
  );
END;
$$;
REVOKE ALL ON FUNCTION public.begin_media_asset_retirement(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_media_asset_retirement(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_media_asset_retirement(
  p_workspace_id uuid,
  p_asset_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_asset public.media_assets%ROWTYPE;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: media deletion completion requires service_role.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('biolio_bio_media:' || p_workspace_id::text, 0));

  SELECT * INTO v_asset
    FROM public.media_assets
   WHERE id = p_asset_id
     AND workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'transitioned', false);
  END IF;

  IF v_asset.lifecycle_state = 'pending_delete' THEN
    UPDATE public.media_assets
       SET lifecycle_state = 'deleted',
           updated_at = pg_catalog.clock_timestamp()
     WHERE id = p_asset_id
       AND workspace_id = p_workspace_id
       AND lifecycle_state = 'pending_delete';
    RETURN jsonb_build_object('ok', true, 'transitioned', true);
  END IF;

  RETURN jsonb_build_object('ok', true, 'transitioned', false);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_media_asset_retirement(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_media_asset_retirement(uuid, uuid) TO service_role;

-- 8. Coordinate `save_bio_studio` with media_assets lifecycle state & locking
CREATE OR REPLACE FUNCTION public.save_bio_studio(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_expected_draft_version integer,
  p_profile jsonb,
  p_links jsonb,
  p_gallery jsonb,
  p_collaborations jsonb,
  p_blog_posts jsonb,
  p_publish boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.bio_profiles%ROWTYPE;
  v_result jsonb;
  v_ids jsonb := '{}';
  v_avatar_id uuid;
  v_cover_id uuid;
  v_elem jsonb;
  v_ref_id uuid;
  v_inline_id uuid;
  v_req_ids uuid[] := ARRAY[]::uuid[];
  v_req_purposes text[] := ARRAY[]::text[];
  v_distinct_ids uuid[];
  v_bad_ref boolean := false;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'FORBIDDEN: studio writes must use the authenticated server.';
  END IF;

  IF p_links IS NOT NULL AND pg_catalog.jsonb_array_length(p_links) > 100
    OR p_gallery IS NOT NULL AND pg_catalog.jsonb_array_length(p_gallery) > 200
    OR p_collaborations IS NOT NULL AND pg_catalog.jsonb_array_length(p_collaborations) > 100
    OR p_blog_posts IS NOT NULL AND pg_catalog.jsonb_array_length(p_blog_posts) > 100 THEN
    RAISE EXCEPTION 'Studio collection capacity exceeded.';
  END IF;
  IF p_publish IS TRUE THEN
    RAISE EXCEPTION 'Use the explicit publication operation.';
  END IF;

  IF p_actor_id IS NULL OR NOT EXISTS (
    SELECT 1
      FROM public.workspaces w
      JOIN public.user_profiles up ON up.id = w.owner_id
     WHERE w.id = p_workspace_id
       AND w.status IN ('active', 'past_due')
       AND up.account_status = 'active'
       AND (
         w.owner_id = p_actor_id
         OR EXISTS (
           SELECT 1 FROM public.workspace_members wm
            WHERE wm.workspace_id = w.id
              AND wm.user_id = p_actor_id
              AND wm.status = 'active'
              AND wm.role IN ('owner', 'admin', 'editor')
         )
       )
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN: active workspace membership is required.';
  END IF;

  IF p_profile IS NULL OR pg_catalog.jsonb_typeof(p_profile) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PROFILE: profile payload must be an object.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('biolio_bio_media:' || p_workspace_id::text, 0));

  SELECT * INTO v_profile
    FROM public.bio_profiles
   WHERE workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Bio profile does not exist.';
  END IF;

  IF v_profile.draft_version IS DISTINCT FROM p_expected_draft_version THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'CONFLICT',
      'message', 'This website changed in another session. Reload it before saving.'
    );
  END IF;

  IF p_profile ? 'avatar_media_id' THEN
    IF NULLIF(p_profile ->> 'avatar_media_id', '') IS NOT NULL THEN
      v_avatar_id := public.try_parse_uuid(p_profile ->> 'avatar_media_id');
      IF v_avatar_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVALID_MEDIA_REFERENCE', 'message', 'Choose a finalized image uploaded for your profile avatar.');
      END IF;
      v_req_ids := array_append(v_req_ids, v_avatar_id);
      v_req_purposes := array_append(v_req_purposes, 'avatar');
    END IF;
  ELSIF v_profile.avatar_media_id IS NOT NULL THEN
    v_req_ids := array_append(v_req_ids, v_profile.avatar_media_id);
    v_req_purposes := array_append(v_req_purposes, 'avatar');
  END IF;

  IF p_profile ? 'cover_media_id' THEN
    IF NULLIF(p_profile ->> 'cover_media_id', '') IS NOT NULL THEN
      v_cover_id := public.try_parse_uuid(p_profile ->> 'cover_media_id');
      IF v_cover_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'code', 'INVALID_MEDIA_REFERENCE', 'message', 'Choose a finalized image uploaded for your cover image.');
      END IF;
      v_req_ids := array_append(v_req_ids, v_cover_id);
      v_req_purposes := array_append(v_req_purposes, 'cover');
    END IF;
  ELSIF v_profile.cover_media_id IS NOT NULL THEN
    v_req_ids := array_append(v_req_ids, v_profile.cover_media_id);
    v_req_purposes := array_append(v_req_purposes, 'cover');
  END IF;

  IF p_gallery IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_gallery) <> 'array' THEN
      RAISE EXCEPTION 'INVALID_GALLERY: expected an array.';
    END IF;
    FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(p_gallery) LOOP
      IF NULLIF(v_elem ->> 'media_asset_id', '') IS NOT NULL THEN
        v_ref_id := public.try_parse_uuid(v_elem ->> 'media_asset_id');
        IF v_ref_id IS NULL THEN
          RETURN jsonb_build_object('ok', false, 'code', 'INVALID_MEDIA_REFERENCE', 'message', 'A portfolio image must be a finalized upload from this workspace.');
        END IF;
        v_req_ids := array_append(v_req_ids, v_ref_id);
        v_req_purposes := array_append(v_req_purposes, 'gallery');
      END IF;
    END LOOP;
  END IF;

  IF p_collaborations IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_collaborations) <> 'array' THEN
      RAISE EXCEPTION 'INVALID_COLLABORATIONS: expected an array.';
    END IF;
    FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(p_collaborations) LOOP
      IF v_elem ? 'logo_media_id' AND NULLIF(v_elem ->> 'logo_media_id', '') IS NOT NULL THEN
        v_ref_id := public.try_parse_uuid(v_elem ->> 'logo_media_id');
        IF v_ref_id IS NULL THEN
          RETURN jsonb_build_object('ok', false, 'code', 'INVALID_MEDIA_REFERENCE', 'message', 'Select a matching collaboration image from your workspace.');
        END IF;
        v_req_ids := array_append(v_req_ids, v_ref_id);
        v_req_purposes := array_append(v_req_purposes, 'collab_logo');
      END IF;
    END LOOP;
  END IF;

  IF p_blog_posts IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(p_blog_posts) <> 'array' THEN
      RAISE EXCEPTION 'INVALID_BLOG: expected an array.';
    END IF;
    FOR v_elem IN SELECT value FROM pg_catalog.jsonb_array_elements(p_blog_posts) LOOP
      IF v_elem ? 'cover_media_id' AND NULLIF(v_elem ->> 'cover_media_id', '') IS NOT NULL THEN
        v_ref_id := public.try_parse_uuid(v_elem ->> 'cover_media_id');
        IF v_ref_id IS NULL THEN
          RETURN jsonb_build_object('ok', false, 'code', 'INVALID_MEDIA_REFERENCE', 'message', 'Select a matching article cover image from your workspace.');
        END IF;
        v_req_ids := array_append(v_req_ids, v_ref_id);
        v_req_purposes := array_append(v_req_purposes, 'blog_cover');
      END IF;
      FOR v_inline_id IN SELECT public.extract_inline_media_asset_ids(v_elem -> 'content_json') LOOP
        v_req_ids := array_append(v_req_ids, v_inline_id);
        v_req_purposes := array_append(v_req_purposes, NULL::text);
      END LOOP;
    END LOOP;
  END IF;

  IF pg_catalog.cardinality(v_req_ids) > 0 THEN
    SELECT array_agg(DISTINCT x ORDER BY x)
      INTO v_distinct_ids
      FROM unnest(v_req_ids) AS x;

    PERFORM 1
      FROM public.media_assets ma
     WHERE ma.id = ANY(v_distinct_ids)
     ORDER BY ma.id
     FOR UPDATE;

    SELECT EXISTS (
      SELECT 1
        FROM unnest(v_req_ids, v_req_purposes) AS req(id, required_purpose)
        LEFT JOIN public.media_assets ma
          ON ma.id = req.id
         AND ma.workspace_id = p_workspace_id
         AND ma.resource_type = 'image'
         AND ma.lifecycle_state IN ('finalized', 'published')
         AND (req.required_purpose IS NULL OR ma.purpose = req.required_purpose)
       WHERE ma.id IS NULL
    ) INTO v_bad_ref;

    IF v_bad_ref THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'INVALID_MEDIA_REFERENCE',
        'message', 'One of the selected images has been removed or deleted. Choose another image and save again.'
      );
    END IF;
  END IF;

  v_result := public.save_bio_studio_v1(
    p_workspace_id,
    p_actor_id,
    p_expected_draft_version,
    p_profile,
    p_links,
    p_gallery,
    p_collaborations,
    p_blog_posts,
    false
  );

  IF v_result ->> 'ok' = 'true' AND p_collaborations IS NOT NULL THEN
    UPDATE public.bio_collaborations c
       SET logo_media_id = NULLIF(i ->> 'logo_media_id', '')::uuid
      FROM pg_catalog.jsonb_array_elements(p_collaborations) i
     WHERE c.workspace_id = p_workspace_id
       AND c.position = (i ->> 'position')::integer
       AND i ? 'logo_media_id';
  END IF;

  IF v_result ->> 'ok' = 'true' THEN
    IF p_links IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object(
        'links',
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'position', position) ORDER BY position), '[]') FROM public.bio_links WHERE workspace_id = p_workspace_id)
      );
    END IF;
    IF p_gallery IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object(
        'gallery',
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'position', position) ORDER BY position), '[]') FROM public.bio_gallery_items WHERE workspace_id = p_workspace_id)
      );
    END IF;
    IF p_collaborations IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object(
        'collaborations',
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'position', position) ORDER BY position), '[]') FROM public.bio_collaborations WHERE workspace_id = p_workspace_id)
      );
    END IF;
    IF p_blog_posts IS NOT NULL THEN
      v_ids := v_ids || jsonb_build_object(
        'blogPosts',
        (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'slug', slug) ORDER BY slug), '[]') FROM public.bio_blog_posts WHERE workspace_id = p_workspace_id)
      );
    END IF;
  END IF;

  RETURN v_result || jsonb_build_object('savedIds', v_ids);
END;
$$;
REVOKE ALL ON FUNCTION public.save_bio_studio(uuid, uuid, integer, jsonb, jsonb, jsonb, jsonb, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_bio_studio(uuid, uuid, integer, jsonb, jsonb, jsonb, jsonb, jsonb, boolean) TO service_role;

-- 9. Coordinate `change_bio_publication` under same workspace lock + validate live snapshot images
CREATE OR REPLACE FUNCTION public.change_bio_publication(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_expected_version integer,
  p_action text,
  p_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_profile public.bio_profiles%ROWTYPE;
  v_request public.bio_publication_requests%ROWTYPE;
  v_saved jsonb;
  v_snapshot jsonb;
  v_result jsonb;
  v_snapshot_id uuid;
  v_public_version integer;
  v_pub_media_ids uuid[];
  v_bad_pub_media boolean := false;
BEGIN
  IF p_request_id IS NULL OR p_expected_version IS NULL OR p_action IS NULL OR p_action NOT IN ('publish', 'unpublish') THEN
    RAISE EXCEPTION 'Invalid publication request.';
  END IF;

  IF NOT EXISTS (
    SELECT FROM public.workspaces w
      JOIN public.user_profiles u ON u.id = w.owner_id
      JOIN public.user_profiles actor ON actor.id = p_actor_id AND actor.account_status = 'active'
     WHERE w.id = p_workspace_id
       AND w.status IN ('active', 'past_due')
       AND u.account_status = 'active'
       AND (
         w.owner_id = p_actor_id
         OR EXISTS (
           SELECT FROM public.workspace_members wm
            WHERE wm.workspace_id = w.id
              AND wm.user_id = p_actor_id
              AND wm.role IN ('owner', 'admin', 'editor')
              AND wm.status = 'active'
         )
       )
  ) THEN
    RAISE EXCEPTION 'Workspace access denied.' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('biolio_bio_media:' || p_workspace_id::text, 0));

  SELECT * INTO STRICT v_profile
    FROM public.bio_profiles
   WHERE workspace_id = p_workspace_id
   FOR UPDATE;

  SELECT * INTO v_request
    FROM public.bio_publication_requests
   WHERE workspace_id = p_workspace_id
     AND request_id = p_request_id;

  IF FOUND THEN
    IF (v_request.actor_id, v_request.action, v_request.expected_version) IS DISTINCT FROM (p_actor_id, p_action, p_expected_version) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_CONFLICT', 'message', 'This request was already used for another change.');
    END IF;
    RETURN v_request.result;
  END IF;

  IF v_profile.draft_version <> p_expected_version THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VERSION_CONFLICT', 'message', 'Your site changed in another session. Reload before continuing.');
  END IF;

  IF p_action = 'publish' AND v_profile.moderation_state <> 'normal' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MODERATED', 'message', 'This website is under moderation.');
  END IF;

  IF p_action = 'publish' AND (SELECT value ->> 'enabled' FROM public.platform_settings WHERE key = 'public_bio_publishing_enabled') = 'false' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PUBLISHING_PAUSED', 'message', 'Publishing is temporarily paused.');
  END IF;

  IF p_action = 'publish' AND (NOT v_profile.is_published OR v_profile.published_draft_version IS DISTINCT FROM v_profile.draft_version) THEN
    IF NOT (
      (COALESCE(v_profile.sections_visibility ->> 'links', 'true') <> 'false' AND EXISTS (SELECT FROM public.bio_links WHERE bio_profile_id = v_profile.id AND is_visible))
      OR EXISTS (
        SELECT FROM public.bio_gallery_items
         WHERE bio_profile_id = v_profile.id
           AND status = 'published'
           AND (COALESCE(v_profile.sections_visibility ->> 'gallery', 'true') <> 'false' OR (is_featured AND COALESCE(v_profile.sections_visibility ->> 'featured_work', 'true') <> 'false'))
      )
      OR (COALESCE(v_profile.sections_visibility ->> 'blog', 'true') <> 'false' AND EXISTS (SELECT FROM public.bio_blog_posts WHERE bio_profile_id = v_profile.id AND status = 'published'))
      OR (COALESCE(v_profile.sections_visibility ->> 'collaborations', 'true') <> 'false' AND EXISTS (SELECT FROM public.bio_collaborations WHERE bio_profile_id = v_profile.id AND status = 'published'))
    ) THEN
      RETURN jsonb_build_object('ok', false, 'code', 'EMPTY_SITE', 'message', 'Add a visible link, project, collaboration or published article before publishing.');
    END IF;

    -- Lock and verify every media asset required by the about-to-be-published snapshot.
    SELECT COALESCE(array_agg(DISTINCT mid ORDER BY mid), ARRAY[]::uuid[])
      INTO v_pub_media_ids
      FROM (
        SELECT v_profile.avatar_media_id AS mid WHERE v_profile.avatar_media_id IS NOT NULL
        UNION
        SELECT v_profile.cover_media_id AS mid WHERE v_profile.cover_media_id IS NOT NULL
        UNION
        SELECT g.media_asset_id AS mid
          FROM public.bio_gallery_items g
         WHERE g.bio_profile_id = v_profile.id AND g.workspace_id = p_workspace_id AND g.status = 'published' AND g.media_asset_id IS NOT NULL
        UNION
        SELECT c.logo_media_id AS mid
          FROM public.bio_collaborations c
         WHERE c.bio_profile_id = v_profile.id AND c.workspace_id = p_workspace_id AND c.status = 'published' AND c.logo_media_id IS NOT NULL
        UNION
        SELECT b.cover_media_id AS mid
          FROM public.bio_blog_posts b
         WHERE b.bio_profile_id = v_profile.id AND b.workspace_id = p_workspace_id AND b.status = 'published' AND b.cover_media_id IS NOT NULL
        UNION
        SELECT inline_id AS mid
          FROM public.bio_blog_posts b
          CROSS JOIN LATERAL public.extract_inline_media_asset_ids(b.content_json) AS inline_id
         WHERE b.bio_profile_id = v_profile.id AND b.workspace_id = p_workspace_id AND b.status = 'published'
      ) pub_refs
     WHERE mid IS NOT NULL;

    IF pg_catalog.cardinality(v_pub_media_ids) > 0 THEN
      PERFORM 1
        FROM public.media_assets ma
       WHERE ma.id = ANY(v_pub_media_ids)
       ORDER BY ma.id
       FOR UPDATE;

      SELECT EXISTS (
        SELECT 1
          FROM unnest(v_pub_media_ids) AS req(id)
          LEFT JOIN public.media_assets ma
            ON ma.id = req.id
           AND ma.workspace_id = p_workspace_id
           AND ma.resource_type = 'image'
           AND ma.lifecycle_state IN ('finalized', 'published')
         WHERE ma.id IS NULL
      ) INTO v_bad_pub_media;

      IF v_bad_pub_media THEN
        RETURN jsonb_build_object(
          'ok', false,
          'code', 'INVALID_MEDIA_REFERENCE',
          'message', 'One of the published images is no longer available. Replace or remove it before publishing.'
        );
      END IF;
    END IF;

    v_saved := public.save_bio_studio_v1(p_workspace_id, p_actor_id, p_expected_version, '{}', null, null, null, null, true);
    IF v_saved #>> '{published,ok}' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Publication could not be committed.';
    END IF;
    v_snapshot_id := (v_saved #>> '{published,published_version_id}')::uuid;
    SELECT snapshot_payload INTO STRICT v_snapshot FROM public.bio_published_versions WHERE id = v_snapshot_id;
    v_snapshot := jsonb_set(
      v_snapshot,
      '{profile}',
      (v_snapshot -> 'profile') || jsonb_build_object(
        'avatar_media_id', v_profile.avatar_media_id,
        'cover_media_id', v_profile.cover_media_id,
        'contact_form_enabled', COALESCE(v_profile.sections_visibility -> 'contact', 'true'::jsonb)
      )
    );
    v_snapshot := jsonb_set(
      v_snapshot,
      '{blog_posts}',
      COALESCE(
        (
          SELECT jsonb_agg(i.value || jsonb_build_object('cover_media_id', b.cover_media_id, 'cover_url', a.secure_url) ORDER BY i.ord)
            FROM pg_catalog.jsonb_array_elements(v_snapshot -> 'blog_posts') WITH ORDINALITY i(value, ord)
            JOIN public.bio_blog_posts b ON b.id = (i.value ->> 'id')::uuid AND b.workspace_id = p_workspace_id
            LEFT JOIN public.media_assets a ON a.id = b.cover_media_id AND a.workspace_id = p_workspace_id AND a.lifecycle_state IN ('finalized', 'published')
        ),
        '[]'
      )
    );
    v_snapshot := jsonb_set(
      v_snapshot,
      '{collaborations}',
      COALESCE(
        (
          SELECT jsonb_agg(i.value || jsonb_build_object('logo_media_id', c.logo_media_id, 'logo_url', a.secure_url) ORDER BY i.ord)
            FROM pg_catalog.jsonb_array_elements(v_snapshot -> 'collaborations') WITH ORDINALITY i(value, ord)
            JOIN public.bio_collaborations c ON c.id = (i.value ->> 'id')::uuid AND c.workspace_id = p_workspace_id
            LEFT JOIN public.media_assets a ON a.id = c.logo_media_id AND a.workspace_id = p_workspace_id AND a.lifecycle_state IN ('finalized', 'published')
        ),
        '[]'
      )
    );
    UPDATE public.bio_published_versions SET snapshot_payload = v_snapshot WHERE id = v_snapshot_id;
    UPDATE public.bio_profiles SET published_draft_version = draft_version WHERE id = v_profile.id RETURNING * INTO v_profile;
  ELSIF p_action = 'unpublish' AND v_profile.is_published THEN
    UPDATE public.bio_profiles
       SET is_published = false,
           current_published_version_id = null,
           published_at = null,
           published_draft_version = null,
           draft_version = draft_version + 1,
           updated_at = now()
     WHERE id = v_profile.id
     RETURNING * INTO v_profile;
  END IF;

  SELECT version_number INTO v_public_version FROM public.bio_published_versions WHERE id = v_profile.current_published_version_id;
  v_result := jsonb_build_object(
    'ok', true,
    'draft_version', v_profile.draft_version,
    'published', v_profile.is_published,
    'published_draft_version', v_profile.published_draft_version,
    'handle', v_profile.handle,
    'version_number', v_public_version
  );
  INSERT INTO public.bio_publication_requests(workspace_id, request_id, actor_id, action, expected_version, result)
  VALUES (p_workspace_id, p_request_id, p_actor_id, p_action, p_expected_version, v_result);
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.change_bio_publication(uuid, uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_bio_publication(uuid, uuid, integer, text, uuid) TO service_role;

COMMIT;
