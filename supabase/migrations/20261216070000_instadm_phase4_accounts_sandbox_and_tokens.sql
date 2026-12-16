-- =============================================================================
-- BIOLIO INSTADM PHASE 4 — INSTAGRAM PROVIDER, MULTI-ACCOUNT OAUTH, SANDBOX
-- STORAGE & TOKEN LIFECYCLE MIGRATION
-- File: supabase/migrations/20261216070000_instadm_phase4_accounts_sandbox_and_tokens.sql
--
-- Forward-only schema & RPC migration preserving all Phase 1-3 BioLink & InstaDM
-- invariants:
--   1. Converts instagram_connections global uniqueness to partial active
--      uniqueness so disconnected accounts preserve audit/delivery history while
--      allowing lawful reconnection or workspace re-attachment after disconnect.
--   2. Adds sanitized diagnostic, webhook subscription, capability, and
--      optimistic token-versioning columns on public.instagram_connections.
--   3. Extends private_integrations.instagram_credentials for key-rotated
--      versioned AEAD envelopes (`credentials_ciphertext`, `key_id`, `token_version`)
--      while keeping `encrypted_access_token` compatible.
--   4. Binds optional `target_connection_id` in `private_integrations.oauth_nonces`
--      for safe reconnect verification.
--   5. Adds Postgres-backed `public.instadm_sandbox_messages` (eliminating Redis
--      dependency for sandbox outbox, conversations, and comment-author state)
--      and `public.instadm_data_deletion_requests` for Meta compliance tracking.
--   6. Implements `service_role`-only, `SET search_path = ''`, advisory/row-locked
--      RPCs for atomic connect/reconnect, credential rotation, disconnect,
--      webhook status telemetry, sandbox simulation storage, and Meta deletion.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. MULTI-ACCOUNT LIFECYCLE EXTENSIONS ON public.instagram_connections
-- =============================================================================
ALTER TABLE public.instagram_connections
  DROP CONSTRAINT IF EXISTS uq_instagram_connections_channel_mode_ig_user;

DROP INDEX IF EXISTS public.uidx_instagram_connections_active_channel_mode_ig_user;
CREATE UNIQUE INDEX uidx_instagram_connections_active_channel_mode_ig_user
  ON public.instagram_connections (channel_type, provider_mode, ig_user_id)
  WHERE disconnected_at IS NULL AND status <> 'not_connected';

CREATE INDEX IF NOT EXISTS idx_ig_connections_lookup_channel_mode_ig_user
  ON public.instagram_connections (channel_type, provider_mode, ig_user_id, created_at DESC);

ALTER TABLE public.instagram_connections
  ADD COLUMN IF NOT EXISTS last_error_message TEXT,
  ADD COLUMN IF NOT EXISTS last_error_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS webhook_subscribed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS webhook_subscription_error TEXT,
  ADD COLUMN IF NOT EXISTS last_refreshed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS token_refresh_attempted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS capabilities JSONB NOT NULL DEFAULT '{"commentTriggers":true,"linkButtons":true,"postbackPayloadLength":1000,"followStatus":"lookup"}'::JSONB,
  ADD COLUMN IF NOT EXISTS diagnostics JSONB NOT NULL DEFAULT '{}'::JSONB,
  ADD COLUMN IF NOT EXISTS credential_key_id TEXT,
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version >= 1);

-- =============================================================================
-- 2. CREDENTIAL ROTATION & OAUTH RECONNECT NONCE BINDING (private_integrations)
-- =============================================================================
ALTER TABLE private_integrations.instagram_credentials
  ADD COLUMN IF NOT EXISTS credentials_ciphertext TEXT,
  ADD COLUMN IF NOT EXISTS key_id TEXT,
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version >= 1);

ALTER TABLE private_integrations.oauth_nonces
  ADD COLUMN IF NOT EXISTS target_connection_id UUID REFERENCES public.instagram_connections(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_fk_oauth_nonces_target_connection
  ON private_integrations.oauth_nonces (target_connection_id);

-- =============================================================================
-- 3. POSTGRESQL-BACKED SANDBOX MESSAGE & OUTBOX STORAGE (ZERO REDIS)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.instadm_sandbox_messages (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  kind TEXT NOT NULL CHECK (kind IN ('private_reply', 'dm', 'public_reply', 'follow_gate', 'opening_message', 'comment', 'message', 'postback')),
  recipient_external_id TEXT NOT NULL,
  recipient_username TEXT,
  comment_id TEXT,
  media_id TEXT,
  conversation_id TEXT,
  message_text TEXT NOT NULL DEFAULT '',
  buttons JSONB NOT NULL DEFAULT '[]'::JSONB,
  provider_message_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (connection_id, workspace_id)
    REFERENCES public.instagram_connections(id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_sandbox_messages_ws
  ON public.instadm_sandbox_messages (workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_instadm_sandbox_messages_conn_ws
  ON public.instadm_sandbox_messages (connection_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_instadm_sandbox_messages_conn_created
  ON public.instadm_sandbox_messages (connection_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_sandbox_messages_comment
  ON public.instadm_sandbox_messages (connection_id, comment_id)
  WHERE comment_id IS NOT NULL;

ALTER TABLE public.instadm_sandbox_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.instadm_sandbox_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.instadm_sandbox_messages TO authenticated;
GRANT ALL PRIVILEGES ON TABLE public.instadm_sandbox_messages TO service_role;

DROP POLICY IF EXISTS "members_or_admin_read_instadm_sandbox_messages" ON public.instadm_sandbox_messages;
CREATE POLICY "members_or_admin_read_instadm_sandbox_messages"
  ON public.instadm_sandbox_messages FOR SELECT TO authenticated
  USING (
    public.is_active_workspace_member(workspace_id)
    OR public.has_admin_permission('automation.read')
  );

-- =============================================================================
-- 4. META USER DATA DELETION COMPLIANCE RECEIPTS
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.instadm_data_deletion_requests (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  confirmation_code TEXT NOT NULL UNIQUE,
  channel_type TEXT NOT NULL DEFAULT 'instagram' CHECK (channel_type IN ('instagram', 'tiktok')),
  external_user_id_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'completed', 'failed')),
  connections_revoked INTEGER NOT NULL DEFAULT 0 CHECK (connections_revoked >= 0),
  summary TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_instadm_data_deletion_requests_ext_hash
  ON public.instadm_data_deletion_requests (external_user_id_hash, requested_at DESC);

ALTER TABLE public.instadm_data_deletion_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.instadm_data_deletion_requests FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.instadm_data_deletion_requests TO service_role;

DROP POLICY IF EXISTS "admin_read_instadm_data_deletion_requests" ON public.instadm_data_deletion_requests;
CREATE POLICY "admin_read_instadm_data_deletion_requests"
  ON public.instadm_data_deletion_requests FOR SELECT TO authenticated
  USING (
    public.has_admin_permission('data_requests.manage')
    OR public.has_admin_permission('automation.read')
  );

-- =============================================================================
-- 5. OAUTH NONCE ISSUE V2 & BACKWARD-COMPATIBLE CONSUME WITH RECONNECT BINDING
-- =============================================================================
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
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_nonce_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_nonce_hash)) < 32 THEN
    RAISE EXCEPTION 'Invalid OAuth nonce hash.' USING ERRCODE = '22023';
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
    redirect_to, target_connection_id, expires_at
  ) VALUES (
    pg_catalog.btrim(p_nonce_hash), p_workspace_id, p_user_id,
    p_channel_type, p_login_product, p_redirect_to, p_target_connection_id,
    v_exp
  );

  RETURN jsonb_build_object(
    'ok', true,
    'expires_at', v_exp,
    'target_connection_id', p_target_connection_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_issue_oauth_nonce_v2(TEXT, UUID, UUID, TEXT, TEXT, TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_issue_oauth_nonce_v2(TEXT, UUID, UUID, TEXT, TEXT, TEXT, UUID, INTEGER) TO service_role;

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

  UPDATE private_integrations.oauth_nonces
     SET consumed_at = v_now
   WHERE nonce_hash = v_row.nonce_hash;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', v_row.workspace_id,
    'user_id', v_row.user_id,
    'login_product', v_row.login_product,
    'redirect_to', v_row.redirect_to,
    'target_connection_id', v_row.target_connection_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_oauth_nonce(TEXT, UUID, UUID, TEXT) TO service_role;

-- =============================================================================
-- 6. ATOMIC CONNECTION, CREDENTIALS, ROTATION & DISCONNECT RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_upsert_instagram_connection(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_channel_type TEXT,
  p_provider_mode TEXT,
  p_login_product TEXT,
  p_ig_user_id TEXT,
  p_ig_username TEXT,
  p_display_name TEXT,
  p_account_type TEXT,
  p_profile_picture_url TEXT,
  p_granted_scopes TEXT[],
  p_token_expires_at TIMESTAMPTZ,
  p_webhook_subscribed BOOLEAN,
  p_webhook_subscription_error TEXT,
  p_capabilities JSONB,
  p_diagnostics JSONB,
  p_credentials_ciphertext TEXT,
  p_key_id TEXT,
  p_key_version INTEGER DEFAULT 1,
  p_target_connection_id UUID DEFAULT NULL,
  p_hourly_ceiling INTEGER DEFAULT 750
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ws_status TEXT;
  v_actor_role TEXT;
  v_active_other public.instagram_connections%ROWTYPE;
  v_target public.instagram_connections%ROWTYPE;
  v_same_ws public.instagram_connections%ROWTYPE;
  v_conn public.instagram_connections%ROWTYPE;
  v_action TEXT := 'channel.connected';
  v_ceiling INTEGER := LEAST(GREATEST(COALESCE(p_hourly_ceiling, 750), 1), 750);
  v_acct_type TEXT := CASE WHEN p_account_type IN ('BUSINESS', 'CREATOR') THEN p_account_type ELSE 'CREATOR' END;
  v_ext_id TEXT := pg_catalog.btrim(COALESCE(p_ig_user_id, ''));
  v_username TEXT := pg_catalog.btrim(COALESCE(p_ig_username, ''));
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_ext_id = '' OR v_username = '' THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'VALIDATION_FAILED', 'message', 'Instagram user ID and username are required.');
  END IF;

  IF p_credentials_ciphertext IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_credentials_ciphertext)) < 8 THEN
    RETURN jsonb_build_object('ok', false, 'status', 500, 'code', 'CREDENTIAL_ENCRYPTION_REQUIRED', 'message', 'Encrypted credentials are required.');
  END IF;

  -- Serialize concurrent OAuth callbacks for the same platform external account
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('instadm_ig_conn:' || p_channel_type || ':' || p_provider_mode || ':' || v_ext_id)
  );

  SELECT w.status INTO v_ws_status
    FROM public.workspaces w
   WHERE w.id = p_workspace_id;

  IF NOT FOUND OR v_ws_status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'WORKSPACE_SUSPENDED', 'message', 'Workspace is not active.');
  END IF;

  IF p_actor_user_id IS NOT NULL THEN
    SELECT wm.role INTO v_actor_role
      FROM public.workspace_members wm
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = p_actor_user_id
       AND wm.status = 'active';
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Only workspace owners or admins can manage channels.');
    END IF;
  END IF;

  -- Reject if external account is currently connected/active in a different workspace
  SELECT * INTO v_active_other
    FROM public.instagram_connections ic
   WHERE ic.channel_type = p_channel_type
     AND ic.provider_mode = p_provider_mode
     AND ic.ig_user_id = v_ext_id
     AND ic.disconnected_at IS NULL
     AND ic.status <> 'not_connected'
     AND ic.workspace_id <> p_workspace_id
   LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'CHANNEL_IN_OTHER_WORKSPACE',
      'message', 'This Instagram account is already connected to another workspace.'
    );
  END IF;

  -- If reconnecting a specific connection row, lock and verify it matches
  IF p_target_connection_id IS NOT NULL THEN
    SELECT * INTO v_target
      FROM public.instagram_connections ic
     WHERE ic.id = p_target_connection_id
       AND ic.workspace_id = p_workspace_id
       AND ic.channel_type = p_channel_type
       AND ic.provider_mode = p_provider_mode
     FOR UPDATE;

    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Target channel connection not found.');
    END IF;

    IF v_target.ig_user_id IS DISTINCT FROM v_ext_id THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 409,
        'code', 'RECONNECT_ACCOUNT_MISMATCH',
        'message', 'Authorize with the same Instagram account you are reconnecting.'
      );
    END IF;

    v_action := 'channel.reconnected';
    UPDATE public.instagram_connections
       SET login_product = p_login_product,
           ig_username = v_username,
           display_name = COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), v_username),
           account_type = v_acct_type,
           profile_picture_url = NULLIF(pg_catalog.btrim(p_profile_picture_url), ''),
           granted_scopes = COALESCE(p_granted_scopes, ARRAY[]::TEXT[]),
           token_expires_at = p_token_expires_at,
           webhook_subscribed = COALESCE(p_webhook_subscribed, FALSE),
           webhook_subscribed_at = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN v_now ELSE webhook_subscribed_at END,
           webhook_subscription_error = pg_catalog.left(p_webhook_subscription_error, 400),
           is_paused = FALSE,
           status = 'connected',
           last_error_code = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE 'WEBHOOK_SUBSCRIPTION_PENDING' END,
           last_error_category = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE 'webhook_subscription' END,
           last_error_message = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE pg_catalog.left(p_webhook_subscription_error, 400) END,
           last_error_at = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE v_now END,
           last_refreshed_at = v_now,
           capabilities = COALESCE(p_capabilities, capabilities),
           diagnostics = COALESCE(p_diagnostics, '{}'::JSONB),
           credential_key_id = p_key_id,
           token_version = token_version + 1,
           connected_by_user_id = COALESCE(p_actor_user_id, connected_by_user_id),
           connected_at = COALESCE(connected_at, v_now),
           disconnected_at = NULL,
           updated_at = v_now
     WHERE id = v_target.id
     RETURNING * INTO v_conn;
  ELSE
    -- Reuse prior connection row in the SAME workspace if one exists (keeps rule/delivery FKs intact)
    SELECT * INTO v_same_ws
      FROM public.instagram_connections ic
     WHERE ic.workspace_id = p_workspace_id
       AND ic.channel_type = p_channel_type
       AND ic.provider_mode = p_provider_mode
       AND ic.ig_user_id = v_ext_id
     ORDER BY ic.created_at DESC
     LIMIT 1
     FOR UPDATE;

    IF FOUND THEN
      v_action := CASE WHEN v_same_ws.disconnected_at IS NOT NULL OR v_same_ws.status <> 'connected' THEN 'channel.reconnected' ELSE 'channel.connected' END;
      UPDATE public.instagram_connections
         SET login_product = p_login_product,
             ig_username = v_username,
             display_name = COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), v_username),
             account_type = v_acct_type,
             profile_picture_url = NULLIF(pg_catalog.btrim(p_profile_picture_url), ''),
             granted_scopes = COALESCE(p_granted_scopes, ARRAY[]::TEXT[]),
             token_expires_at = p_token_expires_at,
             webhook_subscribed = COALESCE(p_webhook_subscribed, FALSE),
             webhook_subscribed_at = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN v_now ELSE webhook_subscribed_at END,
             webhook_subscription_error = pg_catalog.left(p_webhook_subscription_error, 400),
             is_paused = FALSE,
             status = 'connected',
             last_error_code = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE 'WEBHOOK_SUBSCRIPTION_PENDING' END,
             last_error_category = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE 'webhook_subscription' END,
             last_error_message = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE pg_catalog.left(p_webhook_subscription_error, 400) END,
             last_error_at = CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE v_now END,
             last_refreshed_at = v_now,
             capabilities = COALESCE(p_capabilities, capabilities),
             diagnostics = COALESCE(p_diagnostics, '{}'::JSONB),
             credential_key_id = p_key_id,
             token_version = token_version + 1,
             connected_by_user_id = COALESCE(p_actor_user_id, connected_by_user_id),
             connected_at = v_now,
             disconnected_at = NULL,
             updated_at = v_now
       WHERE id = v_same_ws.id
       RETURNING * INTO v_conn;
    ELSE
      INSERT INTO public.instagram_connections (
        workspace_id, channel_type, provider_mode, login_product, ig_user_id,
        ig_username, display_name, account_type, profile_picture_url,
        granted_scopes, token_expires_at, webhook_subscribed,
        webhook_subscribed_at, webhook_subscription_error, is_paused, status,
        last_error_code, last_error_category, last_error_message, last_error_at,
        last_refreshed_at, hourly_ceiling, capabilities, diagnostics,
        credential_key_id, token_version, connected_by_user_id, connected_at
      ) VALUES (
        p_workspace_id, p_channel_type, p_provider_mode, p_login_product, v_ext_id,
        v_username, COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), v_username),
        v_acct_type, NULLIF(pg_catalog.btrim(p_profile_picture_url), ''),
        COALESCE(p_granted_scopes, ARRAY[]::TEXT[]), p_token_expires_at,
        COALESCE(p_webhook_subscribed, FALSE),
        CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN v_now ELSE NULL END,
        pg_catalog.left(p_webhook_subscription_error, 400), FALSE, 'connected',
        CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE 'WEBHOOK_SUBSCRIPTION_PENDING' END,
        CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE 'webhook_subscription' END,
        CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE pg_catalog.left(p_webhook_subscription_error, 400) END,
        CASE WHEN COALESCE(p_webhook_subscribed, FALSE) THEN NULL ELSE v_now END,
        v_now, v_ceiling, COALESCE(p_capabilities, '{"commentTriggers":true,"linkButtons":true,"postbackPayloadLength":1000,"followStatus":"lookup"}'::JSONB),
        COALESCE(p_diagnostics, '{}'::JSONB), p_key_id, 1, p_actor_user_id, v_now
      )
      RETURNING * INTO v_conn;
    END IF;
  END IF;

  INSERT INTO private_integrations.instagram_credentials (
    connection_id, encrypted_access_token, credentials_ciphertext,
    key_id, key_version, token_version, updated_at
  ) VALUES (
    v_conn.id,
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

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_user_id,
    v_action,
    'instagram_connection',
    v_conn.id::text,
    jsonb_build_object(
      'channel_type', v_conn.channel_type,
      'provider_mode', v_conn.provider_mode,
      'login_product', v_conn.login_product,
      'ig_user_id', v_conn.ig_user_id,
      'ig_username', v_conn.ig_username,
      'webhook_subscribed', v_conn.webhook_subscribed
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'action', v_action,
    'connection', pg_catalog.to_jsonb(v_conn)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_upsert_instagram_connection(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TIMESTAMPTZ,
  BOOLEAN, TEXT, JSONB, JSONB, TEXT, TEXT, INTEGER, UUID, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_upsert_instagram_connection(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT[], TIMESTAMPTZ,
  BOOLEAN, TEXT, JSONB, JSONB, TEXT, TEXT, INTEGER, UUID, INTEGER
) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_get_instagram_credentials(
  p_connection_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conn public.instagram_connections%ROWTYPE;
  v_cred private_integrations.instagram_credentials%ROWTYPE;
  v_has_cred BOOLEAN := FALSE;
  v_legacy_b64 TEXT := NULL;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn FROM public.instagram_connections WHERE id = p_connection_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT * INTO v_cred FROM private_integrations.instagram_credentials WHERE connection_id = p_connection_id;
  v_has_cred := FOUND;

  IF v_has_cred AND v_cred.credentials_ciphertext IS NULL AND v_cred.encrypted_access_token IS NOT NULL THEN
    v_legacy_b64 := pg_catalog.encode(v_cred.encrypted_access_token, 'base64');
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'connection', pg_catalog.to_jsonb(v_conn),
    'has_credentials', v_has_cred AND (v_cred.credentials_ciphertext IS NOT NULL OR v_cred.encrypted_access_token IS NOT NULL),
    'credentials_ciphertext', CASE WHEN v_has_cred THEN v_cred.credentials_ciphertext ELSE NULL END,
    'legacy_encrypted_base64', v_legacy_b64,
    'key_id', CASE WHEN v_has_cred THEN v_cred.key_id ELSE NULL END,
    'key_version', CASE WHEN v_has_cred THEN v_cred.key_version ELSE NULL END,
    'token_version', v_conn.token_version
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_instagram_credentials(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_instagram_credentials(UUID) TO service_role;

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
         credential_key_id = p_key_id,
         token_version = token_version + 1,
         status = CASE WHEN status IN ('expired', 'revoked', 'error', 'degraded') THEN 'connected'::public.ig_connection_status ELSE status END,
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

CREATE OR REPLACE FUNCTION public.instadm_disconnect_instagram_connection(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_actor_user_id UUID DEFAULT NULL,
  p_reason TEXT DEFAULT 'user_disconnected'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
  v_actor_role TEXT;
  v_paused_rules INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_actor_user_id IS NOT NULL THEN
    SELECT wm.role INTO v_actor_role
      FROM public.workspace_members wm
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = p_actor_user_id
       AND wm.status = 'active';
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('owner', 'admin') THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Only workspace owners or admins can disconnect Instagram accounts.');
    END IF;
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
     AND workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Instagram connection not found in this workspace.');
  END IF;

  IF v_conn.disconnected_at IS NOT NULL AND v_conn.status = 'not_connected' THEN
    DELETE FROM private_integrations.instagram_credentials WHERE connection_id = v_conn.id;
    RETURN jsonb_build_object('ok', true, 'already_disconnected', true, 'connection_id', v_conn.id);
  END IF;

  DELETE FROM private_integrations.instagram_credentials WHERE connection_id = v_conn.id;

  UPDATE public.instagram_connections
     SET status = 'not_connected',
         disconnected_at = v_now,
         webhook_subscribed = FALSE,
         webhook_subscription_error = NULL,
         is_paused = FALSE,
         last_error_code = NULL,
         last_error_category = NULL,
         last_error_message = NULL,
         token_version = token_version + 1,
         updated_at = v_now
   WHERE id = v_conn.id;

  WITH paused AS (
    UPDATE public.automation_rules
       SET status = 'PAUSED',
           is_enabled = FALSE,
           updated_at = v_now
     WHERE instagram_connection_id = v_conn.id
       AND workspace_id = p_workspace_id
       AND (status = 'ACTIVE' OR is_enabled = TRUE)
    RETURNING id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_paused_rules FROM paused;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata
  ) VALUES (
    p_workspace_id,
    p_actor_user_id,
    'channel.disconnected',
    'instagram_connection',
    v_conn.id::text,
    jsonb_build_object(
      'reason', pg_catalog.left(COALESCE(p_reason, 'user_disconnected'), 100),
      'ig_user_id', v_conn.ig_user_id,
      'ig_username', v_conn.ig_username,
      'provider_mode', v_conn.provider_mode,
      'paused_rules_count', v_paused_rules
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'connection_id', v_conn.id,
    'paused_rules_count', v_paused_rules
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_disconnect_instagram_connection(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_disconnect_instagram_connection(UUID, UUID, UUID, TEXT) TO service_role;

-- =============================================================================
-- 7. WEBHOOK TELEMETRY, META DELETION & SANDBOX MESSAGE RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_record_webhook_status(
  p_channel_type TEXT DEFAULT 'instagram',
  p_mark_verified BOOLEAN DEFAULT FALSE,
  p_mark_event BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row public.instadm_webhook_status%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.instadm_webhook_status (channel_type, verified_at, last_event_at, updated_at)
  VALUES (
    p_channel_type,
    CASE WHEN p_mark_verified THEN v_now ELSE NULL END,
    CASE WHEN p_mark_event THEN v_now ELSE NULL END,
    v_now
  )
  ON CONFLICT (channel_type) DO UPDATE SET
    verified_at = CASE WHEN p_mark_verified THEN v_now ELSE public.instadm_webhook_status.verified_at END,
    last_event_at = CASE WHEN p_mark_event THEN v_now ELSE public.instadm_webhook_status.last_event_at END,
    updated_at = v_now
  RETURNING * INTO v_row;

  RETURN pg_catalog.to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_record_webhook_status(TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_record_webhook_status(TEXT, BOOLEAN, BOOLEAN) TO service_role;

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
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  FOR v_conn IN
    SELECT id, workspace_id, ig_user_id, ig_username, provider_mode
      FROM public.instagram_connections
     WHERE channel_type = 'instagram'
       AND provider_mode = 'live'
       AND ig_user_id = pg_catalog.btrim(p_external_user_id)
     FOR UPDATE
  LOOP
    DELETE FROM private_integrations.instagram_credentials WHERE connection_id = v_conn.id;

    UPDATE public.instagram_connections
       SET status = 'revoked',
           disconnected_at = COALESCE(disconnected_at, v_now),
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

CREATE OR REPLACE FUNCTION public.instadm_sandbox_record_message(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_direction TEXT,
  p_kind TEXT,
  p_recipient_external_id TEXT,
  p_recipient_username TEXT DEFAULT NULL,
  p_comment_id TEXT DEFAULT NULL,
  p_media_id TEXT DEFAULT NULL,
  p_conversation_id TEXT DEFAULT NULL,
  p_message_text TEXT DEFAULT '',
  p_buttons JSONB DEFAULT '[]'::JSONB,
  p_provider_message_id TEXT DEFAULT NULL,
  p_metadata JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_conn public.instagram_connections%ROWTYPE;
  v_msg public.instadm_sandbox_messages%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
     AND workspace_id = p_workspace_id;

  IF NOT FOUND OR v_conn.provider_mode <> 'sandbox' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SANDBOX_CONNECTION_NOT_FOUND');
  END IF;

  INSERT INTO public.instadm_sandbox_messages (
    workspace_id, connection_id, direction, kind,
    recipient_external_id, recipient_username, comment_id, media_id,
    conversation_id, message_text, buttons, provider_message_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_connection_id, p_direction, p_kind,
    pg_catalog.btrim(p_recipient_external_id),
    NULLIF(pg_catalog.btrim(p_recipient_username), ''),
    NULLIF(pg_catalog.btrim(p_comment_id), ''),
    NULLIF(pg_catalog.btrim(p_media_id), ''),
    NULLIF(pg_catalog.btrim(p_conversation_id), ''),
    COALESCE(p_message_text, ''),
    COALESCE(p_buttons, '[]'::JSONB),
    COALESCE(NULLIF(pg_catalog.btrim(p_provider_message_id), ''), 'sbx_' || pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', '')),
    COALESCE(p_metadata, '{}'::JSONB),
    v_now
  )
  RETURNING * INTO v_msg;

  -- Prune oldest messages beyond 200 per sandbox connection to stay bounded
  DELETE FROM public.instadm_sandbox_messages
   WHERE connection_id = p_connection_id
     AND id IN (
       SELECT id
         FROM public.instadm_sandbox_messages
        WHERE connection_id = p_connection_id
        ORDER BY created_at DESC
        OFFSET 200
     );

  RETURN jsonb_build_object('ok', true, 'message', pg_catalog.to_jsonb(v_msg));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_sandbox_record_message(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_sandbox_record_message(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, JSONB) TO service_role;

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
        'is_paused', v_conn.is_paused,
        'webhook_subscribed', v_conn.webhook_subscribed,
        'last_error_code', v_conn.last_error_code
      )
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'connection', pg_catalog.to_jsonb(v_conn));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_update_connection_diagnostics(
  UUID, UUID, UUID, public.ig_connection_status, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT, BOOLEAN, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_update_connection_diagnostics(
  UUID, UUID, UUID, public.ig_connection_status, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT, BOOLEAN, JSONB, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

COMMIT;
