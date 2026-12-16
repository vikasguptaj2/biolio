-- =============================================================================
-- BIOLIO INSTADM PHASE 5 — WEBHOOK INGESTION, DEDUP, QUEUES & COLUMN RLS TEST
-- File: supabase/tests/instadm_phase5_webhooks_and_queues.sql
--
-- Verification run inside ROLLBACK-wrapped psql (ON_ERROR_STOP=1) by
-- scripts/run-sql-tests.ps1 without leaving any synthetic rows in local DB.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i5.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i5.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i5.owner_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i5.ws_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i5.ws_b', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC FLAG, GRANT, AND COLUMN-LEVEL SELECT HARDENING CHECKS
-- =============================================================================
DO $static_phase5$
DECLARE
  v_fn RECORD;
  v_flag_enabled BOOLEAN;
  v_payload_priv BOOLEAN;
  v_summary_priv BOOLEAN;
BEGIN
  SELECT is_enabled INTO v_flag_enabled
    FROM public.feature_flags
   WHERE key = 'feature.instagram_webhook_ingestion_enabled';
  IF v_flag_enabled IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'feature.instagram_webhook_ingestion_enabled must default to FALSE, got %', v_flag_enabled;
  END IF;

  -- Raw payload must NOT be selectable by authenticated or anon
  SELECT pg_catalog.has_column_privilege('authenticated', 'public.instadm_inbound_events', 'payload', 'SELECT')
    INTO v_payload_priv;
  IF v_payload_priv IS TRUE THEN
    RAISE EXCEPTION 'SECURITY VIOLATION: authenticated role must NOT have SELECT on instadm_inbound_events.payload';
  END IF;

  IF pg_catalog.has_column_privilege('anon', 'public.instadm_inbound_events', 'payload', 'SELECT') THEN
    RAISE EXCEPTION 'SECURITY VIOLATION: anon role must NOT have SELECT on instadm_inbound_events.payload';
  END IF;

  SELECT pg_catalog.has_column_privilege('authenticated', 'public.instadm_inbound_events', 'payload_summary', 'SELECT')
    INTO v_summary_priv;
  IF v_summary_priv IS NOT TRUE THEN
    RAISE EXCEPTION 'authenticated role should have SELECT on sanitized payload_summary column';
  END IF;

  -- Every Phase 5 RPC must be service_role-only
  FOR v_fn IN
    SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'instadm_enqueue_inbound_event_v2',
         'instadm_claim_inbound_jobs_v2',
         'instadm_renew_inbound_lease',
         'instadm_complete_inbound_job_v2',
         'instadm_fail_inbound_job_v2',
         'instadm_reclaim_expired_leases_v2',
         'instadm_replay_dead_letter_jobs_v2',
         'instadm_record_webhook_status_v2',
         'instadm_get_workspace_queue_summary',
         'instadm_purge_expired_inbound_events'
       )
  LOOP
    IF pg_catalog.has_function_privilege('anon', v_fn.sig, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 5 RPC % is executable by anon/authenticated!', v_fn.sig;
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 5 RPC % missing service_role EXECUTE!', v_fn.sig;
    END IF;
  END LOOP;
END
$static_phase5$;

-- =============================================================================
-- 2. TRANSACTIONAL ENQUEUE, DEDUP, QUEUE LIFECYCLE, RECLAIM & RETENTION PURGE
-- =============================================================================
DO $functional_phase5$
DECLARE
  v_run TEXT := current_setting('biolio.i5.run_id');
  v_owner_a UUID := current_setting('biolio.i5.owner_a')::uuid;
  v_owner_b UUID := current_setting('biolio.i5.owner_b')::uuid;
  v_ws_a UUID := current_setting('biolio.i5.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i5.ws_b')::uuid;

  v_conn_a_live UUID;
  v_conn_a_sbx UUID;
  v_conn_a_paused UUID;
  v_conn_b_sbx UUID;

  v_res JSONB;
  v_ev_live UUID;
  v_job_live UUID;
  v_ev_sbx1 UUID;
  v_job_sbx1 UUID;
  v_ev_sbx2 UUID;
  v_job_sbx2 UUID;
  v_ev_expired UUID;
  v_ev_leased_expired UUID;

  v_claim1 RECORD;
  v_claim2 RECORD;
  v_rejected BOOLEAN;
  v_cnt INTEGER;
  v_sum JSONB;
BEGIN
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i5-a-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i5-b-' || v_run || '@biolio.invalid', 'unused', now(), now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i5-a-' || v_run || '@biolio.invalid', 'I5 Creator A', 'active'),
    (v_owner_b, 'i5-b-' || v_run || '@biolio.invalid', 'I5 Creator B', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES
    (v_ws_a, 'I5 Workspace A', v_owner_a, 'i5a-' || substr(v_run, 1, 14), 'active'),
    (v_ws_b, 'I5 Workspace B', v_owner_b, 'i5b-' || substr(v_run, 1, 14), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES
    (v_ws_a, v_owner_a, 'owner', 'active'),
    (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);
  PERFORM public.project_workspace_entitlements(v_ws_b);

  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, status, is_paused
  ) VALUES
    (v_ws_a, 'instagram', 'live', 'instagram_login', 'live-a-' || v_run, 'live_a', 'connected', FALSE),
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-a-' || v_run, 'sbx_a', 'connected', FALSE),
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-paused-' || v_run, 'sbx_paused', 'connected', TRUE),
    (v_ws_b, 'instagram', 'sandbox', 'sandbox', 'sbx-b-' || v_run, 'sbx_b', 'connected', FALSE);

  SELECT id INTO v_conn_a_live FROM public.instagram_connections WHERE ig_user_id = 'live-a-' || v_run AND provider_mode = 'live';
  SELECT id INTO v_conn_a_sbx FROM public.instagram_connections WHERE ig_user_id = 'sbx-a-' || v_run AND provider_mode = 'sandbox';
  SELECT id INTO v_conn_a_paused FROM public.instagram_connections WHERE ig_user_id = 'sbx-paused-' || v_run AND provider_mode = 'sandbox';
  SELECT id INTO v_conn_b_sbx FROM public.instagram_connections WHERE ig_user_id = 'sbx-b-' || v_run AND provider_mode = 'sandbox';

  -- 2a. Unverified live event must fail closed
  v_rejected := FALSE;
  BEGIN
    PERFORM public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_a_live, 'instagram', 'live', 'comment',
      'live-a-' || v_run, 'evt-unverified-' || v_run, 'live:unverified:' || v_run,
      '{"secret_token":"should_not_persist"}'::jsonb, '{"kind":"comment"}'::jsonb,
      FALSE, now(), 'corr-unv', TRUE, NULL, 5, 100
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%LIVE_SIGNATURE_REQUIRED%' THEN
      v_rejected := TRUE;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected LIVE_SIGNATURE_REQUIRED for unverified live webhook';
  END IF;

  -- 2b. Paused connection must reject queued job enqueue
  v_rejected := FALSE;
  BEGIN
    PERFORM public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_a_paused, 'instagram', 'sandbox', 'message',
      'sbx-paused-' || v_run, 'evt-paused-' || v_run, 'sbx:paused:' || v_run,
      '{}'::jsonb, '{"kind":"message"}'::jsonb,
      TRUE, now(), 'corr-paused', TRUE, NULL, 5, 100
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%CONNECTION_INACTIVE%' THEN
      v_rejected := TRUE;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Paused connection must fail enqueue with CONNECTION_INACTIVE';
  END IF;

  -- 2c. Transactional rollback verification: queue failure rolls back instadm_inbound_events row
  v_rejected := FALSE;
  BEGIN
    PERFORM public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'comment',
      'sbx-a-' || v_run, 'evt-badattempts-' || v_run, 'sbx:rollback:' || v_run,
      '{"text":"boom"}'::jsonb, '{"kind":"comment"}'::jsonb,
      TRUE, now(), 'corr-rb', TRUE, NULL, 0, 100
    );
  EXCEPTION WHEN OTHERS THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected failure for invalid max_attempts=0';
  END IF;
  IF EXISTS (SELECT 1 FROM public.instadm_inbound_events WHERE dedup_key = 'sbx:rollback:' || v_run) THEN
    RAISE EXCEPTION 'Rolled-back enqueue leaked an orphaned instadm_inbound_events row';
  END IF;

  -- 2d. Verified live event + sandbox events enqueue atomically
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a_live, 'instagram', 'live', 'comment',
    'live-a-' || v_run, 'evt-live-1-' || v_run, 'live:' || v_conn_a_live || ':comment:evt-live-1-' || v_run,
    '{"text":"pricing please"}'::jsonb, '{"kind":"comment","hasMediaId":true}'::jsonb,
    TRUE, now(), 'corr-live-1', TRUE, NULL, 3, 10
  );
  IF COALESCE((v_res->>'duplicate')::boolean, TRUE) IS NOT FALSE OR COALESCE((v_res->>'enqueued')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected fresh live enqueue, got %', v_res;
  END IF;
  v_ev_live := (v_res->>'inbound_event_id')::uuid;
  v_job_live := (v_res->>'job_id')::uuid;

  -- Duplicate replay increments duplicate_count and suppresses second queue row
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a_live, 'instagram', 'live', 'comment',
    'live-a-' || v_run, 'evt-live-1-' || v_run, 'live:' || v_conn_a_live || ':comment:evt-live-1-' || v_run,
    '{"text":"pricing please"}'::jsonb, '{"kind":"comment","hasMediaId":true}'::jsonb,
    TRUE, now(), 'corr-live-dup', TRUE, NULL, 3, 100
  );
  IF COALESCE((v_res->>'duplicate')::boolean, FALSE) IS NOT TRUE
     OR COALESCE((v_res->>'duplicate_count')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'Duplicate replay must increment duplicate_count=1 and avoid re-enqueue: %', v_res;
  END IF;

  -- Ignored unknown_account event stores empty payload & ZERO queue jobs
  v_res := public.instadm_enqueue_inbound_event_v2(
    NULL, NULL, 'instagram', 'live', 'message',
    'unknown-ext-' || v_run, 'evt-unk-' || v_run, 'live:unknown:message:evt-unk-' || v_run,
    '{"secret":"must_be_scrubbed"}'::jsonb, '{"kind":"message","reason":"unknown_account"}'::jsonb,
    TRUE, now(), 'corr-unk', FALSE, 'unknown_account', 5, 100
  );
  IF COALESCE((v_res->>'enqueued')::boolean, TRUE) IS NOT FALSE OR (v_res->>'status') <> 'ignored' THEN
    RAISE EXCEPTION 'Unknown account diagnostic should persist status=ignored with enqueued=false: %', v_res;
  END IF;
  IF (SELECT payload FROM public.instadm_inbound_events WHERE id = (v_res->>'inbound_event_id')::uuid) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'Unknown account event must scrub raw payload to {}';
  END IF;

  -- Enqueue two sandbox events in WS A and one in WS B (priorities 20, 30, 40 for deterministic ordering)
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'postback',
    'sbx-a-' || v_run, 'evt-sbx-1-' || v_run, 'sbx:' || v_conn_a_sbx || ':postback:evt-sbx-1-' || v_run,
    '{"kind":"postback","payload":"GET_GUIDE"}'::jsonb, '{"kind":"postback"}'::jsonb,
    TRUE, now(), 'corr-sbx-1', TRUE, NULL, 2, 20
  );
  v_ev_sbx1 := (v_res->>'inbound_event_id')::uuid;
  v_job_sbx1 := (v_res->>'job_id')::uuid;

  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'story_reply',
    'sbx-a-' || v_run, 'evt-sbx-2-' || v_run, 'sbx:' || v_conn_a_sbx || ':story_reply:evt-sbx-2-' || v_run,
    '{"kind":"story_reply","text":"info"}'::jsonb, '{"kind":"story_reply"}'::jsonb,
    TRUE, now(), 'corr-sbx-2', TRUE, NULL, 2, 30
  );
  v_ev_sbx2 := (v_res->>'inbound_event_id')::uuid;
  v_job_sbx2 := (v_res->>'job_id')::uuid;

  PERFORM public.instadm_enqueue_inbound_event_v2(
    v_ws_b, v_conn_b_sbx, 'instagram', 'sandbox', 'message',
    'sbx-b-' || v_run, 'evt-b-1-' || v_run, 'sbx:' || v_conn_b_sbx || ':message:evt-b-1-' || v_run,
    '{"kind":"message","text":"ws_b_secret"}'::jsonb, '{"kind":"message"}'::jsonb,
    TRUE, now(), 'corr-b-1', TRUE, NULL, 5, 40
  );

  -- Check connection counters updated accurately
  SELECT count(*) INTO v_cnt
    FROM public.instagram_connections
   WHERE id = v_conn_a_live
     AND webhook_events_received = 1
     AND webhook_events_enqueued = 1
     AND webhook_duplicates_suppressed = 1;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Expected connection telemetry counters to reflect 1 received, 1 enqueued, 1 duplicate suppressed';
  END IF;

  -- 2e. Claim v2 sets event status='processing', returns event payload & correlation_id, enforces SKIP LOCKED
  SELECT * INTO v_claim1 FROM public.instadm_claim_inbound_jobs_v2('wkr-p5-1', 1, 60, 'host-a') LIMIT 1;
  SELECT * INTO v_claim2 FROM public.instadm_claim_inbound_jobs_v2('wkr-p5-2', 1, 60, 'host-b') LIMIT 1;
  IF v_claim1.id IS NULL OR v_claim2.id IS NULL OR v_claim1.id = v_claim2.id THEN
    RAISE EXCEPTION 'Concurrent claim v2 workers failed to partition distinct jobs';
  END IF;
  IF (SELECT status FROM public.instadm_inbound_events WHERE id = v_claim1.inbound_event_id) <> 'processing' THEN
    RAISE EXCEPTION 'Claim v2 must set inbound event status=processing';
  END IF;

  -- Lease renewal succeeds with active fence and rejects wrong fence
  v_res := public.instadm_renew_inbound_lease(v_claim1.id, 'wkr-p5-1', v_claim1.lease_token, v_claim1.fence_token, 120);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Active lease renewal failed: %', v_res;
  END IF;
  v_res := public.instadm_renew_inbound_lease(v_claim1.id, 'wkr-p5-1', v_claim1.lease_token, v_claim1.fence_token + 99, 120);
  IF (v_res->>'code') <> 'LEASE_FENCE_LOST' THEN
    RAISE EXCEPTION 'Stale fence renewal must fail with LEASE_FENCE_LOST, got %', v_res;
  END IF;

  -- Retryable fail transitions event back to queued; permanent fail dead-letters & sets event failed
  v_res := public.instadm_fail_inbound_job_v2(
    v_claim1.id, 'wkr-p5-1', v_claim1.lease_token, v_claim1.fence_token,
    'TRANSIENT_TIMEOUT', 'retry soon', TRUE, 300
  );
  IF (v_res->>'status') <> 'delayed' OR (v_res->>'dead_lettered')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'Retryable fail should delay job, got %', v_res;
  END IF;
  IF (SELECT status FROM public.instadm_inbound_events WHERE id = v_claim1.inbound_event_id) <> 'queued' THEN
    RAISE EXCEPTION 'Retryable fail should return event status to queued';
  END IF;

  v_res := public.instadm_fail_inbound_job_v2(
    v_claim2.id, 'wkr-p5-2', v_claim2.lease_token, v_claim2.fence_token,
    'PERMANENT_PARSE', 'bad format', FALSE, 10
  );
  IF (v_res->>'status') <> 'dead_letter' OR (v_res->>'dead_lettered')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Non-retryable fail must dead-letter immediately, got %', v_res;
  END IF;
  IF (SELECT status FROM public.instadm_inbound_events WHERE id = v_claim2.inbound_event_id) <> 'failed' THEN
    RAISE EXCEPTION 'Dead-lettered inbound failure must set event status=failed';
  END IF;

  -- Replay dead letter resets error fields & returns event to queued
  v_res := public.instadm_replay_dead_letter_jobs_v2('inbound', ARRAY[v_claim2.id], 10);
  IF COALESCE((v_res->>'replayed')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'Replay dead letter expected 1 replayed, got %', v_res;
  END IF;
  IF (SELECT status FROM public.instadm_inbound_events WHERE id = v_claim2.inbound_event_id) <> 'queued' THEN
    RAISE EXCEPTION 'Dead-letter replay must return event status to queued';
  END IF;

  -- Expired lease reclaim v2: attempt_count >= max_attempts dead-letters
  UPDATE private_integrations.instadm_inbound_queue
     SET status = 'leased',
         lease_owner = 'crashed-worker',
         lease_token = gen_random_uuid(),
         lease_expires_at = clock_timestamp() - interval '15 seconds',
         attempt_count = max_attempts
   WHERE id = v_job_sbx2;

  v_res := public.instadm_reclaim_expired_leases_v2();
  IF COALESCE((v_res->>'dead_lettered_inbound')::integer, 0) < 1 THEN
    RAISE EXCEPTION 'Reclaim v2 must dead-letter exhausted expired lease, got %', v_res;
  END IF;
  IF (SELECT status FROM public.instadm_inbound_events WHERE id = v_ev_sbx2) <> 'failed' THEN
    RAISE EXCEPTION 'Reclaimed exhausted lease must set event status=failed';
  END IF;

  -- Complete replayed job deterministically via v2 (priority=1 claims v_job_sbx1 first)
  SELECT * INTO v_claim1 FROM public.instadm_claim_inbound_jobs_v2('wkr-p5-3', 1, 60, 'host-c') LIMIT 1;
  IF v_claim1.id IS NULL OR v_claim1.id <> v_job_sbx1 THEN
    RAISE EXCEPTION 'Expected wkr-p5-3 to claim replayed priority=1 job %, got %', v_job_sbx1, v_claim1.id;
  END IF;
  v_res := public.instadm_complete_inbound_job_v2(
    v_claim1.id, 'wkr-p5-3', v_claim1.lease_token, v_claim1.fence_token, 'ignored', 'no_matching_rule'
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE
     OR (SELECT status FROM public.instadm_inbound_events WHERE id = v_ev_sbx1) <> 'ignored'
     OR (SELECT ignore_reason FROM public.instadm_inbound_events WHERE id = v_ev_sbx1) <> 'no_matching_rule' THEN
    RAISE EXCEPTION 'Complete v2 failed to mark event ignored with reason: %', v_res;
  END IF;

  -- Clean v_claim2 note: v_claim2 (sbx2 -> failed via reclaim) was already dead-lettered above.
  v_sum := public.instadm_get_workspace_queue_summary(v_ws_a, 'sandbox');
  IF (v_sum->>'workspace_id')::uuid <> v_ws_a
     OR (v_sum->>'provider_mode') <> 'sandbox'
     OR COALESCE((v_sum->'inbound_queue'->>'completed')::integer, 0) < 1
     OR COALESCE((v_sum->'inbound_queue'->>'dead_letter')::integer, 0) < 1 THEN
    RAISE EXCEPTION 'Workspace queue summary returned wrong counts: %', v_sum;
  END IF;

  -- Retention cleanup: delete expired unleased events while protecting active leased events
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'comment',
    'sbx-a-' || v_run, 'evt-ret-exp-' || v_run, 'sbx:ret-exp:' || v_run,
    '{}'::jsonb, '{}'::jsonb, TRUE, now(), 'corr-ret-1', TRUE, NULL, 5, 100
  );
  v_ev_expired := (v_res->>'inbound_event_id')::uuid;
  UPDATE public.instadm_inbound_events SET retention_expires_at = clock_timestamp() - interval '1 hour' WHERE id = v_ev_expired;

  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'comment',
    'sbx-a-' || v_run, 'evt-ret-leased-' || v_run, 'sbx:ret-leased:' || v_run,
    '{}'::jsonb, '{}'::jsonb, TRUE, now(), 'corr-ret-2', TRUE, NULL, 5, 100
  );
  v_ev_leased_expired := (v_res->>'inbound_event_id')::uuid;
  UPDATE public.instadm_inbound_events SET retention_expires_at = clock_timestamp() - interval '1 hour' WHERE id = v_ev_leased_expired;
  UPDATE private_integrations.instadm_inbound_queue SET status = 'leased', lease_expires_at = clock_timestamp() + interval '1 hour'
   WHERE inbound_event_id = v_ev_leased_expired;

  v_res := public.instadm_purge_expired_inbound_events(100);
  IF COALESCE((v_res->>'deleted_events')::integer, 0) < 1 THEN
    RAISE EXCEPTION 'Expected purge of expired unleased event: %', v_res;
  END IF;
  IF EXISTS (SELECT 1 FROM public.instadm_inbound_events WHERE id = v_ev_expired) THEN
    RAISE EXCEPTION 'Expired unleased event should have been deleted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.instadm_inbound_events WHERE id = v_ev_leased_expired) THEN
    RAISE EXCEPTION 'Expired event currently leased by active worker must NOT be deleted mid-lease';
  END IF;
END
$functional_phase5$;

-- =============================================================================
-- 3. AUTHENTICATED TENANT ISOLATION & COLUMN-LEVEL PAYLOAD DENIAL CHECKS
-- =============================================================================
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.i5.owner_a'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.i5.owner_a'), 'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $rls_phase5_a$
DECLARE
  v_ws_a UUID := current_setting('biolio.i5.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i5.ws_b')::uuid;
  v_denied BOOLEAN;
  v_sanitized_cnt INTEGER;
BEGIN
  -- Owner A can read non-raw sanitized columns for Workspace A
  SELECT count(*) INTO v_sanitized_cnt
    FROM (
      SELECT id, event_kind, status, correlation_id, duplicate_count, ignore_reason, payload_summary
        FROM public.instadm_inbound_events
       WHERE workspace_id = v_ws_a
    ) t;
  IF v_sanitized_cnt < 2 THEN
    RAISE EXCEPTION 'Owner A must see sanitized inbound events for Workspace A, saw %', v_sanitized_cnt;
  END IF;

  -- Owner A sees 0 rows from Workspace B and 0 NULL-workspace unknown-account rows
  SELECT count(*) INTO v_sanitized_cnt
    FROM (
      SELECT id FROM public.instadm_inbound_events
       WHERE workspace_id IS DISTINCT FROM v_ws_a
    ) o;
  IF v_sanitized_cnt <> 0 THEN
    RAISE EXCEPTION 'Owner A must NOT see Workspace B or NULL-workspace rows, saw %', v_sanitized_cnt;
  END IF;

  -- Selecting raw payload column as authenticated must fail with insufficient_privilege
  v_denied := FALSE;
  BEGIN
    PERFORM payload FROM public.instadm_inbound_events LIMIT 1;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated role MUST fail closed when selecting instadm_inbound_events.payload';
  END IF;

  -- Calling Phase 5 queue summary RPC as authenticated must fail
  v_denied := FALSE;
  BEGIN
    PERFORM public.instadm_get_workspace_queue_summary(v_ws_a, 'sandbox');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated role must NOT call instadm_get_workspace_queue_summary';
  END IF;
END
$rls_phase5_a$;

RESET ROLE;

SELECT 'instadm_phase5_webhooks_and_queues_passed' AS result;

ROLLBACK;
