-- Phase 1: public sitemap data and atomic creator studio persistence.
-- Public creator routes use the narrowly-scoped public_get_bio RPC; this function
-- returns only the currently public handles needed by the sitemap.
CREATE OR REPLACE FUNCTION public.public_list_bio_handles()
RETURNS TABLE(handle text, last_modified timestamptz, blog_slugs text[])
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    bp.handle::text,
    COALESCE(bp.published_at, bp.updated_at),
    ARRAY(
      SELECT post_item.value->>'slug'
      FROM jsonb_array_elements(COALESCE(bpv.snapshot_payload->'blog_posts', '[]'::jsonb)) AS post_item(value)
      WHERE NULLIF(post_item.value->>'slug', '') IS NOT NULL
    )
    FROM public.bio_profiles bp
    JOIN public.workspaces w ON w.id = bp.workspace_id
    JOIN public.user_profiles up ON up.id = w.owner_id
    LEFT JOIN public.workspace_entitlements we ON we.workspace_id = w.id
    LEFT JOIN public.bio_published_versions bpv ON bpv.id = bp.current_published_version_id
    WHERE bp.is_published = TRUE
      AND bp.moderation_state = 'normal'
      AND w.status IN ('active', 'past_due')
      AND up.account_status = 'active'
      AND COALESCE(we.bio_state, 'starter') <> 'locked'
    ORDER BY bp.published_at DESC NULLS LAST, bp.updated_at DESC;
$function$;

REVOKE ALL ON FUNCTION public.public_list_bio_handles() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.public_list_bio_handles() TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.save_bio_studio(
  p_workspace_id uuid,
  p_actor_id uuid,
  p_expected_draft_version integer,
  p_profile jsonb,
  p_links jsonb,
  p_gallery jsonb,
  p_collaborations jsonb,
  p_blog_posts jsonb,
  p_publish boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_profile public.bio_profiles%ROWTYPE;
  v_item jsonb;
  v_id uuid;
  v_saved_id uuid;
  v_keep_ids uuid[];
  v_version integer;
  v_snapshot_id uuid;
  v_snapshot jsonb;
  v_published jsonb := NULL;
  v_publish_enabled boolean := TRUE;
  v_link_type text;
  v_status public.content_status;
  v_published_at timestamptz;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'FORBIDDEN: studio writes must use the authenticated server.';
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

  IF p_profile IS NULL OR jsonb_typeof(p_profile) <> 'object' THEN
    RAISE EXCEPTION 'INVALID_PROFILE: profile payload must be an object.';
  END IF;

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

  UPDATE public.bio_profiles bp
  SET display_name = CASE WHEN p_profile ? 'display_name'
        THEN COALESCE(NULLIF(p_profile->>'display_name', ''), bp.display_name) ELSE bp.display_name END,
      tagline = CASE WHEN p_profile ? 'tagline' THEN NULLIF(p_profile->>'tagline', '') ELSE bp.tagline END,
      short_bio = CASE WHEN p_profile ? 'short_bio' THEN NULLIF(p_profile->>'short_bio', '') ELSE bp.short_bio END,
      about_story = CASE WHEN p_profile ? 'about_story' THEN NULLIF(p_profile->>'about_story', '') ELSE bp.about_story END,
      category = CASE WHEN p_profile ? 'category'
        THEN COALESCE(NULLIF(p_profile->>'category', ''), bp.category) ELSE bp.category END,
      location = CASE WHEN p_profile ? 'location' THEN NULLIF(p_profile->>'location', '') ELSE bp.location END,
      avatar_media_id = CASE WHEN p_profile ? 'avatar_media_id'
        THEN NULLIF(p_profile->>'avatar_media_id', '')::uuid ELSE bp.avatar_media_id END,
      cover_media_id = CASE WHEN p_profile ? 'cover_media_id'
        THEN NULLIF(p_profile->>'cover_media_id', '')::uuid ELSE bp.cover_media_id END,
      template_id = CASE WHEN p_profile ? 'template_id'
        THEN COALESCE(NULLIF(p_profile->>'template_id', ''), bp.template_id) ELSE bp.template_id END,
      theme_config = CASE WHEN jsonb_typeof(p_profile->'theme_config') = 'object'
        THEN p_profile->'theme_config' ELSE bp.theme_config END,
      section_order = CASE WHEN jsonb_typeof(p_profile->'section_order') = 'array'
        THEN ARRAY(SELECT jsonb_array_elements_text(p_profile->'section_order')) ELSE bp.section_order END,
      sections_visibility = CASE WHEN jsonb_typeof(p_profile->'sections_visibility') = 'object'
        THEN p_profile->'sections_visibility' ELSE bp.sections_visibility END,
      creator_metrics = CASE WHEN jsonb_typeof(p_profile->'creator_metrics') = 'array'
        THEN p_profile->'creator_metrics' ELSE bp.creator_metrics END,
      seo_title = CASE WHEN p_profile ? 'seo_title' THEN NULLIF(p_profile->>'seo_title', '') ELSE bp.seo_title END,
      seo_description = CASE WHEN p_profile ? 'seo_description' THEN NULLIF(p_profile->>'seo_description', '') ELSE bp.seo_description END,
      allow_indexing = CASE WHEN p_profile ? 'allow_indexing'
        THEN COALESCE((p_profile->>'allow_indexing')::boolean, bp.allow_indexing) ELSE bp.allow_indexing END,
      draft_version = bp.draft_version + 1,
      updated_at = now()
  WHERE bp.id = v_profile.id
    AND bp.workspace_id = p_workspace_id
  RETURNING * INTO v_profile;

  IF p_links IS NOT NULL THEN
    IF jsonb_typeof(p_links) <> 'array' THEN RAISE EXCEPTION 'INVALID_LINKS: expected an array.'; END IF;
    v_keep_ids := ARRAY[]::uuid[];
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_links) LOOP
      v_id := NULLIF(v_item->>'id', '')::uuid;
      v_link_type := CASE WHEN v_item->>'link_type' IN ('standard', 'social', 'featured', 'cta')
        THEN v_item->>'link_type' ELSE 'standard' END;
      IF v_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.bio_links WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
      ) THEN
        UPDATE public.bio_links SET
          title = COALESCE(NULLIF(v_item->>'title', ''), 'Featured Link'),
          url = v_item->>'url', icon = COALESCE(NULLIF(v_item->>'icon', ''), '↗'),
          link_type = v_link_type, platform = NULLIF(v_item->>'platform', ''),
          is_visible = COALESCE((v_item->>'is_visible')::boolean, true),
          is_featured = COALESCE((v_item->>'is_featured')::boolean, false),
          position = COALESCE((v_item->>'position')::integer, cardinality(v_keep_ids)), updated_at = now()
        WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
        RETURNING id INTO v_saved_id;
      ELSE
        INSERT INTO public.bio_links (
          bio_profile_id, workspace_id, title, url, icon, link_type, platform,
          is_visible, is_featured, position
        ) VALUES (
          v_profile.id, p_workspace_id, COALESCE(NULLIF(v_item->>'title', ''), 'Featured Link'),
          v_item->>'url', COALESCE(NULLIF(v_item->>'icon', ''), '↗'), v_link_type,
          NULLIF(v_item->>'platform', ''), COALESCE((v_item->>'is_visible')::boolean, true),
          COALESCE((v_item->>'is_featured')::boolean, false), COALESCE((v_item->>'position')::integer, cardinality(v_keep_ids))
        ) RETURNING id INTO v_saved_id;
      END IF;
      v_keep_ids := array_append(v_keep_ids, v_saved_id);
    END LOOP;
    DELETE FROM public.bio_links l WHERE l.workspace_id = p_workspace_id AND l.bio_profile_id = v_profile.id AND NOT (l.id = ANY(v_keep_ids));
  END IF;

  IF p_gallery IS NOT NULL THEN
    IF jsonb_typeof(p_gallery) <> 'array' THEN RAISE EXCEPTION 'INVALID_GALLERY: expected an array.'; END IF;
    v_keep_ids := ARRAY[]::uuid[];
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_gallery) LOOP
      v_id := NULLIF(v_item->>'id', '')::uuid;
      IF v_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.bio_gallery_items WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
      ) THEN
        UPDATE public.bio_gallery_items SET
          title = COALESCE(NULLIF(v_item->>'title', ''), 'Selected Work'),
          caption = NULLIF(v_item->>'caption', ''), category = COALESCE(NULLIF(v_item->>'category', ''), 'All work'),
          media_type = COALESCE(NULLIF(v_item->>'media_type', ''), 'image'),
          external_url = NULLIF(v_item->>'external_url', ''),
          media_asset_id = NULLIF(v_item->>'media_asset_id', '')::uuid,
          is_featured = COALESCE((v_item->>'is_featured')::boolean, false),
          status = 'published'::public.content_status,
          position = COALESCE((v_item->>'position')::integer, cardinality(v_keep_ids)), updated_at = now()
        WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
        RETURNING id INTO v_saved_id;
      ELSE
        INSERT INTO public.bio_gallery_items (
          bio_profile_id, workspace_id, title, caption, category, media_type,
          external_url, media_asset_id, is_featured, status, position
        ) VALUES (
          v_profile.id, p_workspace_id, COALESCE(NULLIF(v_item->>'title', ''), 'Selected Work'),
          NULLIF(v_item->>'caption', ''), COALESCE(NULLIF(v_item->>'category', ''), 'All work'),
          COALESCE(NULLIF(v_item->>'media_type', ''), 'image'), NULLIF(v_item->>'external_url', ''),
          NULLIF(v_item->>'media_asset_id', '')::uuid, COALESCE((v_item->>'is_featured')::boolean, false),
          'published'::public.content_status, COALESCE((v_item->>'position')::integer, cardinality(v_keep_ids))
        ) RETURNING id INTO v_saved_id;
      END IF;
      v_keep_ids := array_append(v_keep_ids, v_saved_id);
    END LOOP;
    DELETE FROM public.bio_gallery_items g WHERE g.workspace_id = p_workspace_id AND g.bio_profile_id = v_profile.id AND NOT (g.id = ANY(v_keep_ids));
  END IF;

  IF p_collaborations IS NOT NULL THEN
    IF jsonb_typeof(p_collaborations) <> 'array' THEN RAISE EXCEPTION 'INVALID_COLLABORATIONS: expected an array.'; END IF;
    v_keep_ids := ARRAY[]::uuid[];
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_collaborations) LOOP
      v_id := NULLIF(v_item->>'id', '')::uuid;
      IF v_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.bio_collaborations WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
      ) THEN
        UPDATE public.bio_collaborations SET
          brand_name = COALESCE(NULLIF(v_item->>'brand_name', ''), 'Brand Partner'),
          brand_logo_text = LEFT(COALESCE(NULLIF(v_item->>'brand_name', ''), 'B'), 1),
          category = NULLIF(v_item->>'category', ''), collab_year = NULLIF(v_item->>'collab_year', ''),
          campaign_title = NULLIF(v_item->>'campaign_title', ''), campaign_summary = NULLIF(v_item->>'campaign_summary', ''),
          case_study_url = NULLIF(v_item->>'case_study_url', ''),
          is_featured = COALESCE((v_item->>'is_featured')::boolean, false),
          status = 'published'::public.content_status,
          position = COALESCE((v_item->>'position')::integer, cardinality(v_keep_ids)), updated_at = now()
        WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
        RETURNING id INTO v_saved_id;
      ELSE
        INSERT INTO public.bio_collaborations (
          bio_profile_id, workspace_id, brand_name, brand_logo_text, category, collab_year,
          campaign_title, campaign_summary, case_study_url, is_featured, status, position
        ) VALUES (
          v_profile.id, p_workspace_id, COALESCE(NULLIF(v_item->>'brand_name', ''), 'Brand Partner'),
          LEFT(COALESCE(NULLIF(v_item->>'brand_name', ''), 'B'), 1), NULLIF(v_item->>'category', ''),
          NULLIF(v_item->>'collab_year', ''), NULLIF(v_item->>'campaign_title', ''), NULLIF(v_item->>'campaign_summary', ''),
          NULLIF(v_item->>'case_study_url', ''), COALESCE((v_item->>'is_featured')::boolean, false),
          'published'::public.content_status, COALESCE((v_item->>'position')::integer, cardinality(v_keep_ids))
        ) RETURNING id INTO v_saved_id;
      END IF;
      v_keep_ids := array_append(v_keep_ids, v_saved_id);
    END LOOP;
    DELETE FROM public.bio_collaborations c WHERE c.workspace_id = p_workspace_id AND c.bio_profile_id = v_profile.id AND NOT (c.id = ANY(v_keep_ids));
  END IF;

  IF p_blog_posts IS NOT NULL THEN
    IF jsonb_typeof(p_blog_posts) <> 'array' THEN RAISE EXCEPTION 'INVALID_BLOG: expected an array.'; END IF;
    v_keep_ids := ARRAY[]::uuid[];
    FOR v_item IN SELECT value FROM jsonb_array_elements(p_blog_posts) LOOP
      v_id := NULLIF(v_item->>'id', '')::uuid;
      v_status := COALESCE(NULLIF(v_item->>'status', ''), 'draft')::public.content_status;
      IF v_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.bio_blog_posts WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
      ) THEN
        SELECT CASE WHEN v_status = 'published'::public.content_status
          THEN COALESCE(published_at, now()) ELSE NULL END
          INTO v_published_at
        FROM public.bio_blog_posts WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id;
        UPDATE public.bio_blog_posts SET
          title = COALESCE(NULLIF(v_item->>'title', ''), 'Untitled Story'),
          slug = COALESCE(NULLIF(v_item->>'slug', ''), 'story')::public.citext,
          category = COALESCE(NULLIF(v_item->>'category', ''), 'CREATIVE NOTES'),
          excerpt = NULLIF(v_item->>'excerpt', ''), content_markdown = COALESCE(v_item->>'content_markdown', ''),
          content_json = COALESCE(v_item->'content_json', '{}'::jsonb),
          content_text = COALESCE(v_item->>'content_text', ''), content_schema_version = COALESCE((v_item->>'content_schema_version')::integer, 1),
          sanitized_html = COALESCE(v_item->>'sanitized_html', ''),
          reading_time_minutes = GREATEST(1, COALESCE((v_item->>'reading_time_minutes')::integer, 1)),
          status = v_status, published_at = v_published_at,
          seo_title = NULLIF(v_item->>'seo_title', ''), seo_description = NULLIF(v_item->>'seo_description', ''),
          cover_media_id = CASE WHEN v_item ? 'cover_media_id' THEN NULLIF(v_item->>'cover_media_id', '')::uuid ELSE cover_media_id END,
          updated_at = now()
        WHERE id = v_id AND workspace_id = p_workspace_id AND bio_profile_id = v_profile.id
        RETURNING id INTO v_saved_id;
      ELSE
        v_published_at := CASE WHEN v_status = 'published'::public.content_status
          THEN COALESCE(NULLIF(v_item->>'published_at', '')::timestamptz, now()) ELSE NULL END;
        INSERT INTO public.bio_blog_posts (
          bio_profile_id, workspace_id, title, slug, category, excerpt,
          content_markdown, content_json, content_text, content_schema_version,
          sanitized_html, reading_time_minutes, status, published_at,
          seo_title, seo_description, cover_media_id, updated_at
        ) VALUES (
          v_profile.id, p_workspace_id, COALESCE(NULLIF(v_item->>'title', ''), 'Untitled Story'),
          COALESCE(NULLIF(v_item->>'slug', ''), 'story')::public.citext,
          COALESCE(NULLIF(v_item->>'category', ''), 'CREATIVE NOTES'), NULLIF(v_item->>'excerpt', ''),
          COALESCE(v_item->>'content_markdown', ''), COALESCE(v_item->'content_json', '{}'::jsonb),
          COALESCE(v_item->>'content_text', ''), COALESCE((v_item->>'content_schema_version')::integer, 1),
          COALESCE(v_item->>'sanitized_html', ''), GREATEST(1, COALESCE((v_item->>'reading_time_minutes')::integer, 1)),
          v_status, v_published_at, NULLIF(v_item->>'seo_title', ''), NULLIF(v_item->>'seo_description', ''),
          NULLIF(v_item->>'cover_media_id', '')::uuid, now()
        ) RETURNING id INTO v_saved_id;
      END IF;
      v_keep_ids := array_append(v_keep_ids, v_saved_id);
    END LOOP;
    DELETE FROM public.bio_blog_posts b WHERE b.workspace_id = p_workspace_id AND b.bio_profile_id = v_profile.id AND NOT (b.id = ANY(v_keep_ids));
  END IF;

  IF p_publish THEN
    SELECT COALESCE((value->>'enabled')::boolean, TRUE) INTO v_publish_enabled
    FROM public.platform_settings WHERE key = 'public_bio_publishing_enabled';
    IF v_publish_enabled IS FALSE THEN
      v_published := jsonb_build_object('ok', false, 'code', 'PUBLISHING_PAUSED', 'message', 'Public publishing is temporarily paused. Your changes are saved as a draft.');
    ELSE
      SELECT COALESCE(MAX(version_number), 0) + 1 INTO v_version
      FROM public.bio_published_versions WHERE bio_profile_id = v_profile.id;

      v_snapshot := jsonb_build_object(
        'workspace_id', p_workspace_id,
        'handle', v_profile.handle,
        'display_name', v_profile.display_name,
        'tagline', v_profile.tagline,
        'bio_text', v_profile.short_bio,
        'location', v_profile.location,
        'template_id', v_profile.template_id,
        'profile', jsonb_build_object(
          'workspace_id', p_workspace_id,
          'handle', v_profile.handle,
          'display_name', v_profile.display_name,
          'tagline', v_profile.tagline,
          'short_bio', v_profile.short_bio,
          'about_story', v_profile.about_story,
          'category', v_profile.category,
          'location', v_profile.location,
          'template_id', v_profile.template_id,
          'theme_config', v_profile.theme_config,
          'section_order', v_profile.section_order,
          'sections_visibility', v_profile.sections_visibility,
          'creator_metrics', v_profile.creator_metrics,
          'seo_title', v_profile.seo_title,
          'seo_description', v_profile.seo_description,
          'allow_indexing', v_profile.allow_indexing
        ),
        'links', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', l.id, 'opaque_token', l.opaque_token, 'title', l.title,
            'url', l.url, 'icon', l.icon, 'link_type', l.link_type,
            'platform', l.platform, 'is_featured', l.is_featured, 'position', l.position
          ) ORDER BY l.position)
          FROM public.bio_links l WHERE l.bio_profile_id = v_profile.id AND l.workspace_id = p_workspace_id AND l.is_visible = TRUE
        ), '[]'::jsonb),
        'gallery', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', g.id, 'title', g.title, 'caption', g.caption, 'category', g.category,
            'media_type', g.media_type, 'external_url', g.external_url,
            'media_asset_id', g.media_asset_id, 'is_featured', g.is_featured, 'position', g.position
          ) ORDER BY g.position)
          FROM public.bio_gallery_items g WHERE g.bio_profile_id = v_profile.id AND g.workspace_id = p_workspace_id AND g.status = 'published'::public.content_status
        ), '[]'::jsonb),
        'collaborations', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', c.id, 'brand_name', c.brand_name, 'brand_logo_text', c.brand_logo_text,
            'category', c.category, 'collab_year', c.collab_year, 'campaign_title', c.campaign_title,
            'campaign_summary', c.campaign_summary, 'case_study_url', c.case_study_url
          ) ORDER BY c.position)
          FROM public.bio_collaborations c WHERE c.bio_profile_id = v_profile.id AND c.workspace_id = p_workspace_id AND c.status = 'published'::public.content_status
        ), '[]'::jsonb),
        'blog_posts', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', b.id, 'title', b.title, 'slug', b.slug, 'category', b.category,
            'excerpt', b.excerpt, 'content_json', b.content_json, 'content_text', b.content_text,
            'sanitized_html', b.sanitized_html, 'reading_time_minutes', b.reading_time_minutes,
            'published_at', b.published_at, 'seo_title', b.seo_title, 'seo_description', b.seo_description
          ) ORDER BY b.published_at DESC)
          FROM public.bio_blog_posts b WHERE b.bio_profile_id = v_profile.id AND b.workspace_id = p_workspace_id AND b.status = 'published'::public.content_status
        ), '[]'::jsonb)
      );

      INSERT INTO public.bio_published_versions (
        bio_profile_id, workspace_id, version_number, handle_at_publish, snapshot_payload, published_by
      ) VALUES (
        v_profile.id, p_workspace_id, v_version, v_profile.handle, v_snapshot, p_actor_id
      ) RETURNING id INTO v_snapshot_id;

      UPDATE public.bio_profiles
      SET is_published = TRUE, current_published_version_id = v_snapshot_id,
          published_at = now(), updated_at = now()
      WHERE id = v_profile.id AND workspace_id = p_workspace_id;

      v_published := jsonb_build_object(
        'ok', true, 'published_version_id', v_snapshot_id,
        'version_number', v_version, 'draft_version', v_profile.draft_version,
        'handle', v_profile.handle, 'published_at', now()
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'draft_version', v_profile.draft_version,
    'published', v_published
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_bio_studio(uuid, uuid, integer, jsonb, jsonb, jsonb, jsonb, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_bio_studio(uuid, uuid, integer, jsonb, jsonb, jsonb, jsonb, jsonb, boolean) TO service_role;
