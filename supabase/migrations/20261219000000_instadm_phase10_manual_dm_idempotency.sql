-- =============================================================================
-- BIOLIO INSTADM PHASE 10.2 — DURABLE MANUAL DM SEND INTENTS & IDEMPOTENCY
-- File: supabase/migrations/20261219000000_instadm_phase10_manual_dm_idempotency.sql
--
-- Forward-only migration eliminating non-durable manual DM sending:
--   1. Stores private durable send intents with UNIQUE (workspace, connection, key).
--   2. Atomic claim RPC enforces connection ownership, mode match, active lease,
--      digest immutability, safe retry strictly from failed_unsent, and fails
--      expired in-flight leases closed to outcome_unknown (never blind resend).
--   3. Atomic finalize RPC forbids 'sent' without non-empty provider_message_id,
--      protects terminal 'sent' state, and writes instadm_audit_logs atomically.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS private_integrations.instadm_manual_message_sends (
  id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
  workspace_id UUID NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  connection_id UUID NOT NULL REFERENCES public.instagram_connections(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  provider_mode TEXT NOT NULL CHECK (provider_mode IN ('sandbox', 'live')),
  conversation_id TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(conversation_id)) BETWEEN 1 AND 128),
  recipient_external_id TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(recipient_external_id)) BETWEEN 1 AND 128),
  idempotency_key TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(idempotency_key)) BETWEEN 8 AND 128),
  request_digest TEXT NOT NULL CHECK (pg_catalog.length(request_digest) = 64),
  message_text TEXT NOT NULL CHECK (pg_catalog.length(pg_catalog.btrim(message_text)) BETWEEN 1 AND 640),
  status TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'failed_unsent', 'outcome_unknown')),
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  provider_message_id TEXT,
  http_status INTEGER,
  error_code TEXT,
  error_summary TEXT,
  definitively_unsent BOOLEAN,
  lease_expires_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  CONSTRAINT uq_instadm_manual_message_sends_key UNIQUE (workspace_id, connection_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_instadm_manual_sends_ws_conn_created
  ON private_integrations.instadm_manual_message_sends (workspace_id, connection_id, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_manual_sends_conn_conv_created
  ON private_integrations.instadm_manual_message_sends (connection_id, conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_instadm_manual_sends_sending_lease
  ON private_integrations.instadm_manual_message_sends (lease_expires_at)
  WHERE status = 'sending';

CREATE INDEX IF NOT EXISTS idx_fk_instadm_manual_sends_actor
  ON private_integrations.instadm_manual_message_sends (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

ALTER TABLE private_integrations.instadm_manual_message_sends ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_integrations.instadm_manual_message_sends FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "deny_all_client_access" ON private_integrations.instadm_manual_message_sends;
CREATE POLICY "deny_all_client_access"
  ON private_integrations.instadm_manual_message_sends
  FOR ALL TO public
  USING (false)
  WITH CHECK (false);

REVOKE ALL ON TABLE private_integrations.instadm_manual_message_sends FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE private_integrations.instadm_manual_message_sends TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_claim_manual_message_send(
  p_workspace_id UUID,
  p_connection_id UUID,
  p_actor_user_id UUID,
  p_provider_mode TEXT,
  p_conversation_id TEXT,
  p_recipient_external_id TEXT,
  p_idempotency_key TEXT,
  p_request_digest TEXT,
  p_message_text TEXT,
  p_lease_seconds INTEGER DEFAULT 45
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_lease_secs INTEGER := LEAST(GREATEST(COALESCE(p_lease_seconds, 45), 5), 300);
  v_lease_until TIMESTAMPTZ := v_now + pg_catalog.make_interval(secs => v_lease_secs);
  v_conv TEXT := pg_catalog.btrim(COALESCE(p_conversation_id, ''));
  v_recip TEXT := pg_catalog.btrim(COALESCE(p_recipient_external_id, ''));
  v_key TEXT := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_digest TEXT := pg_catalog.btrim(COALESCE(p_request_digest, ''));
  v_text TEXT := pg_catalog.btrim(COALESCE(p_message_text, ''));
  v_conn public.instagram_connections%ROWTYPE;
  v_row private_integrations.instadm_manual_message_sends%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL OR p_connection_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Workspace and connection IDs are required.');
  END IF;

  IF p_provider_mode NOT IN ('sandbox', 'live') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid provider mode.');
  END IF;

  IF pg_catalog.length(v_conv) NOT BETWEEN 1 AND 128
     OR pg_catalog.length(v_recip) NOT BETWEEN 1 AND 128
     OR pg_catalog.length(v_key) NOT BETWEEN 8 AND 128
     OR pg_catalog.length(v_digest) <> 64
     OR pg_catalog.length(v_text) NOT BETWEEN 1 AND 640 THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid manual message send intent payload.');
  END IF;

  SELECT *
    INTO v_conn
    FROM public.instagram_connections ic
   WHERE ic.id = p_connection_id
     AND ic.workspace_id = p_workspace_id
     AND ic.disconnected_at IS NULL
     AND ic.status <> 'not_connected'
   FOR KEY SHARE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Instagram account not found.');
  END IF;

  IF v_conn.provider_mode <> p_provider_mode THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'MODE_MISMATCH', 'message', 'Instagram account provider mode does not match current operating mode.');
  END IF;

  IF v_conn.status <> 'connected' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CHANNEL_NEEDS_REAUTH', 'message', 'Reconnect this Instagram account before sending messages.');
  END IF;

  IF v_conn.is_paused THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'CHANNEL_PAUSED', 'message', 'Resume this Instagram account before sending messages.');
  END IF;

  INSERT INTO private_integrations.instadm_manual_message_sends (
    workspace_id,
    connection_id,
    actor_user_id,
    provider_mode,
    conversation_id,
    recipient_external_id,
    idempotency_key,
    request_digest,
    message_text,
    status,
    attempt_count,
    lease_expires_at,
    created_at,
    updated_at
  )
  VALUES (
    p_workspace_id,
    p_connection_id,
    p_actor_user_id,
    p_provider_mode,
    v_conv,
    v_recip,
    v_key,
    v_digest,
    v_text,
    'sending',
    1,
    v_lease_until,
    v_now,
    v_now
  )
  ON CONFLICT (workspace_id, connection_id, idempotency_key) DO NOTHING
  RETURNING * INTO v_row;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'action', 'dispatch',
      'send', jsonb_build_object(
        'id', v_row.id,
        'status', v_row.status,
        'attemptCount', v_row.attempt_count,
        'providerMessageId', v_row.provider_message_id,
        'sentAt', v_row.sent_at,
        'errorCode', v_row.error_code,
        'errorSummary', v_row.error_summary,
        'createdAt', v_row.created_at
      )
    );
  END IF;

  SELECT *
    INTO v_row
    FROM private_integrations.instadm_manual_message_sends s
   WHERE s.workspace_id = p_workspace_id
     AND s.connection_id = p_connection_id
     AND s.idempotency_key = v_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 500, 'code', 'CLAIM_CONFLICT', 'message', 'Could not resolve manual message send intent.');
  END IF;

  IF v_row.request_digest <> v_digest THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'IDEMPOTENCY_KEY_REUSED',
      'message', 'This idempotency key was already used with a different message payload.'
    );
  END IF;

  IF v_row.status = 'sent' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'action', 'replay_sent',
      'send', jsonb_build_object(
        'id', v_row.id,
        'status', v_row.status,
        'attemptCount', v_row.attempt_count,
        'providerMessageId', v_row.provider_message_id,
        'sentAt', v_row.sent_at,
        'errorCode', v_row.error_code,
        'errorSummary', v_row.error_summary,
        'createdAt', v_row.created_at
      )
    );
  END IF;

  IF v_row.status = 'outcome_unknown' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'action', 'replay_unknown',
      'send', jsonb_build_object(
        'id', v_row.id,
        'status', v_row.status,
        'attemptCount', v_row.attempt_count,
        'providerMessageId', v_row.provider_message_id,
        'sentAt', v_row.sent_at,
        'errorCode', v_row.error_code,
        'errorSummary', v_row.error_summary,
        'createdAt', v_row.created_at
      )
    );
  END IF;

  IF v_row.status = 'sending' THEN
    IF v_row.lease_expires_at IS NOT NULL AND v_row.lease_expires_at > v_now THEN
      RETURN jsonb_build_object(
        'ok', true,
        'action', 'in_flight',
        'send', jsonb_build_object(
          'id', v_row.id,
          'status', v_row.status,
          'attemptCount', v_row.attempt_count,
          'providerMessageId', v_row.provider_message_id,
          'sentAt', v_row.sent_at,
          'errorCode', v_row.error_code,
          'errorSummary', v_row.error_summary,
          'createdAt', v_row.created_at
        )
      );
    END IF;

    -- Previous dispatch attempt expired before finalizing: never blindly re-send.
    UPDATE private_integrations.instadm_manual_message_sends
       SET status = 'outcome_unknown',
           error_code = 'LEASE_EXPIRED_UNKNOWN',
           error_summary = 'Previous send attempt expired before provider outcome was recorded. Check Instagram before resending.',
           definitively_unsent = false,
           lease_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_row.id
     RETURNING * INTO v_row;

    INSERT INTO public.instadm_audit_logs (
      workspace_id,
      actor_user_id,
      action,
      target_type,
      target_id,
      metadata,
      created_at
    )
    VALUES (
      v_row.workspace_id,
      COALESCE(p_actor_user_id, v_row.actor_user_id),
      'inbox.message_outcome_unknown',
      'instagram_connection',
      v_row.connection_id::TEXT,
      jsonb_build_object(
        'provider_mode', v_row.provider_mode,
        'conversation_id', v_row.conversation_id,
        'recipient_id', v_row.recipient_external_id,
        'send_intent_id', v_row.id,
        'error_code', v_row.error_code
      ),
      v_now
    );

    RETURN jsonb_build_object(
      'ok', true,
      'action', 'replay_unknown',
      'send', jsonb_build_object(
        'id', v_row.id,
        'status', v_row.status,
        'attemptCount', v_row.attempt_count,
        'providerMessageId', v_row.provider_message_id,
        'sentAt', v_row.sent_at,
        'errorCode', v_row.error_code,
        'errorSummary', v_row.error_summary,
        'createdAt', v_row.created_at
      )
    );
  END IF;

  -- Strictly retry only from definitively unsent failures.
  UPDATE private_integrations.instadm_manual_message_sends
     SET status = 'sending',
         attempt_count = attempt_count + 1,
         actor_user_id = COALESCE(p_actor_user_id, actor_user_id),
         http_status = NULL,
         error_code = NULL,
         error_summary = NULL,
         definitively_unsent = NULL,
         lease_expires_at = v_lease_until,
         updated_at = v_now
   WHERE id = v_row.id
   RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'ok', true,
    'action', 'dispatch',
    'send', jsonb_build_object(
      'id', v_row.id,
      'status', v_row.status,
      'attemptCount', v_row.attempt_count,
      'providerMessageId', v_row.provider_message_id,
      'sentAt', v_row.sent_at,
      'errorCode', v_row.error_code,
      'errorSummary', v_row.error_summary,
      'createdAt', v_row.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_claim_manual_message_send(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_claim_manual_message_send(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_finalize_manual_message_send(
  p_send_id UUID,
  p_workspace_id UUID,
  p_connection_id UUID,
  p_status TEXT,
  p_provider_message_id TEXT DEFAULT NULL,
  p_http_status INTEGER DEFAULT NULL,
  p_error_code TEXT DEFAULT NULL,
  p_error_summary TEXT DEFAULT NULL,
  p_definitively_unsent BOOLEAN DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_row private_integrations.instadm_manual_message_sends%ROWTYPE;
  v_clean_msg_id TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_provider_message_id, '')), '');
  v_clean_err_code TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_error_code, '')), '');
  v_clean_err_summary TEXT := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_error_summary, '')), 500), '');
  v_target_status TEXT := p_status;
  v_def_unsent BOOLEAN := p_definitively_unsent;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('sent', 'failed_unsent', 'outcome_unknown') THEN
    RETURN jsonb_build_object('ok', false, 'status', 400, 'code', 'VALIDATION_FAILED', 'message', 'Invalid finalize status.');
  END IF;

  SELECT *
    INTO v_row
    FROM private_integrations.instadm_manual_message_sends s
   WHERE s.id = p_send_id
     AND s.workspace_id = p_workspace_id
     AND s.connection_id = p_connection_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'NOT_FOUND', 'message', 'Send intent not found.');
  END IF;

  -- Never regress an already accepted or unknown send into failed_unsent.
  IF v_row.status IN ('sent', 'outcome_unknown') THEN
    RETURN jsonb_build_object(
      'ok', true,
      'alreadyFinalized', true,
      'send', jsonb_build_object(
        'id', v_row.id,
        'status', v_row.status,
        'attemptCount', v_row.attempt_count,
        'providerMessageId', v_row.provider_message_id,
        'sentAt', v_row.sent_at,
        'errorCode', v_row.error_code,
        'errorSummary', v_row.error_summary,
        'createdAt', v_row.created_at
      )
    );
  END IF;

  IF v_row.status <> 'sending' THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'INVALID_STATE', 'message', 'Send intent is not in sending state.');
  END IF;

  -- Defense in depth: never record 'sent' without an authoritative provider_message_id.
  IF v_target_status = 'sent' AND v_clean_msg_id IS NULL THEN
    v_target_status := 'outcome_unknown';
    v_clean_err_code := 'MISSING_PROVIDER_MESSAGE_ID';
    v_clean_err_summary := 'Provider did not return an authoritative message_id; check Instagram before resending.';
    v_def_unsent := false;
  END IF;

  IF v_target_status = 'failed_unsent' THEN
    v_def_unsent := true;
  ELSIF v_target_status = 'outcome_unknown' THEN
    v_def_unsent := false;
  ELSE
    v_def_unsent := false;
  END IF;

  UPDATE private_integrations.instadm_manual_message_sends
     SET status = v_target_status,
         provider_message_id = CASE WHEN v_target_status = 'sent' THEN v_clean_msg_id ELSE provider_message_id END,
         http_status = p_http_status,
         error_code = CASE WHEN v_target_status = 'sent' THEN NULL ELSE v_clean_err_code END,
         error_summary = CASE WHEN v_target_status = 'sent' THEN NULL ELSE v_clean_err_summary END,
         definitively_unsent = v_def_unsent,
         lease_expires_at = NULL,
         sent_at = CASE WHEN v_target_status = 'sent' THEN v_now ELSE sent_at END,
         updated_at = v_now
   WHERE id = v_row.id
   RETURNING * INTO v_row;

  IF v_target_status = 'sent' THEN
    INSERT INTO public.instadm_audit_logs (
      workspace_id,
      actor_user_id,
      action,
      target_type,
      target_id,
      metadata,
      created_at
    )
    VALUES (
      v_row.workspace_id,
      v_row.actor_user_id,
      'inbox.message_sent',
      'instagram_connection',
      v_row.connection_id::TEXT,
      jsonb_build_object(
        'provider_mode', v_row.provider_mode,
        'conversation_id', v_row.conversation_id,
        'recipient_id', v_row.recipient_external_id,
        'provider_message_id', v_row.provider_message_id,
        'send_intent_id', v_row.id
      ),
      v_now
    );
  ELSIF v_target_status = 'outcome_unknown' THEN
    INSERT INTO public.instadm_audit_logs (
      workspace_id,
      actor_user_id,
      action,
      target_type,
      target_id,
      metadata,
      created_at
    )
    VALUES (
      v_row.workspace_id,
      v_row.actor_user_id,
      'inbox.message_outcome_unknown',
      'instagram_connection',
      v_row.connection_id::TEXT,
      jsonb_build_object(
        'provider_mode', v_row.provider_mode,
        'conversation_id', v_row.conversation_id,
        'recipient_id', v_row.recipient_external_id,
        'send_intent_id', v_row.id,
        'error_code', v_row.error_code
      ),
      v_now
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'alreadyFinalized', false,
    'send', jsonb_build_object(
      'id', v_row.id,
      'status', v_row.status,
      'attemptCount', v_row.attempt_count,
      'providerMessageId', v_row.provider_message_id,
      'sentAt', v_row.sent_at,
      'errorCode', v_row.error_code,
      'errorSummary', v_row.error_summary,
      'createdAt', v_row.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_finalize_manual_message_send(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_finalize_manual_message_send(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, BOOLEAN) TO service_role;

COMMIT;
