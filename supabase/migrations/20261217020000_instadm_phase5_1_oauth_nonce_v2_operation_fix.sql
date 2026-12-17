-- =============================================================================
-- BIOLIO INSTADM PHASE 5.1 — FORWARD-ONLY OAUTH NONCE V2 OPERATION FIX
-- File: supabase/migrations/20261217020000_instadm_phase5_1_oauth_nonce_v2_operation_fix.sql
--
-- Root cause fixed:
--   `20261217010000` added `operation TEXT NOT NULL DEFAULT 'connect'` alongside
--   `chk_oauth_nonces_operation_target`. Because Postgres applies column DEFAULT
--   values BEFORE `BEFORE INSERT` triggers run, legacy `instadm_issue_oauth_nonce_v2`
--   inserts with non-null `p_target_connection_id` defaulted `NEW.operation` to
--   `'connect'` before `enforce_oauth_nonce_invariants()` could infer `'reconnect'`.
--
-- Resolution:
--   1. Drop the table-level column default on `oauth_nonces.operation` so omitted
--      `operation` enters the BEFORE INSERT trigger as NULL and is derived safely
--      from `target_connection_id`, while explicit conflicting writes still fail
--      `chk_oauth_nonces_operation_target`.
--   2. Harden `public.instadm_issue_oauth_nonce_v2` explicitly to derive
--      `operation` and enforce `is_safe_oauth_redirect_path`.
-- =============================================================================

ALTER TABLE private_integrations.oauth_nonces
  ALTER COLUMN operation DROP DEFAULT;

CREATE OR REPLACE FUNCTION public.instadm_issue_oauth_nonce_v2(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram',
  p_login_product TEXT DEFAULT 'instagram_login',
  p_redirect_to TEXT DEFAULT NULL,
  p_target_connection_id UUID DEFAULT NULL,
  p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 600), 60), 1800);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_ttl::double precision);
  v_redirect TEXT := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_redirect_to, '')), ''), '/dashboard/automation/accounts');
  v_operation TEXT := CASE WHEN p_target_connection_id IS NOT NULL THEN 'reconnect' ELSE 'connect' END;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_nonce_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_nonce_hash)) < 32 THEN
    RAISE EXCEPTION 'Invalid OAuth nonce hash.' USING ERRCODE = '22023';
  END IF;

  IF p_login_product IS NULL OR p_login_product NOT IN ('instagram_login', 'facebook_login', 'sandbox') THEN
    RAISE EXCEPTION 'INVALID_LOGIN_PRODUCT' USING ERRCODE = '22023';
  END IF;

  IF NOT private_integrations.is_safe_oauth_redirect_path(v_redirect) THEN
    RAISE EXCEPTION 'INVALID_REDIRECT_PATH' USING ERRCODE = '22023';
  END IF;

  DELETE FROM private_integrations.oauth_nonces
   WHERE expires_at < v_now - INTERVAL '1 day';

  IF p_target_connection_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.instagram_connections ic
       WHERE ic.id = p_target_connection_id
         AND ic.workspace_id = p_workspace_id
         AND ic.channel_type = p_channel_type
    ) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 404,
        'code', 'CONNECTION_NOT_FOUND',
        'message', 'Target channel connection not found in this workspace.'
      );
    END IF;
  END IF;

  INSERT INTO private_integrations.oauth_nonces (
    nonce_hash, workspace_id, user_id, channel_type, login_product,
    operation, redirect_to, target_connection_id, expires_at
  ) VALUES (
    pg_catalog.btrim(p_nonce_hash), p_workspace_id, p_user_id,
    p_channel_type, p_login_product, v_operation, v_redirect, p_target_connection_id,
    v_exp
  );

  RETURN jsonb_build_object(
    'ok', true,
    'operation', v_operation,
    'expires_at', v_exp,
    'target_connection_id', p_target_connection_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_issue_oauth_nonce_v2(TEXT, UUID, UUID, TEXT, TEXT, TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_issue_oauth_nonce_v2(TEXT, UUID, UUID, TEXT, TEXT, TEXT, UUID, INTEGER) TO service_role;
