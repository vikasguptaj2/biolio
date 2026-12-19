-- =============================================================================
-- BIOLIO INSTADM PHASE 9 (STAGE 9.6) — ACCOUNT, META DEAUTH/DELETION
-- & WORKSPACE CLOSURE LIFECYCLE HARDENING
-- File: supabase/migrations/20261218070000_instadm_phase9_lifecycle_hardening.sql
--
-- Forward-only migration:
-- 1. Shared internal helper cancels safely-unsent deliveries/actions/queue jobs
--    when a channel disconnects/revokes or workspace closes, without corrupting
--    `OUTCOME_UNKNOWN`, `DISPATCHING`, or `PROVIDER_ACCEPTED` records.
-- 2. Hardens `instadm_disconnect_instagram_connection`,
--    `instadm_process_meta_deauthorize`, and `instadm_process_meta_data_deletion`
--    (including idempotent replay-safe duplicate confirmation codes).
-- 3. Adds `instadm_cleanup_closed_workspace` for complete DB-side InstaDM cleanup
--    during creator account/workspace closure.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. INTERNAL SAFE UNSENT-WORK CANCELLATION HELPER (service_role ONLY)
-- =============================================================================
CREATE OR REPLACE FUNCTION private_integrations.instadm_cancel_unsent_connection_work(
  p_connection_id UUID,
  p_reason TEXT DEFAULT 'CONNECTION_REVOKED',
  p_now TIMESTAMPTZ DEFAULT pg_catalog.clock_timestamp()
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := COALESCE(p_now, pg_catalog.clock_timestamp());
  v_reason TEXT := pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'CONNECTION_REVOKED'), 400);
  v_canceled_delivs UUID[] := ARRAY[]::UUID[];
  v_canceled_deliv_count INTEGER := 0;
  v_canceled_action_count INTEGER := 0;
  v_canceled_out_count INTEGER := 0;
  v_canceled_in_count INTEGER := 0;
  v_row_count INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_connection_id IS NULL THEN
    RETURN jsonb_build_object(
      'canceled_deliveries', 0,
      'canceled_actions', 0,
      'canceled_outbound_jobs', 0,
      'canceled_inbound_jobs', 0
    );
  END IF;

  -- Cancel fully unsent PLANNED/QUEUED/AWAITING_RESPONSE deliveries that have zero
  -- active, accepted, or uncertain (OUTCOME_UNKNOWN) send attempts/actions.
  WITH eligible_deliveries AS (
    SELECT d.id
      FROM public.instadm_deliveries d
     WHERE d.connection_id = p_connection_id
       AND d.status IN ('PLANNED', 'QUEUED', 'AWAITING_RESPONSE')
       AND NOT EXISTS (
         SELECT 1
           FROM public.instadm_delivery_actions da
          WHERE da.delivery_id = d.id
            AND da.action_state IN ('DISPATCHING', 'PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN')
       )
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_send_attempts sa
          WHERE sa.delivery_id = d.id
            AND sa.status IN ('reserved', 'dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
       )
     FOR UPDATE OF d SKIP LOCKED
  ),
  upd_delivs AS (
    UPDATE public.instadm_deliveries d
       SET status = 'CANCELED',
           stage = 'COMPLETED',
           pending_continuation = NULL,
           last_error_code = 'CONNECTION_REVOKED',
           last_error_message = v_reason,
           updated_at = v_now
      FROM eligible_deliveries e
     WHERE d.id = e.id
     RETURNING d.id
  )
  SELECT pg_catalog.count(*)::INTEGER, COALESCE(pg_catalog.array_agg(id), ARRAY[]::UUID[])
    INTO v_canceled_deliv_count, v_canceled_delivs
    FROM upd_delivs;

  IF v_canceled_deliv_count > 0 THEN
    UPDATE public.instadm_delivery_actions da
       SET action_state = 'CANCELED',
           canceled_at = COALESCE(da.canceled_at, v_now),
           completed_at = COALESCE(da.completed_at, v_now)
     WHERE da.delivery_id = ANY(v_canceled_delivs)
       AND da.action_state IN ('BLOCKED', 'READY', 'DEFERRED', 'RETRY_SCHEDULED');
    GET DIAGNOSTICS v_row_count = ROW_COUNT;
    v_canceled_action_count := v_canceled_action_count + v_row_count;

    DELETE FROM public.instadm_once_per_contact opc
     WHERE opc.delivery_id = ANY(v_canceled_delivs);
  END IF;

  -- For partially sent awaiting deliveries (prior action accepted, zero unknown/dispatching),
  -- close remaining blocked follow-up steps cleanly while keeping delivered status truthful.
  WITH partial_deliveries AS (
    SELECT d.id
      FROM public.instadm_deliveries d
     WHERE d.connection_id = p_connection_id
       AND d.status = 'AWAITING_RESPONSE'
       AND EXISTS (
         SELECT 1
           FROM public.instadm_delivery_actions da
          WHERE da.delivery_id = d.id
            AND da.action_state = 'PROVIDER_ACCEPTED'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.instadm_delivery_actions da
          WHERE da.delivery_id = d.id
            AND da.action_state IN ('DISPATCHING', 'OUTCOME_UNKNOWN')
       )
       AND NOT EXISTS (
         SELECT 1
           FROM private_integrations.instadm_send_attempts sa
          WHERE sa.delivery_id = d.id
            AND sa.status IN ('reserved', 'dispatching', 'outcome_unknown')
       )
     FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE public.instadm_deliveries d
     SET status = 'SENT',
         stage = 'COMPLETED',
         pending_continuation = NULL,
         updated_at = v_now
    FROM partial_deliveries pd
   WHERE d.id = pd.id;

  UPDATE public.instadm_delivery_actions da
     SET action_state = 'CANCELED',
         canceled_at = COALESCE(da.canceled_at, v_now),
         completed_at = COALESCE(da.completed_at, v_now)
    FROM public.instadm_deliveries d
   WHERE da.delivery_id = d.id
     AND d.connection_id = p_connection_id
     AND da.action_state IN ('BLOCKED', 'READY', 'DEFERRED', 'RETRY_SCHEDULED')
     AND d.status IN ('SENT', 'CANCELED')
     AND NOT EXISTS (
       SELECT 1
         FROM private_integrations.instadm_send_attempts sa
        WHERE sa.action_id = da.id
          AND sa.status IN ('reserved', 'dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
     );
  GET DIAGNOSTICS v_row_count = ROW_COUNT;
  v_canceled_action_count := v_canceled_action_count + v_row_count;

  -- Cancel unsent queued/delayed/paused outbound jobs unless tied to accepted/unknown/active attempt.
  UPDATE private_integrations.instadm_outbound_queue q
     SET status = 'completed',
         completed_at = COALESCE(q.completed_at, v_now),
         last_error_code = 'CONNECTION_REVOKED_CANCELED',
         last_error_message = v_reason,
         updated_at = v_now
   WHERE q.connection_id = p_connection_id
     AND q.status IN ('ready', 'delayed', 'paused')
     AND NOT EXISTS (
       SELECT 1
         FROM private_integrations.instadm_send_attempts sa
        WHERE (
            sa.job_id = q.id
            OR (q.action_id IS NOT NULL AND sa.action_id = q.action_id)
          )
          AND sa.status IN ('reserved', 'dispatching', 'provider_accepted', 'reconciled_accepted', 'outcome_unknown')
     );
  GET DIAGNOSTICS v_canceled_out_count = ROW_COUNT;

  -- Cancel pending unleased inbound queue jobs for the connection.
  UPDATE private_integrations.instadm_inbound_queue q
     SET status = 'completed',
         completed_at = COALESCE(q.completed_at, v_now),
         last_error_code = 'CONNECTION_REVOKED_CANCELED',
         last_error_message = v_reason,
         updated_at = v_now
   WHERE q.connection_id = p_connection_id
     AND q.status IN ('ready', 'delayed', 'paused');
  GET DIAGNOSTICS v_canceled_in_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'canceled_deliveries', v_canceled_deliv_count,
    'canceled_actions', v_canceled_action_count,
    'canceled_outbound_jobs', v_canceled_out_count,
    'canceled_inbound_jobs', v_canceled_in_count
  );
END;
$$;

REVOKE ALL ON FUNCTION private_integrations.instadm_cancel_unsent_connection_work(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_integrations.instadm_cancel_unsent_connection_work(UUID, TEXT, TIMESTAMPTZ) TO service_role;

-- =============================================================================
-- 2. HARDEN instadm_disconnect_instagram_connection
-- =============================================================================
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
  v_cancel JSONB;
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
      RETURN jsonb_build_object(
        'ok', false,
        'status', 403,
        'code', 'FORBIDDEN',
        'message', 'Only workspace owners or admins can disconnect Instagram accounts.'
      );
    END IF;
  END IF;

  SELECT * INTO v_conn
    FROM public.instagram_connections
   WHERE id = p_connection_id
     AND workspace_id = p_workspace_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 404,
      'code', 'NOT_FOUND',
      'message', 'Instagram connection not found in this workspace.'
    );
  END IF;

  DELETE FROM private_integrations.instagram_credentials
   WHERE connection_id = v_conn.id;

  v_cancel := private_integrations.instadm_cancel_unsent_connection_work(
    v_conn.id,
    pg_catalog.left(COALESCE(p_reason, 'user_disconnected'), 200),
    v_now
  );

  IF v_conn.disconnected_at IS NOT NULL AND v_conn.status = 'not_connected' THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_disconnected', true,
      'connection_id', v_conn.id,
      'paused_rules_count', 0,
      'canceled_deliveries', COALESCE((v_cancel->>'canceled_deliveries')::integer, 0),
      'canceled_actions', COALESCE((v_cancel->>'canceled_actions')::integer, 0),
      'canceled_outbound_jobs', COALESCE((v_cancel->>'canceled_outbound_jobs')::integer, 0),
      'canceled_inbound_jobs', COALESCE((v_cancel->>'canceled_inbound_jobs')::integer, 0)
    );
  END IF;

  UPDATE public.instagram_connections
     SET status = 'not_connected',
         disconnected_at = v_now,
         webhook_subscribed = FALSE,
         webhook_subscription_error = NULL,
         is_paused = FALSE,
         last_error_code = NULL,
         last_error_category = NULL,
         last_error_message = NULL,
         cooldown_until = NULL,
         cooldown_reason = NULL,
         token_refresh_lease_owner = NULL,
         token_refresh_lease_expires_at = NULL,
         next_token_refresh_at = NULL,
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
      'paused_rules_count', v_paused_rules,
      'canceled_deliveries', COALESCE((v_cancel->>'canceled_deliveries')::integer, 0),
      'canceled_outbound_jobs', COALESCE((v_cancel->>'canceled_outbound_jobs')::integer, 0),
      'canceled_inbound_jobs', COALESCE((v_cancel->>'canceled_inbound_jobs')::integer, 0)
    )
  );

  RETURN jsonb_build_object(
    'ok', true,
    'connection_id', v_conn.id,
    'paused_rules_count', v_paused_rules,
    'canceled_deliveries', COALESCE((v_cancel->>'canceled_deliveries')::integer, 0),
    'canceled_actions', COALESCE((v_cancel->>'canceled_actions')::integer, 0),
    'canceled_outbound_jobs', COALESCE((v_cancel->>'canceled_outbound_jobs')::integer, 0),
    'canceled_inbound_jobs', COALESCE((v_cancel->>'canceled_inbound_jobs')::integer, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_disconnect_instagram_connection(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_disconnect_instagram_connection(UUID, UUID, UUID, TEXT) TO service_role;

-- =============================================================================
-- 3. HARDEN instadm_process_meta_deauthorize
-- =============================================================================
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
  v_ext TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_external_user_id, '')), '');
  v_conn public.instagram_connections%ROWTYPE;
  v_revoked INTEGER := 0;
  v_canceled_delivs INTEGER := 0;
  v_canceled_out INTEGER := 0;
  v_canceled_in INTEGER := 0;
  v_paused_rules INTEGER := 0;
  v_cancel JSONB;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_ext IS NULL THEN
    RAISE EXCEPTION 'p_external_user_id is required.' USING ERRCODE = '22023';
  END IF;

  FOR v_conn IN
    SELECT c.*
      FROM public.instagram_connections c
     WHERE c.ig_user_id = v_ext
       AND c.provider_mode = 'live'
       AND c.status <> 'not_connected'
       AND (
         c.status <> 'revoked'
         OR c.disconnected_at IS NULL
         OR EXISTS (SELECT 1 FROM private_integrations.instagram_credentials ic WHERE ic.connection_id = c.id)
       )
     ORDER BY c.id ASC
     FOR UPDATE OF c
  LOOP
    DELETE FROM private_integrations.instagram_credentials
     WHERE connection_id = v_conn.id;

    UPDATE public.instagram_connections
       SET status = 'revoked',
           disconnected_at = COALESCE(disconnected_at, v_now),
           webhook_subscribed = FALSE,
           webhook_subscription_error = NULL,
           is_paused = TRUE,
           last_error_code = COALESCE(NULLIF(last_error_code, ''), 'META_DEAUTHORIZED'),
           last_error_category = 'auth',
           last_error_message = COALESCE(NULLIF(last_error_message, ''), 'Meta deauthorize callback revoked permissions.'),
           cooldown_until = NULL,
           cooldown_reason = NULL,
           token_refresh_lease_owner = NULL,
           token_refresh_lease_expires_at = NULL,
           next_token_refresh_at = NULL,
           token_version = token_version + 1,
           updated_at = v_now
     WHERE id = v_conn.id;

    WITH paused AS (
      UPDATE public.automation_rules
         SET status = 'PAUSED',
             is_enabled = FALSE,
             updated_at = v_now
       WHERE instagram_connection_id = v_conn.id
         AND workspace_id = v_conn.workspace_id
         AND (status = 'ACTIVE' OR is_enabled = TRUE)
      RETURNING id
    )
    SELECT pg_catalog.count(*)::INTEGER INTO v_paused_rules FROM paused;

    v_cancel := private_integrations.instadm_cancel_unsent_connection_work(
      v_conn.id,
      'META_DEAUTHORIZED',
      v_now
    );

    v_revoked := v_revoked + 1;
    v_canceled_delivs := v_canceled_delivs + COALESCE((v_cancel->>'canceled_deliveries')::integer, 0);
    v_canceled_out := v_canceled_out + COALESCE((v_cancel->>'canceled_outbound_jobs')::integer, 0);
    v_canceled_in := v_canceled_in + COALESCE((v_cancel->>'canceled_inbound_jobs')::integer, 0);

    INSERT INTO public.instadm_audit_logs (
      workspace_id, actor_user_id, action, target_type, target_id, metadata
    ) VALUES (
      v_conn.workspace_id,
      NULL,
      'channel.meta_deauthorize',
      'instagram_connection',
      v_conn.id::text,
      jsonb_build_object(
        'ig_user_id', v_conn.ig_user_id,
        'paused_rules_count', v_paused_rules,
        'canceled_deliveries', COALESCE((v_cancel->>'canceled_deliveries')::integer, 0)
      )
    );
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'connections_revoked', v_revoked,
    'canceled_deliveries', v_canceled_delivs,
    'canceled_outbound_jobs', v_canceled_out,
    'canceled_inbound_jobs', v_canceled_in
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_process_meta_deauthorize(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_process_meta_deauthorize(TEXT) TO service_role;

-- =============================================================================
-- 4. HARDEN instadm_process_meta_data_deletion (IDEMPOTENT REPLAY + SCRUB)
-- =============================================================================
DO $$
BEGIN
  IF to_regprocedure('private_integrations.instadm_process_meta_data_deletion_v1(text,text,text)') IS NULL
     AND to_regprocedure('public.instadm_process_meta_data_deletion(text,text,text)') IS NOT NULL THEN
    ALTER FUNCTION public.instadm_process_meta_data_deletion(TEXT, TEXT, TEXT)
      RENAME TO instadm_process_meta_data_deletion_v1;
    ALTER FUNCTION public.instadm_process_meta_data_deletion_v1(TEXT, TEXT, TEXT)
      SET SCHEMA private_integrations;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private_integrations.instadm_process_meta_data_deletion_v1(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private_integrations.instadm_process_meta_data_deletion_v1(TEXT, TEXT, TEXT) TO service_role;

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
  v_code TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_confirmation_code, '')), '');
  v_ext TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_external_user_id, '')), '');
  v_existing RECORD;
  v_res JSONB;
  v_conn public.instagram_connections%ROWTYPE;
  v_cancel JSONB;
  v_canceled_delivs INTEGER := 0;
  v_canceled_out INTEGER := 0;
  v_canceled_in INTEGER := 0;
  v_revoked_cnt INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF v_code IS NULL OR v_ext IS NULL THEN
    RAISE EXCEPTION 'p_confirmation_code and p_external_user_id are required.' USING ERRCODE = '22023';
  END IF;

  SELECT r.id, r.confirmation_code, r.status, r.connections_revoked
    INTO v_existing
    FROM public.instadm_data_deletion_requests r
   WHERE r.confirmation_code = v_code
   FOR UPDATE;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'confirmation_code', v_existing.confirmation_code,
      'status', v_existing.status,
      'connections_revoked', v_existing.connections_revoked
    );
  END IF;

  BEGIN
    v_res := private_integrations.instadm_process_meta_data_deletion_v1(
      v_code,
      v_ext,
      p_external_user_id_hash
    );
  EXCEPTION WHEN unique_violation THEN
    SELECT r.id, r.confirmation_code, r.status, r.connections_revoked
      INTO v_existing
      FROM public.instadm_data_deletion_requests r
     WHERE r.confirmation_code = v_code;
    RETURN jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'confirmation_code', COALESCE(v_existing.confirmation_code, v_code),
      'status', COALESCE(v_existing.status, 'completed'),
      'connections_revoked', COALESCE(v_existing.connections_revoked, 0)
    );
  END;

  v_revoked_cnt := COALESCE((v_res->>'connections_revoked')::integer, 0);

  FOR v_conn IN
    SELECT c.*
      FROM public.instagram_connections c
     WHERE c.ig_user_id = v_ext
       AND c.provider_mode = 'live'
       AND c.status = 'revoked'
       AND c.last_error_code = 'META_DATA_DELETION'
     FOR UPDATE OF c
  LOOP
    DELETE FROM private_integrations.instagram_credentials
     WHERE connection_id = v_conn.id;

    UPDATE public.instagram_connections
       SET disconnected_at = COALESCE(disconnected_at, v_now),
           webhook_subscribed = FALSE,
           webhook_subscription_error = NULL,
           is_paused = TRUE,
           display_name = NULL,
           profile_picture_url = NULL,
           diagnostics = '{}'::jsonb,
           cooldown_until = NULL,
           cooldown_reason = NULL,
           token_refresh_lease_owner = NULL,
           token_refresh_lease_expires_at = NULL,
           next_token_refresh_at = NULL,
           token_version = token_version + 1,
           updated_at = v_now
     WHERE id = v_conn.id;

    v_cancel := private_integrations.instadm_cancel_unsent_connection_work(
      v_conn.id,
      'META_DATA_DELETION',
      v_now
    );
    v_canceled_delivs := v_canceled_delivs + COALESCE((v_cancel->>'canceled_deliveries')::integer, 0);
    v_canceled_out := v_canceled_out + COALESCE((v_cancel->>'canceled_outbound_jobs')::integer, 0);
    v_canceled_in := v_canceled_in + COALESCE((v_cancel->>'canceled_inbound_jobs')::integer, 0);
  END LOOP;

  UPDATE public.instadm_data_deletion_requests
     SET status = 'completed',
         completed_at = COALESCE(completed_at, v_now),
         summary = COALESCE(
           NULLIF(summary, ''),
           'Meta user data deletion processed; encrypted credentials purged, active automations paused, and unsent deliveries canceled.'
         )
   WHERE confirmation_code = v_code;

  RETURN jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'confirmation_code', v_code,
    'status', 'completed',
    'connections_revoked', v_revoked_cnt,
    'canceled_deliveries', v_canceled_delivs,
    'canceled_outbound_jobs', v_canceled_out,
    'canceled_inbound_jobs', v_canceled_in
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_process_meta_data_deletion(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_process_meta_data_deletion(TEXT, TEXT, TEXT) TO service_role;

-- =============================================================================
-- 5. ATOMIC CLOSED-WORKSPACE INSTADM CLEANUP RPC
-- =============================================================================
CREATE OR REPLACE FUNCTION public.instadm_cleanup_closed_workspace(
  p_workspace_id UUID,
  p_reason TEXT DEFAULT 'WORKSPACE_CLOSED'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_reason TEXT := pg_catalog.left(COALESCE(NULLIF(pg_catalog.btrim(p_reason), ''), 'WORKSPACE_CLOSED'), 300);
  v_conn public.instagram_connections%ROWTYPE;
  v_cancel JSONB;
  v_conns_revoked INTEGER := 0;
  v_invites_revoked INTEGER := 0;
  v_rules_paused INTEGER := 0;
  v_canceled_delivs INTEGER := 0;
  v_canceled_out INTEGER := 0;
  v_canceled_in INTEGER := 0;
  v_ws_inbound INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'p_workspace_id is required.' USING ERRCODE = '22023';
  END IF;

  DELETE FROM private_integrations.instagram_credentials ic
   WHERE ic.connection_id IN (
     SELECT c.id FROM public.instagram_connections c WHERE c.workspace_id = p_workspace_id
   );

  DELETE FROM private_integrations.buffer_credentials
   WHERE workspace_id = p_workspace_id;

  DELETE FROM public.instadm_buffer_integrations
   WHERE workspace_id = p_workspace_id;

  UPDATE public.instadm_workspace_invitations
     SET revoked_at = COALESCE(revoked_at, v_now)
   WHERE workspace_id = p_workspace_id
     AND accepted_at IS NULL
     AND revoked_at IS NULL;
  GET DIAGNOSTICS v_invites_revoked = ROW_COUNT;

  UPDATE public.automation_rules
     SET status = 'PAUSED',
         is_enabled = FALSE,
         updated_at = v_now
   WHERE workspace_id = p_workspace_id
     AND (status = 'ACTIVE' OR is_enabled = TRUE);
  GET DIAGNOSTICS v_rules_paused = ROW_COUNT;

  UPDATE public.instadm_rule_version_links
     SET is_active = FALSE
   WHERE workspace_id = p_workspace_id
     AND is_active = TRUE;

  UPDATE public.instadm_tracked_links
     SET is_active = FALSE,
         deactivated_at = COALESCE(deactivated_at, v_now),
         updated_at = v_now
   WHERE workspace_id = p_workspace_id
     AND is_active = TRUE;

  FOR v_conn IN
    SELECT c.*
      FROM public.instagram_connections c
     WHERE c.workspace_id = p_workspace_id
     ORDER BY c.id ASC
     FOR UPDATE OF c
  LOOP
    UPDATE public.instagram_connections
       SET status = 'revoked',
           disconnected_at = COALESCE(disconnected_at, v_now),
           webhook_subscribed = FALSE,
           webhook_subscription_error = NULL,
           is_paused = TRUE,
           ig_username = 'deleted',
           display_name = NULL,
           profile_picture_url = NULL,
           diagnostics = '{}'::jsonb,
           cooldown_until = NULL,
           cooldown_reason = NULL,
           token_refresh_lease_owner = NULL,
           token_refresh_lease_expires_at = NULL,
           next_token_refresh_at = NULL,
           token_version = token_version + 1,
           updated_at = v_now
     WHERE id = v_conn.id;

    v_cancel := private_integrations.instadm_cancel_unsent_connection_work(
      v_conn.id,
      v_reason,
      v_now
    );

    v_conns_revoked := v_conns_revoked + 1;
    v_canceled_delivs := v_canceled_delivs + COALESCE((v_cancel->>'canceled_deliveries')::integer, 0);
    v_canceled_out := v_canceled_out + COALESCE((v_cancel->>'canceled_outbound_jobs')::integer, 0);
    v_canceled_in := v_canceled_in + COALESCE((v_cancel->>'canceled_inbound_jobs')::integer, 0);
  END LOOP;

  -- Also clear any workspace-scoped inbound queue jobs not yet canceled by connection loop
  UPDATE private_integrations.instadm_inbound_queue q
     SET status = 'completed',
         completed_at = COALESCE(q.completed_at, v_now),
         last_error_code = 'WORKSPACE_CLOSED',
         last_error_message = v_reason,
         updated_at = v_now
   WHERE q.workspace_id = p_workspace_id
     AND q.status IN ('ready', 'delayed', 'paused');
  GET DIAGNOSTICS v_ws_inbound = ROW_COUNT;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', p_workspace_id,
    'connections_revoked', v_conns_revoked,
    'invitations_revoked', v_invites_revoked,
    'rules_paused', v_rules_paused,
    'canceled_deliveries', v_canceled_delivs,
    'canceled_outbound_jobs', v_canceled_out,
    'canceled_inbound_jobs', v_canceled_in + v_ws_inbound
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_cleanup_closed_workspace(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_cleanup_closed_workspace(UUID, TEXT) TO service_role;

COMMIT;
