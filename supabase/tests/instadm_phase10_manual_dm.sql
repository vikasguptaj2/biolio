-- =============================================================================
-- BIOLIO INSTADM PHASE 10.2 SQL FIXTURE — MANUAL DM IDEMPOTENCY & SAFETY
-- File: supabase/tests/instadm_phase10_manual_dm.sql
-- =============================================================================

BEGIN;

SELECT set_config('test.p10_stamp', pg_catalog.replace(pg_catalog.gen_random_uuid()::TEXT, '-', ''), true);

DO $$
DECLARE
  v_stamp TEXT := current_setting('test.p10_stamp', true);
  v_owner_a UUID := pg_catalog.gen_random_uuid();
  v_owner_b UUID := pg_catalog.gen_random_uuid();
  v_ws_a UUID := pg_catalog.gen_random_uuid();
  v_ws_b UUID := pg_catalog.gen_random_uuid();
  v_conn_a UUID := pg_catalog.gen_random_uuid();
  v_conn_paused UUID := pg_catalog.gen_random_uuid();
  v_digest_1 TEXT := pg_catalog.repeat('a', 64);
  v_digest_2 TEXT := pg_catalog.repeat('b', 64);
  v_res JSONB;
  v_send_id UUID;
  v_audit_cnt INTEGER;
  v_forced_rls BOOLEAN;
  v_rls BOOLEAN;
BEGIN
  -- 1. Verify FORCE RLS and deny_all_client_access on private manual send intents table
  SELECT c.relrowsecurity, c.relforcerowsecurity
    INTO v_rls, v_forced_rls
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'private_integrations'
     AND c.relname = 'instadm_manual_message_sends';

  IF NOT COALESCE(v_rls, false) OR NOT COALESCE(v_forced_rls, false) THEN
    RAISE EXCEPTION 'private_integrations.instadm_manual_message_sends must have ENABLE + FORCE ROW LEVEL SECURITY';
  END IF;

  IF has_table_privilege('anon', 'private_integrations.instadm_manual_message_sends', 'SELECT')
     OR has_table_privilege('authenticated', 'private_integrations.instadm_manual_message_sends', 'SELECT') THEN
    RAISE EXCEPTION 'anon/authenticated must not have privileges on instadm_manual_message_sends';
  END IF;

  IF has_function_privilege('authenticated', 'public.instadm_claim_manual_message_send(uuid,uuid,uuid,text,text,text,text,text,text,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.instadm_finalize_manual_message_send(uuid,uuid,uuid,text,text,integer,text,text,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated must not execute manual DM claim/finalize RPCs';
  END IF;

  -- Provision minimal fixtures matching repo SQL suite conventions
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  )
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10dm_a_' || v_stamp || '@example.test', 'x', NOW(), NOW(), NOW()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10dm_b_' || v_stamp || '@example.test', 'x', NOW(), NOW(), NOW());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'p10dm_a_' || v_stamp || '@example.test', 'Owner A', 'active'),
    (v_owner_b, 'p10dm_b_' || v_stamp || '@example.test', 'Owner B', 'active')
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = EXCLUDED.full_name,
        account_status = 'active';

  INSERT INTO public.workspaces (id, owner_id, name, slug, workspace_kind, status, intended_modules)
  VALUES
    (v_ws_a, v_owner_a, 'P10 DM A', 'p10a-' || pg_catalog.substr(v_stamp, 1, 12), 'team', 'active', ARRAY['instagram_automation']),
    (v_ws_b, v_owner_b, 'P10 DM B', 'p10b-' || pg_catalog.substr(v_stamp, 1, 12), 'team', 'active', ARRAY['instagram_automation']);

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES
    (v_ws_a, v_owner_a, 'owner', 'active'),
    (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.instagram_connections (
    id, workspace_id, ig_user_id, ig_username, provider_mode, login_product, channel_type, status, is_paused
  )
  VALUES
    (v_conn_a, v_ws_a, 'sbx_p10_a_' || v_stamp, 'p10_a', 'sandbox', 'sandbox', 'instagram', 'connected', false),
    (v_conn_paused, v_ws_a, 'sbx_p10_p_' || v_stamp, 'p10_paused', 'sandbox', 'sandbox', 'instagram', 'connected', true);

  -- 2. Cross-workspace connection & paused connection rejections
  v_res := public.instadm_claim_manual_message_send(
    v_ws_b, v_conn_a, v_owner_b, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_cross_ws_1', v_digest_1, 'hello', 30
  );
  IF v_res->>'code' <> 'NOT_FOUND' THEN
    RAISE EXCEPTION 'Expected NOT_FOUND for cross-workspace claim, got %', v_res;
  END IF;

  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_paused, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_paused_1', v_digest_1, 'hello', 30
  );
  IF v_res->>'code' <> 'CHANNEL_PAUSED' THEN
    RAISE EXCEPTION 'Expected CHANNEL_PAUSED, got %', v_res;
  END IF;

  -- 3. Fresh claim -> in-flight duplicate -> digest mismatch
  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_0001', v_digest_1, 'hello world', 45
  );
  IF (v_res->>'ok')::boolean IS NOT TRUE OR v_res->>'action' <> 'dispatch' THEN
    RAISE EXCEPTION 'Expected dispatch, got %', v_res;
  END IF;
  v_send_id := (v_res->'send'->>'id')::UUID;

  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_0001', v_digest_1, 'hello world', 45
  );
  IF v_res->>'action' <> 'in_flight' THEN
    RAISE EXCEPTION 'Expected in_flight on duplicate active lease, got %', v_res;
  END IF;

  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_0001', v_digest_2, 'different payload', 45
  );
  IF v_res->>'code' <> 'IDEMPOTENCY_KEY_REUSED' THEN
    RAISE EXCEPTION 'Expected IDEMPOTENCY_KEY_REUSED, got %', v_res;
  END IF;

  -- 4. Failed unsent -> safe retry increments attempt_count -> sent protects terminal state & writes audit atomically
  v_res := public.instadm_finalize_manual_message_send(
    v_send_id, v_ws_a, v_conn_a, 'failed_unsent', NULL, 429, 'RATE_LIMITED', 'Rate limited', true
  );
  IF v_res->'send'->>'status' <> 'failed_unsent' THEN
    RAISE EXCEPTION 'Expected failed_unsent, got %', v_res;
  END IF;

  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_0001', v_digest_1, 'hello world', 45
  );
  IF v_res->>'action' <> 'dispatch' OR (v_res->'send'->>'attemptCount')::INTEGER <> 2 THEN
    RAISE EXCEPTION 'Expected retry dispatch attemptCount=2, got %', v_res;
  END IF;

  v_res := public.instadm_finalize_manual_message_send(
    v_send_id, v_ws_a, v_conn_a, 'sent', 'sbx_dm_real_01', 200, NULL, NULL, false
  );
  IF v_res->'send'->>'status' <> 'sent' OR v_res->'send'->>'providerMessageId' <> 'sbx_dm_real_01' THEN
    RAISE EXCEPTION 'Expected sent with providerMessageId, got %', v_res;
  END IF;

  -- Attempted regression to failed_unsent must be ignored
  v_res := public.instadm_finalize_manual_message_send(
    v_send_id, v_ws_a, v_conn_a, 'failed_unsent', NULL, 500, 'LATE_FAIL', 'Should not overwrite', true
  );
  IF v_res->'send'->>'status' <> 'sent' OR (v_res->>'alreadyFinalized')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Sent status must remain immutable, got %', v_res;
  END IF;

  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_0001', v_digest_1, 'hello world', 45
  );
  IF v_res->>'action' <> 'replay_sent' OR v_res->'send'->>'providerMessageId' <> 'sbx_dm_real_01' THEN
    RAISE EXCEPTION 'Expected replay_sent, got %', v_res;
  END IF;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_audit_cnt
    FROM public.instadm_audit_logs
   WHERE workspace_id = v_ws_a
     AND action = 'inbox.message_sent'
     AND metadata->>'provider_message_id' = 'sbx_dm_real_01';
  IF v_audit_cnt <> 1 THEN
    RAISE EXCEPTION 'Expected 1 atomic inbox.message_sent audit row, found %', v_audit_cnt;
  END IF;

  -- 5. Sent with missing provider_message_id coerced to outcome_unknown
  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_missing_id', v_digest_1, 'missing id test', 45
  );
  v_send_id := (v_res->'send'->>'id')::UUID;
  v_res := public.instadm_finalize_manual_message_send(
    v_send_id, v_ws_a, v_conn_a, 'sent', '   ', 200, NULL, NULL, false
  );
  IF v_res->'send'->>'status' <> 'outcome_unknown' OR v_res->'send'->>'errorCode' <> 'MISSING_PROVIDER_MESSAGE_ID' THEN
    RAISE EXCEPTION 'Expected forced outcome_unknown for empty providerMessageId, got %', v_res;
  END IF;

  -- 6. Expired in-flight lease transitions to outcome_unknown (never blindly re-sends)
  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_expired', v_digest_1, 'expired lease test', 10
  );
  v_send_id := (v_res->'send'->>'id')::UUID;
  UPDATE private_integrations.instadm_manual_message_sends
     SET lease_expires_at = NOW() - INTERVAL '5 seconds'
   WHERE id = v_send_id;

  v_res := public.instadm_claim_manual_message_send(
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'sbx_conv_1', 'recip_1', 'idem_key_expired', v_digest_1, 'expired lease test', 45
  );
  IF v_res->>'action' <> 'replay_unknown' OR v_res->'send'->>'errorCode' <> 'LEASE_EXPIRED_UNKNOWN' THEN
    RAISE EXCEPTION 'Expected expired lease to become replay_unknown, got %', v_res;
  END IF;
END;
$$;

SELECT 'instadm_phase10_manual_dm_passed' AS result;

ROLLBACK;
