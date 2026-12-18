-- =============================================================================
-- BIOLIO INSTADM PHASE 7.11 — V1 TRACKED LINK SLUG ALIGNMENT ON SNAPSHOT
-- Forward-only migration: preserves canonical initial tracked_link slug in
-- instadm_rule_version_links when unclaimed, while strictly allocating fresh
-- immutable slugs on subsequent rule versions so prior delivered links never change.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.instadm_create_rule_version(
  p_rule_id UUID,
  p_workspace_id UUID,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rule public.automation_rules%ROWTYPE;
  v_next_ver INTEGER;
  v_version_id UUID;
  v_link RECORD;
  v_ver_slug TEXT;
  v_slug_taken BOOLEAN;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rule
    FROM public.automation_rules
   WHERE id = p_rule_id AND workspace_id = p_workspace_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'RULE_NOT_FOUND');
  END IF;

  SELECT COALESCE(pg_catalog.max(version_number), 0) + 1
    INTO v_next_ver
    FROM public.instadm_rule_versions
   WHERE rule_id = p_rule_id;

  INSERT INTO public.instadm_rule_versions (
    rule_id, workspace_id, version_number, trigger_type, post_scope,
    media_ids, buffer_post_id, match_mode, keywords, whole_word,
    once_per_contact, response_config, created_by
  ) VALUES (
    v_rule.id, v_rule.workspace_id, v_next_ver, v_rule.trigger_type, v_rule.post_scope,
    v_rule.target_media_ids, v_rule.buffer_post_id, v_rule.conversa_match_mode,
    v_rule.keywords, v_rule.whole_word, v_rule.once_per_contact, v_rule.response_config,
    p_actor_user_id
  )
  RETURNING id INTO v_version_id;

  -- Snapshot tracked links immutably per rule_version_id so automation edits never hijack
  -- earlier delivered URLs. When the tracked link's canonical slug has not yet been claimed
  -- by any rule version (v1 or newly added link positions), preserve v_link.slug so builder
  -- previews match delivered v1 links; subsequent versions allocate fresh immutable slugs.
  FOR v_link IN
    SELECT * FROM public.instadm_tracked_links
     WHERE rule_id = v_rule.id AND workspace_id = v_rule.workspace_id
     ORDER BY position ASC
  LOOP
    SELECT EXISTS (
      SELECT 1
        FROM public.instadm_rule_version_links rvl
       WHERE rvl.slug = v_link.slug
    ) INTO v_slug_taken;

    IF NOT v_slug_taken THEN
      v_ver_slug := v_link.slug;
    ELSE
      v_ver_slug := pg_catalog.left(
        pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''),
        12
      );
    END IF;

    INSERT INTO public.instadm_rule_version_links (
      workspace_id, rule_id, rule_version_id, tracked_link_id,
      position, slug, label, destination_url, is_active, created_at
    ) VALUES (
      v_rule.workspace_id, v_rule.id, v_version_id, v_link.id,
      v_link.position, v_ver_slug, v_link.label, v_link.destination_url,
      COALESCE(v_link.is_active, TRUE), pg_catalog.clock_timestamp()
    );
  END LOOP;

  UPDATE public.automation_rules
     SET rule_version = v_next_ver,
         current_version_id = v_version_id,
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = v_rule.id;

  RETURN jsonb_build_object('ok', true, 'version_id', v_version_id, 'version_number', v_next_ver);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_create_rule_version(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_create_rule_version(UUID, UUID, UUID) TO service_role;
