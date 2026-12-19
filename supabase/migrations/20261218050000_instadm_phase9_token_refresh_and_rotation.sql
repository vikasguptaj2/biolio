-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.2) — TOKEN REFRESH LEASES, BACKOFF,
-- REVOCATION RACE FIX & KEY RING ROTATION (IG + BUFFER)
-- File: supabase/migrations/20261218050000_instadm_phase9_token_refresh_and_rotation.sql
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. PER-ACCOUNT REFRESH LEASES, BACKOFF & BUFFER KEY_ID TRACKING
-- =============================================================================
ALTER TABLE public.instagram_connections
  ADD COLUMN IF NOT EXISTS token_refresh_lease_owner TEXT,
  ADD COLUMN IF NOT EXISTS token_refresh_lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS token_refresh_failures INTEGER NOT NULL DEFAULT 0 CHECK (token_refresh_failures >= 0),
  ADD COLUMN IF NOT EXISTS next_token_refresh_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ig_connections_refresh_scan
  ON public.instagram_connections (provider_mode, status, token_expires_at ASC, next_token_refresh_at ASC)
  WHERE disconnected_at IS NULL;

ALTER TABLE private_integrations.buffer_credentials
  ADD COLUMN IF NOT EXISTS key_id TEXT;

UPDATE private_integrations.buffer_credentials
   SET key_id = pg_catalog.split_part(encrypted_api_key, '.', 2)
 WHERE key_id IS NULL
   AND encrypted_api_key LIKE 'v1.%'
   AND pg_catalog.split_part(encrypted_api_key, '.', 2) ~ '^[0-9a-f]{8}$';

CREATE OR REPLACE FUNCTION private_integrations.sync_buffer_credential_key_id()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.encrypted_api_key LIKE 'v1.%'
     AND pg_catalog.split_part(NEW.encrypted_api_key, '.', 2) ~ '^[0-9a-f]{8}$' THEN
    NEW.key_id := pg_catalog.split_part(NEW.encrypted_api_key, '.', 2);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_buffer_credential_key_id ON private_integrations.buffer_credentials;
CREATE TRIGGER trg_sync_buffer_credential_key_id
  BEFORE INSERT OR UPDATE OF encrypted_api_key ON private_integrations.buffer_credentials
  FOR EACH ROW EXECUTE FUNCTION private_integrations.sync_buffer_credential_key_id();

-- =============================================================================
-- 2. FIX REVOCATION <-> REFRESH CONCURRENCY RACE IN PHASE 4 RPCs (FORWARD-ONLY)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_rotate_instagram_credentials(
  p_connection_id UUID,
  p_expected_token_version INTEGER,
  p_credentials_ciphertext TEXT,
  p_key_id TEXT,
  p_key_version INTEGER DEFAULT 1,
  p_token_expires_at TIMESTAMPTZ DEFAULT NULL,
  p_mark_refreshed BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
   FOR UPDATE;

  IF NOT FOUND OR v_conn.disconnected_at IS NOT NULL OR v_conn.status = 'not_connected' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONNECTION_DISCONNECTED');
  END IF;

  -- Never allow background refresh/rotation to resurrect a revoked connection.
  IF v_conn.status = 'revoked' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'CONNECTION_REVOKED',
      'current_token_version', v_conn.token_version
    );
  END IF;

  IF v_conn.token_version <> p_expected_token_version THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'VERSION_CONFLICT',
      'current_token_version', v_conn.token_version
    );
  END IF;

  UPDATE public.instagram_connections
     SET token_expires_at = COALESCE(p_token_expires_at, token_expires_at),
         last_refreshed_at = CASE WHEN p_mark_refreshed THEN v_now ELSE last_refreshed_at END,
         token_refresh_attempted_at = v_now,
         token_refresh_lease_owner = NULL,
         token_refresh_lease_expires_at = NULL,
         token_refresh_failures = 0,
         next_token_refresh_at = NULL,
         credential_key_id = p_key_id,
         token_version = token_version + 1,
         status = CASE WHEN status IN ('expired', 'error', 'degraded') THEN 'connected'::public.ig_connection_status ELSE status END,
         last_error_code = CASE WHEN last_error_category = 'auth' OR last_error_category = 'token_revoked_by_meta' THEN NULL ELSE last_error_code END,
         last_error_category = CASE WHEN last_error_category = 'auth' OR last_error_category = 'token_revoked_by_meta' THEN NULL ELSE last_error_category END,
         last_error_message = CASE WHEN last_error_category = 'auth' OR last_error_category = 'token_revoked_by_meta' THEN NULL ELSE last_error_message END,
         updated_at = v_now
   WHERE id = p_connection_id
   RETURNING * INTO v_conn;

  INSERT INTO private_integrations.instagram_credentials (
    connection_id, encrypted_access_token, credentials_ciphertext,
    key_id, key_version, token_version, updated_at
  ) VALUES (
    p_connection_id,
    pg_catalog.convert_to(p_credentials_ciphertext, 'UTF8'),
    p_credentials_ciphertext,
    p_key_id,
    GREATEST(1, COALESCE(p_key_version, 1)),
    v_conn.token_version,
    v_now
  )
  ON CONFLICT (connection_id) DO UPDATE SET
    encrypted_access_token = EXCLUDED.encrypted_access_token,
    credentials_ciphertext = EXCLUDED.credentials_ciphertext,
    key_id = EXCLUDED.key_id,
    key_version = EXCLUDED.key_version,
    token_version = EXCLUDED.token_version,
    updated_at = v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'token_version', v_conn.token_version,
    'token_expires_at', v_conn.token_expires_at,
    'connection', pg_catalog.to_jsonb(v_conn)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_rotate_instagram_credentials(UUID, INTEGER, TEXT, TEXT, INTEGER, TIMESTAMPTZ, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_rotate_instagram_credentials(UUID, INTEGER, TEXT, TEXT, INTEGER, TIMESTAMPTZ, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_update_connection_diagnostics(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_actor_user_id UUID DEFAULT NULL,
  p_status public.ig_connection_status DEFAULT NULL,
  p_is_paused BOOLEAN DEFAULT NULL,
  p_webhook_subscribed BOOLEAN DEFAULT NULL,
  p_webhook_subscription_error TEXT DEFAULT NULL,
  p_last_error_code TEXT DEFAULT NULL,
  p_last_error_category TEXT DEFAULT NULL,
  p_last_error_message TEXT DEFAULT NULL,
  p_clear_error BOOLEAN DEFAULT FALSE,
  p_diagnostics JSONB DEFAULT NULL,
  p_ig_username TEXT DEFAULT NULL,
  p_display_name TEXT DEFAULT NULL,
  p_profile_picture_url TEXT DEFAULT NULL,
  p_account_type TEXT DEFAULT NULL,
  p_audit_action TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
     AND workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Instagram connection not found.');
  END IF;

  UPDATE public.instagram_connections
     SET status = COALESCE(p_status, status),
         is_paused = COALESCE(p_is_paused, is_paused),
         token_version = CASE
           WHEN p_status IN ('revoked', 'expired', 'not_connected')
                AND p_status IS DISTINCT FROM status
             THEN token_version + 1
           ELSE token_version
         END,
         token_refresh_lease_owner = CASE
           WHEN p_status IN ('revoked', 'expired', 'not_connected') THEN NULL
           ELSE token_refresh_lease_owner
         END,
         token_refresh_lease_expires_at = CASE
           WHEN p_status IN ('revoked', 'expired', 'not_connected') THEN NULL
           ELSE token_refresh_lease_expires_at
         END,
         webhook_subscribed = COALESCE(p_webhook_subscribed, webhook_subscribed),
         webhook_subscribed_at = CASE
           WHEN p_webhook_subscribed IS TRUE THEN v_now
           ELSE webhook_subscribed_at
         END,
         webhook_subscription_error = CASE
           WHEN p_webhook_subscribed IS TRUE THEN NULL
           WHEN p_webhook_subscription_error IS NOT NULL THEN pg_catalog.left(p_webhook_subscription_error, 400)
           ELSE webhook_subscription_error
         END,
         last_error_code = CASE
           WHEN p_clear_error THEN NULL
           WHEN p_last_error_code IS NOT NULL THEN pg_catalog.left(p_last_error_code, 100)
           ELSE last_error_code
         END,
         last_error_category = CASE
           WHEN p_clear_error THEN NULL
           WHEN p_last_error_category IS NOT NULL THEN pg_catalog.left(p_last_error_category, 100)
           ELSE last_error_category
         END,
         last_error_message = CASE
           WHEN p_clear_error THEN NULL
           WHEN p_last_error_message IS NOT NULL THEN pg_catalog.left(p_last_error_message, 500)
           ELSE last_error_message
         END,
         last_error_at = CASE
           WHEN p_clear_error THEN NULL
           WHEN p_last_error_code IS NOT NULL OR p_last_error_message IS NOT NULL THEN v_now
           ELSE last_error_at
         END,
         diagnostics = CASE
           WHEN p_diagnostics IS NOT NULL THEN COALESCE(diagnostics, '{}'::JSONB) || p_diagnostics
           ELSE diagnostics
         END,
         ig_username = COALESCE(NULLIF(pg_catalog.btrim(p_ig_username), ''), ig_username),
         display_name = COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), display_name),
         profile_picture_url = COALESCE(NULLIF(pg_catalog.btrim(p_profile_picture_url), ''), profile_picture_url),
         account_type = CASE
           WHEN p_account_type IN ('BUSINESS', 'CREATOR') THEN p_account_type
           ELSE account_type
         END,
         updated_at = v_now
   WHERE id = v_conn.id
   RETURNING * INTO v_conn;

  IF p_audit_action IS NOT NULL AND pg_catalog.btrim(p_audit_action) <> '' THEN
    INSERT INTO public.instadm_audit_logs (
      workspace_id, actor_user_id, action, target_type, target_id, metadata
    ) VALUES (
      p_workspace_id,
      p_actor_user_id,
      pg_catalog.btrim(p_audit_action),
      'instagram_connection',
      v_conn.id::text,
      jsonb_build_object(
        'status', v_conn.status,
        'last_error_code', v_conn.last_error_code
      )
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'connection', pg_catalog.to_jsonb(v_conn));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_update_connection_diagnostics(UUID, UUID, UUID, public.ig_connection_status, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT, BOOLEAN, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_update_connection_diagnostics(UUID, UUID, UUID, public.ig_connection_status, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT, BOOLEAN, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- =============================================================================
-- 3. ATOMIC REFRESH LEASE CLAIM, BACKOFF FAILURE RECORDING & BUFFER ROTATION
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_claim_token_refresh_candidates(
  p_worker_id TEXT,
  p_include_sandbox BOOLEAN DEFAULT FALSE,
  p_primary_key_id TEXT DEFAULT NULL,
  p_expiring_before TIMESTAMPTZ DEFAULT NULL,
  p_limit INTEGER DEFAULT 25,
  p_lease_seconds INTEGER DEFAULT 120,
  p_rotation_only BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_worker TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_worker_id, '')), '');
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 30), 600);
  v_expiring TIMESTAMPTZ := COALESCE(p_expiring_before, v_now + INTERVAL '10 days');
  v_clean_key TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_primary_key_id, '')), '');
  v_claimed JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_worker IS NULL THEN
    RAISE EXCEPTION 'p_worker_id is required.' USING ERRCODE = '22023';
  END IF;

  WITH candidates AS (
    SELECT c.id
      FROM public.instagram_connections c
     WHERE c.status = 'connected'
       AND c.disconnected_at IS NULL
       AND (COALESCE(p_include_sandbox, FALSE) OR c.provider_mode = 'live')
       AND (c.token_refresh_lease_expires_at IS NULL OR c.token_refresh_lease_expires_at <= v_now)
       AND (c.next_token_refresh_at IS NULL OR c.next_token_refresh_at <= v_now)
       AND (
         c.credential_key_id IS NULL
         OR (v_clean_key IS NOT NULL AND c.credential_key_id IS DISTINCT FROM v_clean_key)
         OR (
           NOT COALESCE(p_rotation_only, FALSE)
           AND (c.token_expires_at IS NULL OR c.token_expires_at <= v_expiring)
         )
       )
     ORDER BY COALESCE(c.token_expires_at, v_now) ASC, c.id ASC
     LIMIT v_limit
     FOR UPDATE OF c SKIP LOCKED
  ),
  locked AS (
    UPDATE public.instagram_connections c
       SET token_refresh_lease_owner = v_worker,
           token_refresh_lease_expires_at = v_now + pg_catalog.make_interval(secs => v_lease_secs),
           token_refresh_attempted_at = v_now,
           updated_at = v_now
      FROM candidates cand
     WHERE c.id = cand.id
     RETURNING c.id, c.workspace_id, c.provider_mode, c.token_version,
               c.token_expires_at, c.credential_key_id, c.token_refresh_failures
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l)), '[]'::JSONB)
    INTO v_claimed
    FROM locked l;

  RETURN jsonb_build_object(
    'ok', true,
    'claimed', v_claimed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_token_refresh_candidates(TEXT, BOOLEAN, TEXT, TIMESTAMPTZ, INTEGER, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_token_refresh_candidates(TEXT, BOOLEAN, TEXT, TIMESTAMPTZ, INTEGER, INTEGER, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_record_token_refresh_failure(
  p_connection_id UUID,
  p_expected_token_version INTEGER,
  p_error_code TEXT,
  p_error_category TEXT DEFAULT 'transient',
  p_error_message TEXT DEFAULT NULL,
  p_is_auth_failure BOOLEAN DEFAULT FALSE,
  p_retry_after_seconds INTEGER DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
  v_next_failures INTEGER;
  v_delay_secs INTEGER;
  v_next_retry TIMESTAMPTZ;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
   FOR UPDATE;

  IF NOT FOUND OR v_conn.disconnected_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONNECTION_DISCONNECTED');
  END IF;

  IF v_conn.status = 'revoked' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONNECTION_REVOKED');
  END IF;

  IF v_conn.token_version <> p_expected_token_version THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'VERSION_CONFLICT',
      'current_token_version', v_conn.token_version
    );
  END IF;

  IF COALESCE(p_is_auth_failure, FALSE) THEN
    UPDATE public.instagram_connections
       SET status = 'expired',
           token_version = token_version + 1,
           token_refresh_lease_owner = NULL,
           token_refresh_lease_expires_at = NULL,
           last_error_code = pg_catalog.left(COALESCE(p_error_code, 'TOKEN_EXPIRED'), 100),
           last_error_category = 'auth',
           last_error_message = pg_catalog.left(COALESCE(p_error_message, 'OAuth token rejected during refresh; reconnect required.'), 500),
           last_error_at = v_now,
           updated_at = v_now
     WHERE id = v_conn.id
     RETURNING * INTO v_conn;

    INSERT INTO public.instadm_audit_logs (
      workspace_id, actor_user_id, action, target_type, target_id, metadata
    ) VALUES (
      v_conn.workspace_id,
      NULL,
      'channel.token_expired',
      'instagram_connection',
      v_conn.id::text,
      jsonb_build_object('error_code', v_conn.last_error_code)
    );

    RETURN jsonb_build_object(
      'ok', true,
      'status', 'expired',
      'token_version', v_conn.token_version
    );
  END IF;

  v_next_failures := v_conn.token_refresh_failures + 1;
  v_delay_secs := LEAST(
    86400,
    GREATEST(
      COALESCE(p_retry_after_seconds, 0),
      (300 * pg_catalog.power(2, LEAST(v_conn.token_refresh_failures, 6)))::INTEGER
    )
  );
  v_next_retry := v_now + pg_catalog.make_interval(secs => v_delay_secs);

  UPDATE public.instagram_connections
     SET token_refresh_lease_owner = NULL,
         token_refresh_lease_expires_at = NULL,
         token_refresh_failures = v_next_failures,
         next_token_refresh_at = v_next_retry,
         last_error_code = pg_catalog.left(COALESCE(p_error_code, 'REFRESH_RETRY_SCHEDULED'), 100),
         last_error_category = pg_catalog.left(COALESCE(p_error_category, 'transient'), 100),
         last_error_message = pg_catalog.left(COALESCE(p_error_message, 'Token refresh deferred for retry backoff.'), 500),
         last_error_at = v_now,
         updated_at = v_now
   WHERE id = v_conn.id
   RETURNING * INTO v_conn;

  RETURN jsonb_build_object(
    'ok', true,
    'status', v_conn.status,
    'consecutive_failures', v_next_failures,
    'next_token_refresh_at', v_next_retry
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_token_refresh_failure(UUID, INTEGER, TEXT, TEXT, TEXT, BOOLEAN, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_token_refresh_failure(UUID, INTEGER, TEXT, TEXT, TEXT, BOOLEAN, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_list_and_claim_buffer_rotation(
  p_primary_key_id TEXT,
  p_limit INTEGER DEFAULT 50
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_key TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_primary_key_id, '')), '');
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
  v_rows JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_clean_key IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'items', '[]'::JSONB);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(jsonb_build_object(
    'workspace_id', b.workspace_id,
    'encrypted_api_key', b.encrypted_api_key,
    'key_id', b.key_id,
    'key_version', b.key_version
  )), '[]'::JSONB)
  INTO v_rows
  FROM (
    SELECT bc.workspace_id, bc.encrypted_api_key, bc.key_id, bc.key_version
      FROM private_integrations.buffer_credentials bc
     WHERE bc.key_id IS NULL
        OR bc.key_id IS DISTINCT FROM v_clean_key
     ORDER BY bc.updated_at ASC, bc.workspace_id ASC
     LIMIT v_limit
  ) b;

  RETURN jsonb_build_object(
    'ok', true,
    'items', v_rows
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_list_and_claim_buffer_rotation(TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_list_and_claim_buffer_rotation(TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_rotate_buffer_credential(
  p_workspace_id UUID,
  p_expected_ciphertext TEXT,
  p_new_ciphertext TEXT,
  p_new_key_id TEXT,
  p_new_key_version INTEGER DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.buffer_credentials%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.buffer_credentials
   WHERE workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NOT_FOUND');
  END IF;

  IF v_row.encrypted_api_key IS DISTINCT FROM p_expected_ciphertext THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VERSION_CONFLICT');
  END IF;

  UPDATE private_integrations.buffer_credentials
     SET encrypted_api_key = p_new_ciphertext,
         key_id = NULLIF(pg_catalog.btrim(p_new_key_id), ''),
         key_version = GREATEST(1, COALESCE(p_new_key_version, 1)),
         updated_at = v_now
   WHERE workspace_id = p_workspace_id;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', p_workspace_id,
    'key_id', p_new_key_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_rotate_buffer_credential(UUID, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_rotate_buffer_credential(UUID, TEXT, TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_keyring_rotation_status(
  p_actor_user_id UUID,
  p_actor_role_id TEXT,
  p_primary_key_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_clean_key TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_primary_key_id, '')), '');
  v_ig_total INTEGER := 0;
  v_ig_primary INTEGER := 0;
  v_ig_remaining INTEGER := 0;
  v_buf_total INTEGER := 0;
  v_buf_primary INTEGER := 0;
  v_buf_remaining INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'settings.manage')
    OR private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'queues.read')
    OR private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'automation.read')
  ) THEN
    RAISE EXCEPTION 'Credential keyring inspection permission required.' USING ERRCODE = '42501';
  END IF;

  SELECT
    pg_catalog.count(*)::INTEGER,
    pg_catalog.count(*) FILTER (WHERE v_clean_key IS NOT NULL AND ic.key_id = v_clean_key)::INTEGER,
    pg_catalog.count(*) FILTER (WHERE v_clean_key IS NULL OR ic.key_id IS NULL OR ic.key_id IS DISTINCT FROM v_clean_key)::INTEGER
    INTO v_ig_total, v_ig_primary, v_ig_remaining
    FROM private_integrations.instagram_credentials ic;

  SELECT
    pg_catalog.count(*)::INTEGER,
    pg_catalog.count(*) FILTER (WHERE v_clean_key IS NOT NULL AND bc.key_id = v_clean_key)::INTEGER,
    pg_catalog.count(*) FILTER (WHERE v_clean_key IS NULL OR bc.key_id IS NULL OR bc.key_id IS DISTINCT FROM v_clean_key)::INTEGER
    INTO v_buf_total, v_buf_primary, v_buf_remaining
    FROM private_integrations.buffer_credentials bc;

  RETURN jsonb_build_object(
    'primary_key_id', v_clean_key,
    'instagram_credentials', jsonb_build_object(
      'total', v_ig_total,
      'on_primary', v_ig_primary,
      'remaining_rotation', v_ig_remaining
    ),
    'buffer_credentials', jsonb_build_object(
      'total', v_buf_total,
      'on_primary', v_buf_primary,
      'remaining_rotation', v_buf_remaining
    ),
    'total_remaining_rotation', v_ig_remaining + v_buf_remaining
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_keyring_rotation_status(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_keyring_rotation_status(UUID, TEXT, TEXT) TO service_role;

COMMIT;
