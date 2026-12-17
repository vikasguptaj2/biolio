-- =============================================================================
-- BIOLIO INSTADM PHASE 5.1 — SECURITY & RELIABILITY REMEDIATION SQL TESTS
-- File: supabase/tests/instadm_phase5_1_remediation.sql
--
-- Executed inside BEGIN ... ROLLBACK via scripts/run-sql-tests.ps1.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i51.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i51.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i51.ws_a', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. PRIVILEGE INVARIANTS ON NEW PHASE 5.1 RPCS
-- =============================================================================
DO $privs$
DECLARE
  v_fn TEXT;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.instadm_issue_oauth_nonce_v3(text,uuid,uuid,text,text,text,text,uuid,text,integer)',
    'public.instadm_consume_oauth_nonce_v2(text,uuid,uuid,text,text,text,text,uuid)',
    'public.instadm_claim_inbound_jobs_v3(text,text,integer,integer,text)',
    'public.instadm_defer_inbound_job(uuid,text,uuid,bigint,text,text,integer)',
    'public.instadm_claim_outbound_jobs_v2(text,text,integer,integer,text)',
    'public.instadm_begin_mfa_recovery(uuid,text[],uuid,integer)',
    'public.instadm_renew_mfa_recovery_lease(uuid,uuid,integer)',
    'public.instadm_mark_mfa_recovery_pending_finalize(uuid,uuid,text,integer)',
    'public.instadm_abort_mfa_recovery(uuid,uuid)',
    'public.instadm_finalize_mfa_recovery(uuid,uuid,text)',
    'public.instadm_list_interrupted_mfa_recoveries(integer)',
    'public.instadm_reconcile_mfa_recovery(uuid,uuid,boolean)'
  ] LOOP
    IF to_regprocedure(v_fn) IS NULL THEN
      RAISE EXCEPTION 'Missing Phase 5.1 RPC: %', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 5.1 RPC % must not be executable by anon/authenticated', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 5.1 RPC % must grant EXECUTE to service_role', v_fn;
    END IF;
  END LOOP;
END
$privs$;

-- =============================================================================
-- 2. FUNCTIONAL SECURITY & QUEUE DEFERRAL VERIFICATION
-- =============================================================================
DO $func$
DECLARE
  v_run TEXT := current_setting('biolio.i51.run_id');
  v_owner_a UUID := current_setting('biolio.i51.owner_a')::uuid;
  v_ws_a UUID := current_setting('biolio.i51.ws_a')::uuid;
  v_conn_live UUID;
  v_conn_sbx UUID;
  v_res JSONB;
  v_rejected BOOLEAN;
  v_bad_path TEXT;
  v_live_job_id UUID;
  v_live_ev_id UUID;
  v_sbx_job_id UUID;
  v_claim RECORD;
  v_defer_i INTEGER;
  v_hash1 TEXT := repeat('1', 64);
  v_nonce_hash TEXT := repeat('b', 64);
  v_sess_good TEXT := repeat('c', 64);
  v_sess_other TEXT := repeat('d', 64);
  v_lease_1 UUID := gen_random_uuid();
  v_lease_2 UUID := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES (
    v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'i51-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()
  );

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES (v_owner_a, 'i51-' || v_run || '@biolio.invalid', 'I51 Creator A', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES (v_ws_a, 'I51 Workspace A', v_owner_a, 'i51-' || substr(v_run, 1, 14), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws_a, v_owner_a, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);

  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, status, is_paused
  ) VALUES
    (v_ws_a, 'instagram', 'live', 'instagram_login', 'live-51-' || v_run, 'live51', 'connected', FALSE),
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-51-' || v_run, 'sbx51', 'connected', FALSE);

  SELECT id INTO v_conn_live FROM public.instagram_connections WHERE workspace_id = v_ws_a AND provider_mode = 'live';
  SELECT id INTO v_conn_sbx FROM public.instagram_connections WHERE workspace_id = v_ws_a AND provider_mode = 'sandbox';

  -- 2a. Redirect validator & oauth_nonces trigger must reject unsafe redirects across v1 & v3
  FOREACH v_bad_path IN ARRAY ARRAY[
    '//evil.com',
    '/\evil.com',
    'https://evil.com/dashboard',
    '/%2f/evil.com',
    '/dashboard/../admin',
    '/dashboard/%2e%2e/admin',
    '/admin'
  ] LOOP
    v_rejected := FALSE;
    BEGIN
      PERFORM public.instadm_issue_oauth_nonce_v3(
        repeat('e', 64), v_ws_a, v_owner_a, v_sess_good, 'instagram',
        'sandbox', 'connect', NULL, v_bad_path, 600
      );
    EXCEPTION WHEN OTHERS THEN
      v_rejected := TRUE;
    END;
    IF NOT v_rejected THEN
      RAISE EXCEPTION 'instadm_issue_oauth_nonce_v3 accepted unsafe redirect path: %', v_bad_path;
    END IF;
  END LOOP;

  -- 2b. OAuth v3 session binding: same-user different-session rejected without consuming nonce
  v_res := public.instadm_issue_oauth_nonce_v3(
    v_nonce_hash, v_ws_a, v_owner_a, v_sess_good, 'instagram',
    'sandbox', 'reconnect', v_conn_sbx, '/dashboard/automation/accounts?tab=diagnostics', 600
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'instadm_issue_oauth_nonce_v3 failed: %', v_res;
  END IF;

  -- Different session for the SAME user & workspace MUST fail with OAUTH_SESSION_MISMATCH
  v_res := public.instadm_consume_oauth_nonce_v2(
    v_nonce_hash, v_ws_a, v_owner_a, v_sess_other, 'instagram',
    'sandbox', 'reconnect', v_conn_sbx
  );
  IF (v_res->>'code') <> 'OAUTH_SESSION_MISMATCH' THEN
    RAISE EXCEPTION 'Expected OAUTH_SESSION_MISMATCH, got %', v_res;
  END IF;

  -- Mismatched operation ('connect' instead of 'reconnect') MUST fail without consuming
  v_res := public.instadm_consume_oauth_nonce_v2(
    v_nonce_hash, v_ws_a, v_owner_a, v_sess_good, 'instagram',
    'sandbox', 'connect', NULL
  );
  IF (v_res->>'code') <> 'NONCE_BINDING_MISMATCH' THEN
    RAISE EXCEPTION 'Expected NONCE_BINDING_MISMATCH for wrong operation, got %', v_res;
  END IF;

  -- Genuine initiating session still consumes cleanly once
  v_res := public.instadm_consume_oauth_nonce_v2(
    v_nonce_hash, v_ws_a, v_owner_a, v_sess_good, 'instagram',
    'sandbox', 'reconnect', v_conn_sbx
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE
     OR (v_res->>'operation') <> 'reconnect'
     OR (v_res->>'target_connection_id')::uuid <> v_conn_sbx THEN
    RAISE EXCEPTION 'Expected genuine v2 nonce consume success, got %', v_res;
  END IF;

  -- 2c. Mode-filtered inbound claiming & non-attempt-burning deferral past max_attempts
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_live, 'instagram', 'live', 'comment',
    'live-51-' || v_run, 'evt-51-live-' || v_run, 'live:51:' || v_run,
    '{"text":"hello"}'::jsonb, '{"kind":"comment"}'::jsonb,
    TRUE, now(), 'corr-51-live', TRUE, NULL, 3, 1
  );
  v_live_ev_id := (v_res->>'inbound_event_id')::uuid;
  v_live_job_id := (v_res->>'job_id')::uuid;

  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_sbx, 'instagram', 'sandbox', 'message',
    'sbx-51-' || v_run, 'evt-51-sbx-' || v_run, 'sbx:51:' || v_run,
    '{"text":"sbx"}'::jsonb, '{"kind":"message"}'::jsonb,
    TRUE, now(), 'corr-51-sbx', TRUE, NULL, 3, 50
  );
  v_sbx_job_id := (v_res->>'job_id')::uuid;

  -- Sandbox worker claims ONLY sandbox job even though live job has higher priority=1
  SELECT * INTO v_claim FROM public.instadm_claim_inbound_jobs_v3('wkr-sbx-51', 'sandbox', 10, 60, 'host-s') LIMIT 1;
  IF v_claim.id IS NULL OR v_claim.id <> v_sbx_job_id OR v_claim.provider_mode <> 'sandbox' THEN
    RAISE EXCEPTION 'Sandbox claim v3 must claim sandbox job % cleanly, got %', v_sbx_job_id, v_claim.id;
  END IF;

  -- Cleanly resolve sandbox job
  PERFORM public.instadm_complete_inbound_job_v2(v_sbx_job_id, 'wkr-sbx-51', v_claim.lease_token, v_claim.fence_token, 'processed');

  -- Repeated claim + defer of live job (6 cycles > max_attempts=3) must preserve attempt_count=0 and never dead-letter
  FOR v_defer_i IN 1..6 LOOP
    UPDATE private_integrations.instadm_inbound_queue
       SET available_at = pg_catalog.clock_timestamp() - interval '1 second'
     WHERE id = v_live_job_id;

    SELECT * INTO v_claim FROM public.instadm_claim_inbound_jobs_v3('wkr-live-51', 'live', 5, 60, 'host-l')
     WHERE id = v_live_job_id LIMIT 1;
    IF v_claim.id IS NULL OR v_claim.attempt_count <> 1 THEN
      RAISE EXCEPTION 'Cycle % expected live claim attempt_count=1, got % / %', v_defer_i, v_claim.id, v_claim.attempt_count;
    END IF;

    v_res := public.instadm_defer_inbound_job(
      v_live_job_id, 'wkr-live-51', v_claim.lease_token, v_claim.fence_token,
      'LIVE_AUTOMATION_PAUSED', 'Paused in test', 300
    );
    IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE
       OR COALESCE((v_res->>'attempt_count')::integer, -1) <> 0
       OR COALESCE((v_res->>'dead_lettered')::boolean, TRUE) IS NOT FALSE THEN
      RAISE EXCEPTION 'Deferral cycle % failed to restore attempt_count=0: %', v_defer_i, v_res;
    END IF;
  END LOOP;

  IF (SELECT status FROM public.instadm_inbound_events WHERE id = v_live_ev_id) <> 'queued' THEN
    RAISE EXCEPTION 'Deferred live event status must return to queued';
  END IF;

  -- Invalid provider_mode on v3 claim must fail closed
  v_rejected := FALSE;
  BEGIN
    PERFORM * FROM public.instadm_claim_inbound_jobs_v3('wkr-bad', 'invalid_mode', 1, 60, NULL);
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%INVALID_PROVIDER_MODE%' THEN
      v_rejected := TRUE;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected INVALID_PROVIDER_MODE on v3 claim';
  END IF;

  -- 2d. Two-phase MFA recovery: lock contention, abort code preservation & clean finalization
  PERFORM public.instadm_activate_mfa(v_owner_a, ARRAY[v_hash1]);

  v_res := public.instadm_begin_mfa_recovery(v_owner_a, ARRAY[v_hash1], v_lease_1, 30);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'First MFA recovery begin failed: %', v_res;
  END IF;

  -- Concurrent lease rejected while first lease active
  v_res := public.instadm_begin_mfa_recovery(v_owner_a, ARRAY[v_hash1], v_lease_2, 30);
  IF (v_res->>'code') <> 'MFA_RECOVERY_IN_PROGRESS' THEN
    RAISE EXCEPTION 'Expected MFA_RECOVERY_IN_PROGRESS for competing lease, got %', v_res;
  END IF;

  -- Abort frees lock without consuming recovery code
  v_res := public.instadm_abort_mfa_recovery(v_owner_a, v_lease_1);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Abort MFA recovery failed: %', v_res;
  END IF;

  -- Retry after partial failure succeeds cleanly with same recovery code hash
  v_res := public.instadm_begin_mfa_recovery(v_owner_a, ARRAY[v_hash1], v_lease_2, 30);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Retry MFA recovery begin after abort failed: %', v_res;
  END IF;

  v_res := public.instadm_finalize_mfa_recovery(v_owner_a, v_lease_2, v_hash1);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Finalize MFA recovery failed: %', v_res;
  END IF;

  IF COALESCE(((public.instadm_get_creator_security(v_owner_a))->>'mfa_enabled')::boolean, TRUE) IS NOT FALSE THEN
    RAISE EXCEPTION 'MFA should be disabled cleanly after finalize';
  END IF;

  -- 2e. MFA recovery lease renewal, pending_finalize abort guard, concurrent lock blocking & reconciliation
  PERFORM public.instadm_activate_mfa(v_owner_a, ARRAY[v_hash1]);

  v_res := public.instadm_begin_mfa_recovery(v_owner_a, ARRAY[v_hash1], v_lease_1, 30);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Begin recovery for lock-guard test failed: %', v_res;
  END IF;

  -- Active recovery lock blocks activate/regenerate/disable/consume and surfaces in security summary
  v_res := public.instadm_get_creator_security(v_owner_a);
  IF COALESCE((v_res->>'recovery_in_progress')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected recovery_in_progress=true while lease active: %', v_res;
  END IF;

  v_res := public.instadm_activate_mfa(v_owner_a, ARRAY[v_hash1]);
  IF (v_res->>'code') <> 'MFA_RECOVERY_IN_PROGRESS' THEN
    RAISE EXCEPTION 'Expected instadm_activate_mfa blocked during active recovery: %', v_res;
  END IF;

  v_res := public.instadm_regenerate_recovery_codes(v_owner_a, ARRAY[repeat('2', 64)]);
  IF (v_res->>'code') <> 'MFA_RECOVERY_IN_PROGRESS' THEN
    RAISE EXCEPTION 'Expected instadm_regenerate_recovery_codes blocked during active recovery: %', v_res;
  END IF;

  IF public.instadm_disable_mfa(v_owner_a) IS NOT FALSE THEN
    RAISE EXCEPTION 'Expected instadm_disable_mfa blocked (false) during active recovery';
  END IF;

  IF public.instadm_consume_recovery_code(v_owner_a, v_hash1) IS NOT FALSE THEN
    RAISE EXCEPTION 'Expected instadm_consume_recovery_code blocked during active recovery';
  END IF;

  -- Lease renewal succeeds for active lease & rejects mismatched lease ID
  v_res := public.instadm_renew_mfa_recovery_lease(v_owner_a, v_lease_1, 45);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected instadm_renew_mfa_recovery_lease success: %', v_res;
  END IF;
  v_res := public.instadm_renew_mfa_recovery_lease(v_owner_a, v_lease_2, 45);
  IF (v_res->>'code') <> 'MFA_RECOVERY_LEASE_INVALID' THEN
    RAISE EXCEPTION 'Expected MFA_RECOVERY_LEASE_INVALID for wrong lease ID: %', v_res;
  END IF;

  -- Transition to pending_finalize: abort MUST fail (MFA_FACTORS_ALREADY_CLEARED), and reconciler finishes disabling cleanly when Auth has 0 factors
  v_res := public.instadm_mark_mfa_recovery_pending_finalize(v_owner_a, v_lease_1, v_hash1, 60);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'mark_mfa_recovery_pending_finalize failed: %', v_res;
  END IF;

  v_res := public.instadm_abort_mfa_recovery(v_owner_a, v_lease_1);
  IF (v_res->>'code') <> 'MFA_FACTORS_ALREADY_CLEARED' THEN
    RAISE EXCEPTION 'Abort must refuse clearing pending_finalize state: %', v_res;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.instadm_list_interrupted_mfa_recoveries(50)
     WHERE user_id = v_owner_a AND recovery_lock_id = v_lease_1 AND recovery_stage = 'pending_finalize'
  ) THEN
    RAISE EXCEPTION 'Expected pending_finalize recovery row in interrupted recovery list';
  END IF;

  v_res := public.instadm_reconcile_mfa_recovery(v_owner_a, v_lease_1, FALSE);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE OR (v_res->>'action') <> 'finalized_mfa_disabled' THEN
    RAISE EXCEPTION 'Expected reconciler to finalize MFA disabled when Auth has 0 factors: %', v_res;
  END IF;

  -- Expired deleting_factors lease with factors still in Auth clears lock WITHOUT burning recovery codes
  PERFORM public.instadm_activate_mfa(v_owner_a, ARRAY[v_hash1]);
  v_res := public.instadm_begin_mfa_recovery(v_owner_a, ARRAY[v_hash1], v_lease_2, 5);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Begin second recovery failed: %', v_res;
  END IF;
  UPDATE private_integrations.creator_security
     SET recovery_lock_expires_at = now() - interval '1 minute'
   WHERE user_id = v_owner_a;

  v_res := public.instadm_reconcile_mfa_recovery(v_owner_a, v_lease_2, TRUE);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE OR (v_res->>'action') <> 'cleared_expired_lock_preserved_codes' THEN
    RAISE EXCEPTION 'Expected expired lock cleanup preserving codes: %', v_res;
  END IF;
  v_res := public.instadm_get_creator_security(v_owner_a);
  IF COALESCE((v_res->>'mfa_enabled')::boolean, FALSE) IS NOT TRUE
     OR COALESCE((v_res->>'remaining_recovery_codes')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'Expired lock cleanup must preserve MFA enabled & unburned codes: %', v_res;
  END IF;
END
$func$;

SELECT 'instadm_phase5_1_remediation_passed' AS result;

ROLLBACK;
