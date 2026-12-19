-- =============================================================================
-- BIOLIO INSTADM PHASE 10 FINAL REMEDIATION (STEP 1) —
-- MANUAL MESSAGE EXPORT RPC & PRIVACY RETENTION LIFECYCLE
-- File: supabase/tests/instadm_phase10r_export_privacy.sql
-- =============================================================================

BEGIN;

SELECT set_config('test.p10r_exp_stamp', pg_catalog.replace(pg_catalog.gen_random_uuid()::TEXT, '-', ''), true);

DO $$
DECLARE
  v_stamp TEXT := current_setting('test.p10r_exp_stamp', true);
  v_owner_a UUID := pg_catalog.gen_random_uuid();
  v_owner_b UUID := pg_catalog.gen_random_uuid();
  v_ws_a UUID := pg_catalog.gen_random_uuid();
  v_ws_b UUID := pg_catalog.gen_random_uuid();
  v_ws_closed UUID := pg_catalog.gen_random_uuid();
  v_conn_a UUID := pg_catalog.gen_random_uuid();
  v_conn_b UUID := pg_catalog.gen_random_uuid();
  v_conn_closed UUID := pg_catalog.gen_random_uuid();
  v_res JSONB;
  v_row JSONB;
  v_id_closed_sent UUID := pg_catalog.gen_random_uuid();
  v_id_closed_unknown UUID := pg_catalog.gen_random_uuid();
  v_id_old_sent UUID := pg_catalog.gen_random_uuid();
  v_id_old_unknown UUID := pg_catalog.gen_random_uuid();
  v_id_old_sending UUID := pg_catalog.gen_random_uuid();
  v_digest TEXT := pg_catalog.repeat('c', 64);
  v_text TEXT;
  v_cnt INTEGER;
BEGIN
  IF has_function_privilege('anon', 'public.instadm_export_manual_message_sends(uuid,integer,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.instadm_export_manual_message_sends(uuid,integer,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon/authenticated must not execute instadm_export_manual_message_sends';
  END IF;

  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10rexp_a_' || v_stamp || '@example.test', 'x', NOW(), NOW(), NOW()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10rexp_b_' || v_stamp || '@example.test', 'x', NOW(), NOW(), NOW());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'p10rexp_a_' || v_stamp || '@example.test', 'Exp Owner A', 'active'),
    (v_owner_b, 'p10rexp_b_' || v_stamp || '@example.test', 'Exp Owner B', 'active')
  ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, account_status = 'active';

  INSERT INTO public.workspaces (id, owner_id, name, slug, workspace_kind, status, intended_modules)
  VALUES
    (v_ws_a, v_owner_a, 'P10R Exp A', 'p10ea-' || pg_catalog.substr(v_stamp, 1, 10), 'team', 'active', ARRAY['instagram_automation']),
    (v_ws_b, v_owner_b, 'P10R Exp B', 'p10eb-' || pg_catalog.substr(v_stamp, 1, 10), 'team', 'active', ARRAY['instagram_automation']),
    (v_ws_closed, v_owner_a, 'P10R Closed', 'p10ec-' || pg_catalog.substr(v_stamp, 1, 10), 'team', 'closed_anonymized', ARRAY['instagram_automation']);

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES
    (v_ws_a, v_owner_a, 'owner', 'active'),
    (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.instagram_connections (id, workspace_id, ig_user_id, ig_username, provider_mode, login_product, channel_type, status, is_paused)
  VALUES
    (v_conn_a, v_ws_a, 'sbx_p10re_a_' || v_stamp, 'p10re_a', 'sandbox', 'sandbox', 'instagram', 'connected', false),
    (v_conn_b, v_ws_b, 'sbx_p10re_b_' || v_stamp, 'p10re_b', 'sandbox', 'sandbox', 'instagram', 'connected', false),
    (v_conn_closed, v_ws_closed, 'sbx_p10re_c_' || v_stamp, 'p10re_c', 'sandbox', 'sandbox', 'instagram', 'disconnected', true);

  -- Seed workspace A (3 rows) and workspace B (1 row) to test isolation + secret redaction + pagination
  INSERT INTO private_integrations.instadm_manual_message_sends (
    workspace_id, connection_id, actor_user_id, provider_mode, conversation_id, recipient_external_id,
    idempotency_key, request_digest, message_text, status, provider_message_id, error_summary, sent_at, created_at, updated_at
  )
  SELECT
    v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'conv_a_' || g, 'secret_recip_' || g,
    'secret_idem_key_' || g, v_digest, 'Msg A ' || g, 'sent', 'pm_a_' || g, 'secret_err_' || g,
    NOW(), NOW() - (g || ' seconds')::INTERVAL, NOW()
  FROM generate_series(1, 3) AS g;

  INSERT INTO private_integrations.instadm_manual_message_sends (
    workspace_id, connection_id, actor_user_id, provider_mode, conversation_id, recipient_external_id,
    idempotency_key, request_digest, message_text, status, created_at, updated_at
  )
  VALUES (
    v_ws_b, v_conn_b, v_owner_b, 'sandbox', 'conv_b_1', 'recip_b_1',
    'idem_b_key_0001', v_digest, 'Workspace B private msg', 'sent', NOW(), NOW()
  );

  -- Export workspace A with page size 2 -> total_count=3, page 1 has 2 rows, page 2 has 1 row, zero secrets
  v_res := public.instadm_export_manual_message_sends(v_ws_a, 2, 0);
  IF (v_res->>'ok')::boolean IS NOT TRUE OR (v_res->>'total_count')::int <> 3 OR jsonb_array_length(v_res->'rows') <> 2 THEN
    RAISE EXCEPTION 'Unexpected export page 1: %', v_res;
  END IF;
  v_row := v_res->'rows'->0;
  IF v_row ? 'idempotency_key' OR v_row ? 'request_digest' OR v_row ? 'recipient_external_id' OR v_row ? 'error_summary' THEN
    RAISE EXCEPTION 'Secret/internal field leaked in manual message export: %', v_row;
  END IF;

  v_res := public.instadm_export_manual_message_sends(v_ws_a, 2, 2);
  IF (v_res->>'total_count')::int <> 3 OR jsonb_array_length(v_res->'rows') <> 1 THEN
    RAISE EXCEPTION 'Unexpected export page 2: %', v_res;
  END IF;

  -- Retention tests: closed workspace (>30d) + expired terminal (>90d) while preserving sending & outcome_unknown
  INSERT INTO private_integrations.instadm_manual_message_sends (
    id, workspace_id, connection_id, actor_user_id, provider_mode, conversation_id, recipient_external_id,
    idempotency_key, request_digest, message_text, status, error_summary, updated_at, created_at
  )
  VALUES
    (v_id_closed_sent, v_ws_closed, v_conn_closed, v_owner_a, 'sandbox', 'c1', 'r1', 'cl_sent_0001', v_digest, 'Private closed DM', 'sent', 'detail', NOW() - INTERVAL '40 days', NOW() - INTERVAL '40 days'),
    (v_id_closed_unknown, v_ws_closed, v_conn_closed, v_owner_a, 'sandbox', 'c2', 'r2', 'cl_unkn_0001', v_digest, 'Preserve unknown', 'outcome_unknown', 'timeout', NOW() - INTERVAL '40 days', NOW() - INTERVAL '40 days'),
    (v_id_old_sent, v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'c3', 'r3', 'old_sent_0001', v_digest, 'Old terminal DM', 'sent', NULL, NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days'),
    (v_id_old_unknown, v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'c4', 'r4', 'old_unkn_0001', v_digest, 'Old unknown DM', 'outcome_unknown', 'timeout', NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days'),
    (v_id_old_sending, v_ws_a, v_conn_a, v_owner_a, 'sandbox', 'c5', 'r5', 'old_send_0001', v_digest, 'Old sending DM', 'sending', NULL, NOW() - INTERVAL '100 days', NOW() - INTERVAL '100 days');

  v_res := public.instadm_run_privacy_retention_cleanup(500);
  IF (v_res->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Retention cleanup failed: %', v_res;
  END IF;

  SELECT message_text INTO v_text FROM private_integrations.instadm_manual_message_sends WHERE id = v_id_closed_sent;
  IF v_text IS DISTINCT FROM '[redacted]' THEN
    RAISE EXCEPTION 'Expected closed-workspace terminal manual DM to be redacted, got %', v_text;
  END IF;

  SELECT message_text INTO v_text FROM private_integrations.instadm_manual_message_sends WHERE id = v_id_closed_unknown;
  IF v_text IS DISTINCT FROM 'Preserve unknown' THEN
    RAISE EXCEPTION 'Closed-workspace outcome_unknown manual DM must be preserved, got %', v_text;
  END IF;

  SELECT pg_catalog.count(*)::int INTO v_cnt FROM private_integrations.instadm_manual_message_sends WHERE id = v_id_old_sent;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Expected >90d terminal manual DM to be deleted';
  END IF;

  SELECT pg_catalog.count(*)::int INTO v_cnt FROM private_integrations.instadm_manual_message_sends WHERE id IN (v_id_old_unknown, v_id_old_sending);
  IF v_cnt <> 2 THEN
    RAISE EXCEPTION 'Expected old outcome_unknown and sending manual DMs to be preserved, got %', v_cnt;
  END IF;
END;
$$;

SELECT 'instadm_phase10r_export_privacy_passed' AS result;

ROLLBACK;
