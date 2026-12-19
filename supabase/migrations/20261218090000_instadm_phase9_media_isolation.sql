-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.8) — PURPOSE-AWARE CLOUDINARY MEDIA ISOLATION
-- File: supabase/migrations/20261218090000_instadm_phase9_media_isolation.sql
--
-- Forward-only migration:
-- 1. Widens public.media_assets.purpose CHECK to allow isolated InstaDM purposes
--    ('instadm_card', 'instadm_attachment') while keeping Bio purposes intact.
-- 2. Creates dedicated public.instadm_media_upload_intents so abandoned/pending
--    InstaDM uploads never collide with BioLink claim_stale_media_upload_intents.
-- 3. Adds service_role-only reservation, finalization, stale claim, release,
--    and delete RPCs for workspace-bound InstaDM Cloudinary uploads.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. EXTEND public.media_assets PURPOSE ALLOWLIST
-- =============================================================================
DO $$
DECLARE
  v_conname TEXT;
BEGIN
  FOR v_conname IN
    SELECT c.conname
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.conrelid = 'public.media_assets'::regclass
       AND c.contype = 'c'
       AND pg_catalog.array_length(c.conkey, 1) = 1
       AND a.attname = 'purpose'
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE public.media_assets DROP CONSTRAINT IF EXISTS %I;', v_conname);
  END LOOP;
END;
$$;

ALTER TABLE public.media_assets
  ADD CONSTRAINT chk_media_assets_purpose_v2
    CHECK (purpose IN (
      'avatar', 'cover', 'gallery', 'blog_cover', 'collab_logo',
      'instadm_card', 'instadm_attachment'
    ));

-- =============================================================================
-- 2. ISOLATED public.instadm_media_upload_intents TABLE
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.instadm_media_upload_intents (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  actor_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('instadm_card', 'instadm_attachment')),
  cleanup_claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_media_intents_ws_created
  ON public.instadm_media_upload_intents (workspace_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_media_intents_actor
  ON public.instadm_media_upload_intents (actor_id);

CREATE INDEX IF NOT EXISTS idx_instadm_media_intents_stale
  ON public.instadm_media_upload_intents (created_at ASC)
  WHERE cleanup_claimed_at IS NULL;

ALTER TABLE public.instadm_media_upload_intents ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.instadm_media_upload_intents FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.instadm_media_upload_intents TO service_role;

DROP POLICY IF EXISTS deny_all_client_access ON public.instadm_media_upload_intents;
CREATE POLICY deny_all_client_access
  ON public.instadm_media_upload_intents
  FOR ALL TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- =============================================================================
-- 3. INSTADM MEDIA RESERVATION, FINALIZATION & CLEANUP RPCs (service_role ONLY)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_reserve_media_upload(
  p_workspace_id UUID,
  p_actor_id UUID,
  p_purpose TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_purpose TEXT := pg_catalog.btrim(COALESCE(p_purpose, ''));
  v_recent_count INTEGER := 0;
  v_id UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Workspace and actor IDs are required.' USING ERRCODE = '22023';
  END IF;

  IF v_purpose NOT IN ('instadm_card', 'instadm_attachment') THEN
    RAISE EXCEPTION 'Invalid InstaDM media purpose: %', p_purpose USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.workspace_members wm
      JOIN public.workspaces w ON w.id = wm.workspace_id
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = p_actor_id
       AND wm.status = 'active'
       AND wm.role IN ('owner', 'admin', 'editor')
       AND w.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active workspace membership is required for InstaDM uploads.' USING ERRCODE = '42501';
  END IF;

  -- Serialize hourly upload reservations per workspace
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('instadm_media_res:' || p_workspace_id::text));

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_recent_count
    FROM public.instadm_media_upload_intents i
   WHERE i.workspace_id = p_workspace_id
     AND i.created_at > v_now - INTERVAL '1 hour';

  IF v_recent_count >= 40 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.instadm_media_upload_intents (
    workspace_id, actor_id, purpose, created_at
  ) VALUES (
    p_workspace_id, p_actor_id, v_purpose, v_now
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_reserve_media_upload(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_reserve_media_upload(UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finalize_media_upload(
  p_id UUID,
  p_workspace_id UUID,
  p_actor_id UUID,
  p_purpose TEXT,
  p_alt_text TEXT,
  p_cloudinary_asset_id TEXT,
  p_cloudinary_public_id TEXT,
  p_format TEXT,
  p_bytes INTEGER,
  p_width INTEGER,
  p_height INTEGER,
  p_secure_url TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_purpose TEXT := pg_catalog.btrim(COALESCE(p_purpose, ''));
  v_intent public.instadm_media_upload_intents%ROWTYPE;
  v_existing public.media_assets%ROWTYPE;
  v_asset public.media_assets%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_purpose NOT IN ('instadm_card', 'instadm_attachment') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'VALIDATION_ERROR', 'message', 'Invalid InstaDM media purpose.');
  END IF;

  IF p_cloudinary_public_id IS NULL
     OR POSITION('/' || p_workspace_id::text || '/instadm/' || v_purpose || '/' IN p_cloudinary_public_id) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'VALIDATION_ERROR', 'message', 'Cloudinary public_id does not match isolated InstaDM workspace folder.');
  END IF;

  SELECT * INTO v_existing
    FROM public.media_assets ma
   WHERE ma.id = p_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.workspace_id <> p_workspace_id THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ASSET_CONFLICT', 'message', 'Asset ID belongs to another workspace.');
    END IF;
    IF v_existing.lifecycle_state IN ('pending_delete', 'deleted') THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ASSET_RETIRED', 'message', 'Asset has already been retired.');
    END IF;
    RETURN jsonb_build_object(
      'ok', true,
      'mediaAsset', jsonb_build_object(
        'id', v_existing.id,
        'alt_text', v_existing.alt_text,
        'secure_url', v_existing.secure_url,
        'purpose', v_existing.purpose,
        'resource_type', v_existing.resource_type,
        'format', v_existing.format,
        'bytes', v_existing.bytes,
        'width', v_existing.width,
        'height', v_existing.height
      )
    );
  END IF;

  SELECT * INTO v_intent
    FROM public.instadm_media_upload_intents i
   WHERE i.id = p_id
     AND i.workspace_id = p_workspace_id
     AND i.actor_id = p_actor_id
     AND i.purpose = v_purpose
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'RESERVATION_NOT_FOUND', 'message', 'InstaDM upload reservation not found.');
  END IF;

  IF v_intent.cleanup_claimed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ASSET_RETIRED', 'message', 'Upload reservation already claimed by cleanup.');
  END IF;

  INSERT INTO public.media_assets (
    id, workspace_id, uploaded_by, purpose, resource_type, delivery_type,
    format, bytes, width, height, alt_text,
    cloudinary_asset_id, cloudinary_public_id, secure_url,
    lifecycle_state, created_at, updated_at
  ) VALUES (
    p_id, p_workspace_id, p_actor_id, v_purpose, 'image', 'authenticated',
    LOWER(pg_catalog.btrim(p_format)), p_bytes, p_width, p_height, COALESCE(pg_catalog.left(p_alt_text, 400), ''),
    p_cloudinary_asset_id, p_cloudinary_public_id, p_secure_url,
    'finalized', v_now, v_now
  )
  RETURNING * INTO v_asset;

  DELETE FROM public.instadm_media_upload_intents WHERE id = p_id;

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

REVOKE ALL ON FUNCTION public.instadm_finalize_media_upload(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finalize_media_upload(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER, INTEGER, TEXT
) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_stale_media_upload_intents(
  p_older_than TIMESTAMPTZ,
  p_limit INTEGER DEFAULT 50
)
RETURNS TABLE(
  id UUID,
  workspace_id UUID,
  purpose TEXT,
  has_media_asset BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT i.id
      FROM public.instadm_media_upload_intents i
     WHERE i.created_at <= COALESCE(p_older_than, v_now - INTERVAL '6 hours')
       AND i.cleanup_claimed_at IS NULL
     ORDER BY i.created_at ASC, i.id ASC
     LIMIT v_limit
     FOR UPDATE OF i SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.instadm_media_upload_intents i
       SET cleanup_claimed_at = v_now
      FROM candidates c
     WHERE i.id = c.id
     RETURNING i.id, i.workspace_id, i.purpose
  )
  SELECT
    cl.id,
    cl.workspace_id,
    cl.purpose,
    EXISTS (SELECT 1 FROM public.media_assets ma WHERE ma.id = cl.id) AS has_media_asset
  FROM claimed cl;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_stale_media_upload_intents(TIMESTAMPTZ, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_stale_media_upload_intents(TIMESTAMPTZ, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_release_failed_media_upload_intents(
  p_ids UUID[]
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_ids IS NULL OR pg_catalog.cardinality(p_ids) = 0 THEN
    RETURN;
  END IF;

  UPDATE public.instadm_media_upload_intents
     SET cleanup_claimed_at = NULL
   WHERE id = ANY(p_ids);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_release_failed_media_upload_intents(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_release_failed_media_upload_intents(UUID[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_delete_media_upload_intents(
  p_ids UUID[]
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_deleted INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_ids IS NULL OR pg_catalog.cardinality(p_ids) = 0 THEN
    RETURN 0;
  END IF;

  DELETE FROM public.instadm_media_upload_intents
   WHERE id = ANY(p_ids);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_delete_media_upload_intents(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_delete_media_upload_intents(UUID[]) TO service_role;

COMMIT;
