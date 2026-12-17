-- =============================================================================
-- BIOLIO INSTADM PHASE 5.1 — SECURITY & RELIABILITY REMEDIATION MIGRATION
-- Forward-only migration (never alters prior applied migration files).
--
-- Scope:
-- 1. OAuth nonce session binding (`session_id_hash`), explicit `operation`
--    ('connect' | 'reconnect'), strict `login_product` whitelist, and DB-level
--    internal redirect path validation (`is_safe_oauth_redirect_path`).
-- 2. Strict provider-mode-filtered claiming (`instadm_claim_inbound_jobs_v3`,
--    `instadm_claim_outbound_jobs_v2`) so sandbox workers never claim live jobs.
-- 3. Non-attempt-burning deferral RPC (`instadm_defer_inbound_job`) for paused
--    live automation without consuming retry budgets or dead-lettering.
-- 4. Two-phase MFA recovery locking (`instadm_begin_mfa_recovery`,
--    `instadm_abort_mfa_recovery`, `instadm_finalize_mfa_recovery`) so Auth
--    factor deletion failures never permanently burn a creator's backup code.
-- =============================================================================

-- =============================================================================
-- 1. OAUTH NONCES SCHEMA HARDENING & REDIRECT VALIDATION
-- =============================================================================
ALTER TABLE private_integrations.oauth_nonces
  ADD COLUMN IF NOT EXISTS session_id_hash TEXT,
  ADD COLUMN IF NOT EXISTS operation TEXT;

UPDATE private_integrations.oauth_nonces
   SET operation = CASE
     WHEN target_connection_id IS NOT NULL THEN 'reconnect'
     ELSE 'connect'
   END
 WHERE operation IS NULL;

ALTER TABLE private_integrations.oauth_nonces
  ALTER COLUMN operation SET DEFAULT 'connect',
  ALTER COLUMN operation SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_oauth_nonces_operation'
       AND conrelid = 'private_integrations.oauth_nonces'::regclass
  ) THEN
    ALTER TABLE private_integrations.oauth_nonces
      ADD CONSTRAINT chk_oauth_nonces_operation
      CHECK (operation IN ('connect', 'reconnect'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_oauth_nonces_operation_target'
       AND conrelid = 'private_integrations.oauth_nonces'::regclass
  ) THEN
    ALTER TABLE private_integrations.oauth_nonces
      ADD CONSTRAINT chk_oauth_nonces_operation_target
      CHECK (
        (operation = 'connect' AND target_connection_id IS NULL)
        OR (operation = 'reconnect' AND target_connection_id IS NOT NULL)
      );
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_oauth_nonces_session_id_hash
  ON private_integrations.oauth_nonces (session_id_hash)
  WHERE session_id_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION private_integrations.is_safe_oauth_redirect_path(p_path TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_clean TEXT;
  v_path_only TEXT;
  v_query TEXT;
  v_lower TEXT;
BEGIN
  IF p_path IS NULL THEN
    RETURN FALSE;
  END IF;
  IF pg_catalog.btrim(p_path) <> p_path THEN
    RETURN FALSE;
  END IF;
  v_clean := p_path;
  IF pg_catalog.char_length(v_clean) < 1 OR pg_catalog.char_length(v_clean) > 512 THEN
    RETURN FALSE;
  END IF;
  -- Reject whitespace, control chars, backslashes, or fragments
  IF v_clean ~ E'[\\x01-\\x20\\x7F]' OR pg_catalog.strpos(v_clean, E'\\') > 0 OR pg_catalog.strpos(v_clean, '#') > 0 THEN
    RETURN FALSE;
  END IF;
  v_lower := pg_catalog.lower(v_clean);
  IF v_lower ~ '(^//|://|%2f|%5c|%2e|%00)' THEN
    RETURN FALSE;
  END IF;
  v_path_only := pg_catalog.split_part(v_clean, '?', 1);
  -- Allow only internal /dashboard paths without dot-segments or empty slashes
  IF v_path_only !~ '^/dashboard(?:/[A-Za-z0-9_-]+)*$' THEN
    RETURN FALSE;
  END IF;
  IF pg_catalog.strpos(v_clean, '?') > 0 THEN
    v_query := pg_catalog.substr(v_clean, pg_catalog.strpos(v_clean, '?') + 1);
    IF v_query !~ '^[A-Za-z0-9._~&=+%-]*$' THEN
      RETURN FALSE;
    END IF;
  END IF;
  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION private_integrations.is_safe_oauth_redirect_path(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_integrations.is_safe_oauth_redirect_path(TEXT) TO service_role;

-- Enforce safe internal redirect path across ALL write paths into oauth_nonces (including legacy v1/v2 overloads)
CREATE OR REPLACE FUNCTION private_integrations.enforce_oauth_nonce_invariants()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.redirect_to IS NULL OR pg_catalog.btrim(NEW.redirect_to) = '' THEN
    NEW.redirect_to := '/dashboard/automation/accounts';
  END IF;
  IF NOT private_integrations.is_safe_oauth_redirect_path(NEW.redirect_to) THEN
    RAISE EXCEPTION 'INVALID_REDIRECT_PATH: OAuth redirect destination must be a safe internal /dashboard path.'
      USING ERRCODE = '22023';
  END IF;
  IF NEW.operation IS NULL THEN
    NEW.operation := CASE WHEN NEW.target_connection_id IS NOT NULL THEN 'reconnect' ELSE 'connect' END;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_oauth_nonce_invariants ON private_integrations.oauth_nonces;
CREATE TRIGGER trg_enforce_oauth_nonce_invariants
  BEFORE INSERT OR UPDATE ON private_integrations.oauth_nonces
  FOR EACH ROW
  EXECUTE FUNCTION private_integrations.enforce_oauth_nonce_invariants();

-- Harden v1 nonce issuer redirect handling while keeping existing Phase 2 signature compatible
CREATE OR REPLACE FUNCTION public.instadm_issue_oauth_nonce(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram',
  p_login_product TEXT DEFAULT 'instagram_login',
  p_redirect_to TEXT DEFAULT NULL,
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
  v_redirect TEXT := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_redirect_to, '')), ''), '/dashboard/automation/accounts');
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

  INSERT INTO private_integrations.oauth_nonces (
    nonce_hash, workspace_id, user_id, channel_type, login_product, operation, redirect_to, expires_at
  ) VALUES (
    pg_catalog.btrim(p_nonce_hash), p_workspace_id, p_user_id,
    p_channel_type, p_login_product, 'connect', v_redirect,
    v_now + pg_catalog.make_interval(secs => v_ttl::double precision)
  );

  RETURN jsonb_build_object('ok', true, 'expires_at', v_now + pg_catalog.make_interval(secs => v_ttl::double precision));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_issue_oauth_nonce(TEXT, UUID, UUID, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_issue_oauth_nonce(TEXT, UUID, UUID, TEXT, TEXT, TEXT, INTEGER) TO service_role;

-- Harden v1 nonce consumer redirect output check while preserving Phase 2 signature
CREATE OR REPLACE FUNCTION public.instadm_consume_oauth_nonce(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_channel_type TEXT DEFAULT 'instagram'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.oauth_nonces%ROWTYPE;
  v_safe_redirect TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.oauth_nonces
   WHERE nonce_hash = pg_catalog.btrim(COALESCE(p_nonce_hash, ''))
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_NOT_FOUND');
  END IF;
  IF v_row.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_ALREADY_CONSUMED');
  END IF;
  IF v_row.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_EXPIRED');
  END IF;
  IF v_row.workspace_id <> p_workspace_id OR v_row.user_id <> p_user_id OR v_row.channel_type <> p_channel_type THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  v_safe_redirect := CASE
    WHEN private_integrations.is_safe_oauth_redirect_path(v_row.redirect_to) THEN v_row.redirect_to
    ELSE '/dashboard/automation/accounts'
  END;

  UPDATE private_integrations.oauth_nonces
     SET consumed_at = v_now
   WHERE nonce_hash = v_row.nonce_hash;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', v_row.workspace_id,
    'user_id', v_row.user_id,
    'login_product', v_row.login_product,
    'operation', v_row.operation,
    'target_connection_id', v_row.target_connection_id,
    'redirect_to', v_safe_redirect
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) TO service_role;

-- Phase 5.1 strict session-, operation-, loginProduct-, channel-, target-bound OAuth nonce issuer (v3)
CREATE OR REPLACE FUNCTION public.instadm_issue_oauth_nonce_v3(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_session_id_hash TEXT,
  p_channel_type TEXT,
  p_login_product TEXT,
  p_operation TEXT,
  p_target_connection_id UUID DEFAULT NULL,
  p_redirect_to TEXT DEFAULT '/dashboard/automation/accounts',
  p_ttl_seconds INTEGER DEFAULT 600
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 600), 60), 900);
  v_redirect TEXT := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_redirect_to, '')), ''), '/dashboard/automation/accounts');
  v_expected_mode TEXT;
  v_target_exists BOOLEAN;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_nonce_hash IS NULL OR pg_catalog.btrim(p_nonce_hash) !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_NONCE_HASH' USING ERRCODE = '22023';
  END IF;

  IF p_session_id_hash IS NULL OR pg_catalog.btrim(p_session_id_hash) !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_SESSION_BINDING' USING ERRCODE = '22023';
  END IF;

  IF p_channel_type IS NULL OR p_channel_type <> 'instagram' THEN
    RAISE EXCEPTION 'INVALID_CHANNEL_TYPE' USING ERRCODE = '22023';
  END IF;

  IF p_login_product IS NULL OR p_login_product NOT IN ('instagram_login', 'sandbox') THEN
    RAISE EXCEPTION 'INVALID_LOGIN_PRODUCT' USING ERRCODE = '22023';
  END IF;

  IF p_operation IS NULL OR p_operation NOT IN ('connect', 'reconnect') THEN
    RAISE EXCEPTION 'INVALID_OAUTH_OPERATION' USING ERRCODE = '22023';
  END IF;

  IF p_operation = 'connect' AND p_target_connection_id IS NOT NULL THEN
    RAISE EXCEPTION 'INVALID_OAUTH_OPERATION_TARGET' USING ERRCODE = '22023';
  END IF;

  IF p_operation = 'reconnect' THEN
    IF p_target_connection_id IS NULL THEN
      RAISE EXCEPTION 'RECONNECT_TARGET_REQUIRED' USING ERRCODE = '22023';
    END IF;
    v_expected_mode := CASE WHEN p_login_product = 'sandbox' THEN 'sandbox' ELSE 'live' END;
    SELECT EXISTS (
      SELECT 1
        FROM public.instagram_connections c
       WHERE c.id = p_target_connection_id
         AND c.workspace_id = p_workspace_id
         AND c.channel_type = p_channel_type
         AND c.provider_mode = v_expected_mode
    ) INTO v_target_exists;
    IF NOT v_target_exists THEN
      RAISE EXCEPTION 'RECONNECT_TARGET_NOT_FOUND' USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NOT private_integrations.is_safe_oauth_redirect_path(v_redirect) THEN
    RAISE EXCEPTION 'INVALID_REDIRECT_PATH' USING ERRCODE = '22023';
  END IF;

  DELETE FROM private_integrations.oauth_nonces
   WHERE expires_at < v_now - INTERVAL '1 day';

  INSERT INTO private_integrations.oauth_nonces (
    nonce_hash,
    workspace_id,
    user_id,
    session_id_hash,
    channel_type,
    login_product,
    operation,
    target_connection_id,
    redirect_to,
    expires_at
  ) VALUES (
    pg_catalog.btrim(p_nonce_hash),
    p_workspace_id,
    p_user_id,
    pg_catalog.btrim(p_session_id_hash),
    p_channel_type,
    p_login_product,
    p_operation,
    p_target_connection_id,
    v_redirect,
    v_now + pg_catalog.make_interval(secs => v_ttl::double precision)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'operation', p_operation,
    'login_product', p_login_product,
    'expires_at', v_now + pg_catalog.make_interval(secs => v_ttl::double precision)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_issue_oauth_nonce_v3(TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_issue_oauth_nonce_v3(TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, INTEGER) TO service_role;

-- Phase 5.1 strict session-, operation-, loginProduct-, channel-, target-bound OAuth nonce consumer (v2)
CREATE OR REPLACE FUNCTION public.instadm_consume_oauth_nonce_v2(
  p_nonce_hash TEXT,
  p_workspace_id UUID,
  p_user_id UUID,
  p_session_id_hash TEXT,
  p_channel_type TEXT,
  p_login_product TEXT,
  p_operation TEXT,
  p_target_connection_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.oauth_nonces%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_session_id_hash IS NULL OR pg_catalog.btrim(p_session_id_hash) !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OAUTH_SESSION_MISMATCH');
  END IF;

  IF p_channel_type IS NULL OR p_channel_type <> 'instagram' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  IF p_login_product IS NULL OR p_login_product NOT IN ('instagram_login', 'sandbox') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  IF p_operation IS NULL OR p_operation NOT IN ('connect', 'reconnect') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.oauth_nonces
   WHERE nonce_hash = pg_catalog.btrim(COALESCE(p_nonce_hash, ''))
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_NOT_FOUND');
  END IF;

  -- Check bindings BEFORE revealing replay/consumption to mismatched actors/sessions,
  -- and NEVER consume when bindings mismatch.
  IF v_row.user_id IS DISTINCT FROM p_user_id
     OR v_row.workspace_id IS DISTINCT FROM p_workspace_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  IF v_row.session_id_hash IS NULL
     OR v_row.session_id_hash IS DISTINCT FROM pg_catalog.btrim(p_session_id_hash) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'OAUTH_SESSION_MISMATCH');
  END IF;

  IF v_row.channel_type IS DISTINCT FROM p_channel_type
     OR v_row.login_product IS DISTINCT FROM p_login_product
     OR v_row.operation IS DISTINCT FROM p_operation
     OR v_row.target_connection_id IS DISTINCT FROM p_target_connection_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_BINDING_MISMATCH');
  END IF;

  IF v_row.consumed_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_ALREADY_CONSUMED');
  END IF;

  IF v_row.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NONCE_EXPIRED');
  END IF;

  IF NOT private_integrations.is_safe_oauth_redirect_path(v_row.redirect_to) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_REDIRECT_PATH');
  END IF;

  UPDATE private_integrations.oauth_nonces
     SET consumed_at = v_now
   WHERE nonce_hash = v_row.nonce_hash;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', v_row.workspace_id,
    'user_id', v_row.user_id,
    'channel_type', v_row.channel_type,
    'login_product', v_row.login_product,
    'operation', v_row.operation,
    'target_connection_id', v_row.target_connection_id,
    'redirect_to', v_row.redirect_to
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_oauth_nonce_v2(TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_oauth_nonce_v2(TEXT, UUID, UUID, TEXT, TEXT, TEXT, TEXT, UUID) TO service_role;

-- =============================================================================
-- 2. MODE-FILTERED QUEUE CLAIMING & NON-ATTEMPT-BURNING PAUSE DEFERRAL
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_claim_inbound_jobs_v3(
  p_worker_id TEXT,
  p_provider_mode TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 120,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  inbound_event_id UUID,
  workspace_id UUID,
  connection_id UUID,
  idempotency_key TEXT,
  status TEXT,
  priority INTEGER,
  attempt_count INTEGER,
  max_attempts INTEGER,
  available_at TIMESTAMPTZ,
  lease_owner TEXT,
  lease_token UUID,
  fence_token BIGINT,
  lease_expires_at TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  channel_type TEXT,
  provider_mode TEXT,
  event_kind TEXT,
  external_account_id TEXT,
  external_event_id TEXT,
  dedup_key TEXT,
  payload JSONB,
  payload_summary JSONB,
  signature_verified BOOLEAN,
  event_occurred_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  correlation_id TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 5), 600);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_provider_mode IS NULL OR p_provider_mode NOT IN ('sandbox', 'live') THEN
    RAISE EXCEPTION 'INVALID_PROVIDER_MODE: %', COALESCE(p_provider_mode, 'NULL') USING ERRCODE = '22023';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'inbound', GREATEST(v_lease_secs, 90), p_hostname);

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_inbound_queue q
      JOIN public.instadm_inbound_events ev ON ev.id = q.inbound_event_id
     WHERE ev.provider_mode = p_provider_mode
       AND (
         (q.status IN ('ready', 'delayed') AND q.available_at <= v_now)
         OR (q.status = 'leased' AND q.lease_expires_at <= v_now)
       )
       AND q.attempt_count < q.max_attempts
     ORDER BY q.priority ASC, q.available_at ASC, q.created_at ASC
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  claimed AS (
    UPDATE private_integrations.instadm_inbound_queue t
       SET status = 'leased',
           lease_owner = p_worker_id,
           lease_token = pg_catalog.gen_random_uuid(),
           fence_token = t.fence_token + 1,
           lease_expires_at = v_exp,
           attempt_count = t.attempt_count + 1,
           updated_at = v_now
      FROM candidate c
     WHERE t.id = c.id
     RETURNING t.*
  ),
  marked_events AS (
    UPDATE public.instadm_inbound_events e
       SET status = 'processing'
     WHERE e.id IN (SELECT cl2.inbound_event_id FROM claimed cl2)
       AND e.status IN ('queued', 'processing')
  )
  SELECT
    cl.id,
    cl.inbound_event_id,
    cl.workspace_id,
    cl.connection_id,
    cl.idempotency_key,
    cl.status,
    cl.priority,
    cl.attempt_count,
    cl.max_attempts,
    cl.available_at,
    cl.lease_owner,
    cl.lease_token,
    cl.fence_token,
    cl.lease_expires_at,
    cl.last_error_code,
    cl.created_at,
    ev.channel_type,
    ev.provider_mode,
    ev.event_kind,
    ev.external_account_id,
    ev.external_event_id,
    ev.dedup_key,
    ev.payload,
    ev.payload_summary,
    ev.signature_verified,
    ev.event_occurred_at,
    ev.received_at,
    ev.correlation_id
  FROM claimed cl
  JOIN public.instadm_inbound_events ev ON ev.id = cl.inbound_event_id;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_inbound_jobs_v3(TEXT, TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_inbound_jobs_v3(TEXT, TEXT, INTEGER, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_defer_inbound_job(
  p_job_id UUID,
  p_worker_id TEXT,
  p_lease_token UUID,
  p_fence_token BIGINT,
  p_reason_code TEXT DEFAULT 'LIVE_AUTOMATION_PAUSED',
  p_reason_message TEXT DEFAULT 'Live automation paused; deferred without consuming retry attempt.',
  p_delay_seconds INTEGER DEFAULT 300
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_delay INTEGER := LEAST(GREATEST(COALESCE(p_delay_seconds, 300), 10), 86400);
  v_row private_integrations.instadm_inbound_queue%ROWTYPE;
  v_restored_attempts INTEGER;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.instadm_inbound_queue
   WHERE id = p_job_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.status <> 'leased'
     OR v_row.lease_owner IS DISTINCT FROM p_worker_id
     OR v_row.lease_token IS DISTINCT FROM p_lease_token
     OR v_row.fence_token IS DISTINCT FROM p_fence_token
     OR v_row.lease_expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LEASE_FENCE_LOST');
  END IF;

  -- Refund the claim-time increment so intentional pause/deferral NEVER exhausts retry budgets or dead-letters
  v_restored_attempts := GREATEST(0, v_row.attempt_count - 1);

  UPDATE private_integrations.instadm_inbound_queue
     SET status = 'delayed',
         available_at = v_now + pg_catalog.make_interval(secs => v_delay::double precision),
         attempt_count = v_restored_attempts,
         lease_owner = NULL,
         lease_token = NULL,
         lease_expires_at = NULL,
         last_error_code = pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(p_reason_code), ''), 'LIVE_AUTOMATION_PAUSED'), 120),
         last_error_message = pg_catalog.left(COALESCE(p_reason_message, ''), 500),
         updated_at = v_now
   WHERE id = v_row.id;

  UPDATE public.instadm_inbound_events
     SET status = 'queued'
   WHERE id = v_row.inbound_event_id
     AND status = 'processing';

  RETURN jsonb_build_object(
    'ok', true,
    'job_id', v_row.id,
    'inbound_event_id', v_row.inbound_event_id,
    'status', 'delayed',
    'deferred', true,
    'attempt_count', v_restored_attempts,
    'dead_lettered', false
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_defer_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_defer_inbound_job(UUID, TEXT, UUID, BIGINT, TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_outbound_jobs_v2(
  p_worker_id TEXT,
  p_provider_mode TEXT,
  p_batch_size INTEGER DEFAULT 10,
  p_lease_seconds INTEGER DEFAULT 60,
  p_hostname TEXT DEFAULT NULL
)
RETURNS TABLE(
  id UUID,
  delivery_id UUID,
  workspace_id UUID,
  connection_id UUID,
  provider_mode TEXT,
  idempotency_key TEXT,
  attempt_count INTEGER,
  max_attempts INTEGER,
  lease_token UUID,
  fence_token BIGINT,
  available_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 10), 1), 50);
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 60), 5), 600);
  v_exp TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs::double precision);
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_provider_mode IS NULL OR p_provider_mode NOT IN ('sandbox', 'live') THEN
    RAISE EXCEPTION 'INVALID_PROVIDER_MODE: %', COALESCE(p_provider_mode, 'NULL') USING ERRCODE = '22023';
  END IF;

  PERFORM public.instadm_worker_heartbeat(p_worker_id, 'outbound', GREATEST(v_lease_secs, 90), p_hostname);

  RETURN QUERY
  WITH candidate AS (
    SELECT q.id
      FROM private_integrations.instadm_outbound_queue q
      JOIN public.instagram_connections conn ON conn.id = q.connection_id
     WHERE conn.provider_mode = p_provider_mode
       AND (
         (q.status IN ('ready', 'delayed') AND q.available_at <= v_now)
         OR (q.status = 'leased' AND q.lease_expires_at <= v_now)
       )
       AND q.attempt_count < q.max_attempts
     ORDER BY q.available_at ASC, q.created_at ASC
     LIMIT v_limit
     FOR UPDATE OF q SKIP LOCKED
  ),
  claimed AS (
    UPDATE private_integrations.instadm_outbound_queue t
       SET status = 'leased',
           lease_owner = p_worker_id,
           lease_token = pg_catalog.gen_random_uuid(),
           fence_token = t.fence_token + 1,
           lease_expires_at = v_exp,
           attempt_count = t.attempt_count + 1,
           updated_at = v_now
      FROM candidate c
     WHERE t.id = c.id
     RETURNING t.*
  )
  SELECT
    cl.id,
    cl.delivery_id,
    cl.workspace_id,
    cl.connection_id,
    conn.provider_mode,
    cl.idempotency_key,
    cl.attempt_count,
    cl.max_attempts,
    cl.lease_token,
    cl.fence_token,
    cl.available_at,
    cl.lease_expires_at
  FROM claimed cl
  JOIN public.instagram_connections conn ON conn.id = cl.connection_id;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_outbound_jobs_v2(TEXT, TEXT, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_outbound_jobs_v2(TEXT, TEXT, INTEGER, INTEGER, TEXT) TO service_role;

-- =============================================================================
-- 3. TWO-PHASE ATOMIC CREATOR MFA RECOVERY (PREVENT PARTIAL-FAILURE BURN)
-- =============================================================================
ALTER TABLE private_integrations.creator_security
  ADD COLUMN IF NOT EXISTS mfa_disabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recovery_lock_id UUID,
  ADD COLUMN IF NOT EXISTS recovery_lock_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pending_recovery_code_hash TEXT;

CREATE OR REPLACE FUNCTION public.instadm_begin_mfa_recovery(
  p_user_id UUID,
  p_code_hashes TEXT[],
  p_lease_id UUID,
  p_ttl_seconds INTEGER DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ttl INTEGER := LEAST(GREATEST(COALESCE(p_ttl_seconds, 30), 5), 120);
  v_row private_integrations.creator_security%ROWTYPE;
  v_candidate TEXT;
  v_matched TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_lease_id IS NULL OR p_code_hashes IS NULL OR pg_catalog.array_length(p_code_hashes, 1) IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_RECOVERY_INPUT');
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND OR v_row.mfa_enabled IS DISTINCT FROM TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_NOT_ENABLED');
  END IF;

  IF v_row.recovery_lock_id IS NOT NULL
     AND v_row.recovery_lock_expires_at IS NOT NULL
     AND v_row.recovery_lock_expires_at > v_now
     AND v_row.recovery_lock_id IS DISTINCT FROM p_lease_id THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_IN_PROGRESS');
  END IF;

  FOREACH v_candidate IN ARRAY p_code_hashes LOOP
    IF v_candidate IS NOT NULL AND v_candidate = ANY(v_row.recovery_code_hashes) THEN
      v_matched := v_candidate;
      EXIT;
    END IF;
  END LOOP;

  IF v_matched IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_RECOVERY_CODE');
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_lock_id = p_lease_id,
         recovery_lock_expires_at = v_now + pg_catalog.make_interval(secs => v_ttl::double precision),
         pending_recovery_code_hash = v_matched,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'matched_hash', v_matched);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_begin_mfa_recovery(UUID, TEXT[], UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_begin_mfa_recovery(UUID, TEXT[], UUID, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_abort_mfa_recovery(
  p_user_id UUID,
  p_lease_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_released BOOLEAN := FALSE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_lock_id = NULL,
         recovery_lock_expires_at = NULL,
         pending_recovery_code_hash = NULL,
         updated_at = v_now
   WHERE user_id = p_user_id
     AND recovery_lock_id = p_lease_id
  RETURNING TRUE INTO v_released;

  RETURN jsonb_build_object('ok', COALESCE(v_released, FALSE));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_abort_mfa_recovery(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_abort_mfa_recovery(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finalize_mfa_recovery(
  p_user_id UUID,
  p_lease_id UUID,
  p_code_hash TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_row.recovery_lock_id IS DISTINCT FROM p_lease_id
     OR v_row.pending_recovery_code_hash IS DISTINCT FROM p_code_hash THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_RECOVERY_LEASE_INVALID');
  END IF;

  UPDATE private_integrations.creator_security
     SET mfa_enabled = FALSE,
         recovery_code_hashes = ARRAY[]::TEXT[],
         mfa_disabled_at = v_now,
         recovery_lock_id = NULL,
         recovery_lock_expires_at = NULL,
         pending_recovery_code_hash = NULL,
         updated_at = v_now
   WHERE user_id = p_user_id;

  RETURN jsonb_build_object('ok', true, 'mfa_enabled', false);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finalize_mfa_recovery(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finalize_mfa_recovery(UUID, UUID, TEXT) TO service_role;
