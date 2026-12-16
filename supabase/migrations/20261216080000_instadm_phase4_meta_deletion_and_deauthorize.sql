-- =============================================================================
-- BIOLIO INSTADM PHASE 4 — TENANT-SAFE META DELETION & DEAUTHORIZE SCOPE
-- File: supabase/migrations/20261216080000_instadm_phase4_meta_deletion_and_deauthorize.sql
--
-- Forward-only remediation:
--   1. Scopes `instadm_process_meta_data_deletion` to active / non-disconnected
--      live connections (`disconnected_at IS NULL AND status <> 'not_connected'`)
--      so previously disconnected historical connections in another workspace are
--      not mutated or polluted with foreign deletion audit events, while purging
--      any leftover credential rows defensively.
--   2. Adds `instadm_process_meta_deauthorize` for Meta Deauthorize signed_request
--      callbacks (`channel.meta_deauthorized`).
-- =============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.instadm_process_meta_data_deletion(
  p_confirmation_code TEXT,
  p_external_user_id TEXT,
  p_external_user_id_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn RECORD;
  v_revoked_count INTEGER := 0;
  v_req_id UUID;
  v_ext_id TEXT := pg_catalog.btrim(COALESCE(p_external_user_id, ''));
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  -- Defensively purge any credential rows for this live external user ID across all connections
  DELETE FROM private_integrations.instagram_credentials ic
   USING public.instagram_connections c
   WHERE ic.connection_id = c.id
     AND c.channel_type = 'instagram'
     AND c.provider_mode = 'live'
     AND c.ig_user_id = v_ext_id;

  -- Only revoke and audit currently connected / non-disconnected live connections
  FOR v_conn IN
    SELECT id, workspace_id, ig_user_id, ig_username, provider_mode
      FROM public.instagram_connections
     WHERE channel_type = 'instagram'
       AND provider_mode = 'live'
       AND ig_user_id = v_ext_id
       AND disconnected_at IS NULL
       AND status <> 'not_connected'
     FOR UPDATE
  LOOP
    UPDATE public.instagram_connections
       SET status = 'revoked',
           disconnected_at = v_now,
           webhook_subscribed = FALSE,
           is_paused = TRUE,
           last_error_code = 'META_DATA_DELETION',
           last_error_category = 'auth',
           last_error_message = 'Credentials purged after Meta data deletion callback.',
           last_error_at = v_now,
           token_version = token_version + 1,
           updated_at = v_now
     WHERE id = v_conn.id;

    UPDATE public.automation_rules
       SET status = 'PAUSED',
           is_enabled = FALSE,
           updated_at = v_now
     WHERE instagram_connection_id = v_conn.id
       AND workspace_id = v_conn.workspace_id
       AND (status = 'ACTIVE' OR is_enabled = TRUE);

    INSERT INTO public.instadm_audit_logs (
      workspace_id, actor_user_id, action, target_type, target_id, metadata
    ) VALUES (
      v_conn.workspace_id,
      NULL,
      'channel.meta_data_deletion',
      'instagram_connection',
      v_conn.id::text,
      jsonb_build_object('confirmation_code', p_confirmation_code, 'provider_mode', v_conn.provider_mode)
    );

    v_revoked_count := v_revoked_count + 1;
  END LOOP;

  INSERT INTO public.instadm_data_deletion_requests (
    confirmation_code, channel_type, external_user_id_hash,
    status, connections_revoked, summary, requested_at, completed_at
  ) VALUES (
    p_confirmation_code,
    'instagram',
    p_external_user_id_hash,
    'completed',
    v_revoked_count,
    'Meta App data deletion callback processed; active live credentials removed.',
    v_now,
    v_now
  )
  RETURNING id INTO v_req_id;

  RETURN jsonb_build_object(
    'ok', true,
    'request_id', v_req_id,
    'confirmation_code', p_confirmation_code,
    'connections_revoked', v_revoked_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_process_meta_data_deletion(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_process_meta_data_deletion(TEXT, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_process_meta_deauthorize(
  p_external_user_id TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn RECORD;
  v_revoked_count INTEGER := 0;
  v_ext_id TEXT := pg_catalog.btrim(COALESCE(p_external_user_id, ''));
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  DELETE FROM private_integrations.instagram_credentials ic
   USING public.instagram_connections c
   WHERE ic.connection_id = c.id
     AND c.channel_type = 'instagram'
     AND c.provider_mode = 'live'
     AND c.ig_user_id = v_ext_id;

  FOR v_conn IN
    SELECT id, workspace_id, ig_user_id, ig_username, provider_mode
      FROM public.instagram_connections
     WHERE channel_type = 'instagram'
       AND provider_mode = 'live'
       AND ig_user_id = v_ext_id
       AND disconnected_at IS NULL
       AND status <> 'not_connected'
     FOR UPDATE
  LOOP
    UPDATE public.instagram_connections
       SET status = 'revoked',
           disconnected_at = v_now,
           webhook_subscribed = FALSE,
           is_paused = TRUE,
           last_error_code = 'META_DEAUTHORIZED',
           last_error_category = 'auth',
           last_error_message = 'Access revoked by account owner in Instagram settings.',
           last_error_at = v_now,
           token_version = token_version + 1,
           updated_at = v_now
     WHERE id = v_conn.id;

    UPDATE public.automation_rules
       SET status = 'PAUSED',
           is_enabled = FALSE,
           updated_at = v_now
     WHERE instagram_connection_id = v_conn.id
       AND workspace_id = v_conn.workspace_id
       AND (status = 'ACTIVE' OR is_enabled = TRUE);

    INSERT INTO public.instadm_audit_logs (
      workspace_id, actor_user_id, action, target_type, target_id, metadata
    ) VALUES (
      v_conn.workspace_id,
      NULL,
      'channel.meta_deauthorized',
      'instagram_connection',
      v_conn.id::text,
      jsonb_build_object('provider_mode', v_conn.provider_mode)
    );

    v_revoked_count := v_revoked_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'connections_revoked', v_revoked_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_process_meta_deauthorize(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_process_meta_deauthorize(TEXT) TO service_role;

COMMIT;
