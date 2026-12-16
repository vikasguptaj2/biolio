-- =============================================================================
-- BIOLIO INSTADM PHASE 4 — INSTAGRAM ACCOUNTS, CREDENTIALS, SANDBOX & COMPLIANCE
-- File: supabase/tests/instadm_phase4_accounts.sql
--
-- Safe transactional SQL verification test: wraps all mutations in BEGIN ... ROLLBACK.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i4.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i4.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i4.owner_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i4.member_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i4.ws_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i4.ws_b', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC PRIVILEGE, RLS & INDEX INVARIANTS
-- =============================================================================
DO $static_phase4$
DECLARE
  v_fn TEXT;
  v_unindexed INTEGER;
  v_unindexed_detail TEXT;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[
    'public.instadm_issue_oauth_nonce_v2(text,uuid,uuid,text,text,text,uuid,integer)',
    'public.instadm_consume_oauth_nonce(text,uuid,uuid,text)',
    'public.instadm_upsert_instagram_connection(uuid,uuid,text,text,text,text,text,text,text,text,text[],timestamptz,boolean,text,jsonb,jsonb,text,text,integer,uuid,integer)',
    'public.instadm_get_instagram_credentials(uuid)',
    'public.instadm_rotate_instagram_credentials(uuid,integer,text,text,integer,timestamptz,boolean)',
    'public.instadm_disconnect_instagram_connection(uuid,uuid,uuid,text)',
    'public.instadm_record_webhook_status(text,boolean,boolean)',
    'public.instadm_process_meta_data_deletion(text,text,text)',
    'public.instadm_process_meta_deauthorize(text)',
    'public.instadm_sandbox_record_message(uuid,uuid,text,text,text,text,text,text,text,text,jsonb,text,jsonb)',
    'public.instadm_update_connection_diagnostics(uuid,uuid,uuid,public.ig_connection_status,boolean,boolean,text,text,text,text,boolean,jsonb,text,text,text,text,text)'
  ] LOOP
    IF to_regprocedure(v_fn) IS NULL THEN
      RAISE EXCEPTION 'Missing Phase 4 RPC: %', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 4 RPC % must not grant EXECUTE to anon or authenticated', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 4 RPC % must grant EXECUTE to service_role', v_fn;
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'instadm_sandbox_messages' AND rowsecurity = TRUE
  ) OR has_table_privilege('anon', 'public.instadm_sandbox_messages', 'SELECT')
     OR has_table_privilege('authenticated', 'public.instadm_sandbox_messages', 'INSERT') THEN
    RAISE EXCEPTION 'public.instadm_sandbox_messages failed RLS/privilege check';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'instadm_data_deletion_requests' AND rowsecurity = TRUE
  ) OR has_table_privilege('anon', 'public.instadm_data_deletion_requests', 'SELECT')
     OR has_table_privilege('authenticated', 'public.instadm_data_deletion_requests', 'INSERT') THEN
    RAISE EXCEPTION 'public.instadm_data_deletion_requests failed RLS/privilege check';
  END IF;

  SELECT
    count(*),
    string_agg(format('%I.%I.%I', n.nspname, cl.relname, c.conname), '; ')
  INTO v_unindexed, v_unindexed_detail
  FROM pg_constraint c
  JOIN pg_class cl ON cl.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = cl.relnamespace
  WHERE c.contype = 'f'
    AND (
      (n.nspname = 'public' AND cl.relname IN ('instadm_sandbox_messages', 'instadm_data_deletion_requests'))
      OR (n.nspname = 'private_integrations' AND cl.relname IN ('oauth_nonces', 'instagram_credentials'))
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indrelid = c.conrelid
         AND i.indisvalid
         AND i.indisready
         AND i.indnkeyatts >= array_length(c.conkey, 1)
         AND (
           SELECT array_agg(k ORDER BY ord)
             FROM unnest(i.indkey) WITH ORDINALITY AS idxcol(k, ord)
            WHERE ord <= array_length(c.conkey, 1) AND ord <= i.indnkeyatts
         ) = (
           SELECT array_agg(attnum ORDER BY ord)
             FROM unnest(c.conkey) WITH ORDINALITY AS fkcol(attnum, ord)
         )
    );

  IF v_unindexed > 0 THEN
    RAISE EXCEPTION 'Found % unindexed Phase 4 foreign keys: %', v_unindexed, v_unindexed_detail;
  END IF;
END;
$static_phase4$;

-- =============================================================================
-- 2. FUNCTIONAL LIFECYCLE: MULTI-ACCOUNT, CONFLICT, RECONNECT, ROTATION, SANDBOX
-- =============================================================================
DO $functional_phase4$
DECLARE
  v_run TEXT := current_setting('biolio.i4.run_id');
  v_owner_a UUID := current_setting('biolio.i4.owner_a')::uuid;
  v_owner_b UUID := current_setting('biolio.i4.owner_b')::uuid;
  v_member_a UUID := current_setting('biolio.i4.member_a')::uuid;
  v_ws_a UUID := current_setting('biolio.i4.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i4.ws_b')::uuid;

  v_res JSONB;
  v_conn_live_1 UUID;
  v_conn_sbx_1 UUID;
  v_conn_sbx_2 UUID;
  v_conn_ws_b UUID;
  v_cred JSONB;
  v_nonce_hash TEXT := repeat('c', 64);
  v_rule_id UUID;
BEGIN
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i4-a-' || v_run || '@test.invalid', 'x', now(), now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i4-b-' || v_run || '@test.invalid', 'x', now(), now(), now()),
    (v_member_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i4-m-' || v_run || '@test.invalid', 'x', now(), now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i4-a-' || v_run || '@test.invalid', 'P4 Owner A', 'active'),
    (v_owner_b, 'i4-b-' || v_run || '@test.invalid', 'P4 Owner B', 'active'),
    (v_member_a, 'i4-m-' || v_run || '@test.invalid', 'P4 Member A', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status, workspace_kind, intended_modules)
  VALUES
    (v_ws_a, 'P4 Studio A', v_owner_a, 'i4a-' || substr(v_run, 1, 12), 'active', 'team', ARRAY['instagram_automation']),
    (v_ws_b, 'P4 Studio B', v_owner_b, 'i4b-' || substr(v_run, 1, 12), 'active', 'team', ARRAY['instagram_automation']);

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES
    (v_ws_a, v_owner_a, 'owner', 'active'),
    (v_ws_a, v_member_a, 'editor', 'active'),
    (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);
  PERFORM public.project_workspace_entitlements(v_ws_b);

  -- Member role (editor) must be rejected from channel connect RPC
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_a, v_member_a, 'instagram', 'sandbox', 'sandbox',
    'sbx-forbidden-' || v_run, 'sandbox_denied', 'Denied', 'CREATOR', NULL,
    ARRAY['instagram_business_basic'], now() + interval '60 days', TRUE, NULL,
    '{"commentTriggers":true}'::jsonb, '{}'::jsonb,
    'v1.k1.cipher_payload_test_value', 'k1', 1, NULL, 750
  );
  IF (v_res->>'code') <> 'FORBIDDEN' THEN
    RAISE EXCEPTION 'Editor role must be rejected by instadm_upsert_instagram_connection, got %', v_res;
  END IF;

  -- Owner A connects live account + 2 sandbox accounts
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_a, v_owner_a, 'instagram', 'live', 'instagram_login',
    'ig-live-1-' || v_run, 'creator_live_1', 'Live Creator', 'BUSINESS', NULL,
    ARRAY['instagram_business_basic','instagram_business_manage_messages','instagram_business_manage_comments'],
    now() + interval '60 days', TRUE, NULL,
    '{"commentTriggers":true}'::jsonb, '{"lastCheckStatus":"valid"}'::jsonb,
    'v1.k1.live_cipher_v1', 'k1', 1, NULL, 750
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Live connect failed: %', v_res;
  END IF;
  v_conn_live_1 := (v_res->'connection'->>'id')::uuid;

  v_res := public.instadm_upsert_instagram_connection(
    v_ws_a, v_owner_a, 'instagram', 'sandbox', 'sandbox',
    'ig-sbx-1-' || v_run, 'sandbox_one', 'Sandbox One', 'CREATOR', NULL,
    ARRAY['instagram_business_basic','instagram_business_manage_messages','instagram_business_manage_comments'],
    now() + interval '60 days', TRUE, NULL,
    '{"commentTriggers":true}'::jsonb, '{"sandbox":true}'::jsonb,
    'v1.k1.sbx_cipher_1', 'k1', 1, NULL, 750
  );
  v_conn_sbx_1 := (v_res->'connection'->>'id')::uuid;

  v_res := public.instadm_upsert_instagram_connection(
    v_ws_a, v_owner_a, 'instagram', 'sandbox', 'sandbox',
    'ig-sbx-2-' || v_run, 'sandbox_two', 'Sandbox Two', 'BUSINESS', NULL,
    ARRAY['instagram_business_basic','instagram_business_manage_messages','instagram_business_manage_comments'],
    now() + interval '60 days', TRUE, NULL,
    '{"commentTriggers":true}'::jsonb, '{"sandbox":true}'::jsonb,
    'v1.k1.sbx_cipher_2', 'k1', 1, NULL, 750
  );
  v_conn_sbx_2 := (v_res->'connection'->>'id')::uuid;

  IF (SELECT count(*) FROM public.instagram_connections WHERE workspace_id = v_ws_a AND disconnected_at IS NULL) <> 3 THEN
    RAISE EXCEPTION 'Workspace A should hold 3 active connections';
  END IF;

  -- Owner B attempting to connect active live ig_user_id must fail with CHANNEL_IN_OTHER_WORKSPACE
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_b, v_owner_b, 'instagram', 'live', 'instagram_login',
    'ig-live-1-' || v_run, 'hijack_attempt', 'Hijack', 'CREATOR', NULL,
    ARRAY['instagram_business_basic'], now() + interval '60 days', TRUE, NULL,
    '{}'::jsonb, '{}'::jsonb, 'v1.k1.bad', 'k1', 1, NULL, 750
  );
  IF (v_res->>'code') <> 'CHANNEL_IN_OTHER_WORKSPACE' OR (v_res->>'status')::integer <> 409 THEN
    RAISE EXCEPTION 'Expected 409 CHANNEL_IN_OTHER_WORKSPACE, got %', v_res;
  END IF;

  -- OAuth nonce v2 bound to target connection for reconnect
  v_res := public.instadm_issue_oauth_nonce_v2(
    v_nonce_hash, v_ws_a, v_owner_a, 'instagram', 'instagram_login', '/dashboard/automation/accounts', v_conn_live_1, 600
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Failed to issue v2 oauth nonce: %', v_res;
  END IF;
  v_res := public.instadm_consume_oauth_nonce(v_nonce_hash, v_ws_a, v_owner_a, 'instagram');
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE
     OR (v_res->>'target_connection_id')::uuid <> v_conn_live_1 THEN
    RAISE EXCEPTION 'v2 nonce consume must return matching target_connection_id, got %', v_res;
  END IF;

  -- Reconnect mismatch against v_conn_live_1 must fail
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_a, v_owner_a, 'instagram', 'live', 'instagram_login',
    'ig-live-different-' || v_run, 'different_acct', 'Different', 'CREATOR', NULL,
    ARRAY['instagram_business_basic'], now() + interval '60 days', TRUE, NULL,
    '{}'::jsonb, '{}'::jsonb, 'v1.k1.other', 'k1', 1, v_conn_live_1, 750
  );
  IF (v_res->>'code') <> 'RECONNECT_ACCOUNT_MISMATCH' THEN
    RAISE EXCEPTION 'Expected RECONNECT_ACCOUNT_MISMATCH, got %', v_res;
  END IF;

  -- Matching reconnect bumps token_version = 2 and writes channel.reconnected
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_a, v_owner_a, 'instagram', 'live', 'instagram_login',
    'ig-live-1-' || v_run, 'creator_live_renamed', 'Live Creator Updated', 'BUSINESS', NULL,
    ARRAY['instagram_business_basic','instagram_business_manage_messages','instagram_business_manage_comments'],
    now() + interval '60 days', TRUE, NULL,
    '{}'::jsonb, '{}'::jsonb, 'v1.k2.live_cipher_v2', 'k2', 2, v_conn_live_1, 750
  );
  IF (v_res->>'action') <> 'channel.reconnected' OR (v_res->'connection'->>'token_version')::integer <> 2 THEN
    RAISE EXCEPTION 'Expected channel.reconnected with token_version=2, got %', v_res;
  END IF;

  -- Optimistically fenced credential rotation
  v_cred := public.instadm_get_instagram_credentials(v_conn_live_1);
  IF (v_cred->>'credentials_ciphertext') <> 'v1.k2.live_cipher_v2' OR (v_cred->>'token_version')::integer <> 2 THEN
    RAISE EXCEPTION 'Unexpected credential snapshot: %', v_cred;
  END IF;

  -- Stale version fails closed
  v_res := public.instadm_rotate_instagram_credentials(
    v_conn_live_1, 1, 'v1.k2.stale', 'k2', 2, now() + interval '60 days', TRUE
  );
  IF (v_res->>'code') <> 'VERSION_CONFLICT' THEN
    RAISE EXCEPTION 'Stale token_version rotation must fail with VERSION_CONFLICT, got %', v_res;
  END IF;

  -- Current version succeeds and bumps token_version = 3
  v_res := public.instadm_rotate_instagram_credentials(
    v_conn_live_1, 2, 'v1.k2.refreshed_v3', 'k2', 2, now() + interval '60 days', TRUE
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE OR (v_res->>'token_version')::integer <> 3 THEN
    RAISE EXCEPTION 'Valid token rotation failed: %', v_res;
  END IF;

  -- Diagnostics + sandbox rule + disconnect pauses active rules
  INSERT INTO public.automation_rules (
    workspace_id, instagram_connection_id, name, status, trigger_type, post_scope,
    conversa_match_mode, keywords, private_message_template, response_config, is_enabled, created_by
  ) VALUES (
    v_ws_a, v_conn_sbx_1, 'Sandbox Rule', 'ACTIVE', 'COMMENT', 'ANY',
    'KEYWORDS', ARRAY['guide'], 'Hi', '{"message":{"text":"Hi"}}'::jsonb, TRUE, v_owner_a
  ) RETURNING id INTO v_rule_id;

  v_res := public.instadm_update_connection_diagnostics(
    v_ws_a, v_conn_sbx_1, v_owner_a, NULL, TRUE, NULL, NULL,
    NULL, NULL, NULL, FALSE, '{"checked":"ok"}'::jsonb, NULL, NULL, NULL, NULL, 'channel.paused'
  );
  IF COALESCE((v_res->'connection'->>'is_paused')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Pause diagnostic update failed: %', v_res;
  END IF;

  -- Disconnect sandbox 1: clears credentials & pauses active rules
  v_res := public.instadm_disconnect_instagram_connection(v_ws_a, v_conn_sbx_1, v_owner_a, 'creator_disconnect');
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE OR (v_res->>'paused_rules_count')::integer <> 1 THEN
    RAISE EXCEPTION 'Disconnect should pause 1 rule, got %', v_res;
  END IF;
  IF (SELECT has_credentials FROM jsonb_to_record(public.instadm_get_instagram_credentials(v_conn_sbx_1)) AS x(has_credentials boolean)) IS TRUE THEN
    RAISE EXCEPTION 'Disconnected connection must purge credentials';
  END IF;

  -- Disconnect live 1 in ws_a, then Workspace B can legitimately claim it cleanly while ws_a history remains!
  v_res := public.instadm_disconnect_instagram_connection(v_ws_a, v_conn_live_1, v_owner_a, 'transfer_offboard');
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_b, v_owner_b, 'instagram', 'live', 'instagram_login',
    'ig-live-1-' || v_run, 'creator_live_ws_b', 'Moved Account', 'BUSINESS', NULL,
    ARRAY['instagram_business_basic'], now() + interval '60 days', TRUE, NULL,
    '{}'::jsonb, '{}'::jsonb, 'v1.k2.wsb_cipher', 'k2', 2, NULL, 750
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workspace B should connect ig_user_id after Workspace A disconnected: %', v_res;
  END IF;
  v_conn_ws_b := (v_res->'connection'->>'id')::uuid;

  -- Meta Data Deletion callback revokes ONLY Workspace B active live account, leaving ws_a disconnected history untouched
  v_res := public.instadm_process_meta_data_deletion('DEL-' || v_run, 'ig-live-1-' || v_run, repeat('f', 64));
  IF (v_res->>'connections_revoked')::integer <> 1 THEN
    RAISE EXCEPTION 'Expected 1 revoked connection on Meta deletion callback, got %', v_res;
  END IF;
  IF (SELECT status::text FROM public.instagram_connections WHERE id = v_conn_ws_b) <> 'revoked' THEN
    RAISE EXCEPTION 'Meta deletion must mark live connection revoked';
  END IF;
  IF (SELECT status::text FROM public.instagram_connections WHERE id = v_conn_live_1) <> 'not_connected' THEN
    RAISE EXCEPTION 'Previously disconnected historical connection must stay untouched by foreign Meta deletion';
  END IF;

  -- Reconnect Workspace B cleanly, then verify Meta Deauthorize callback revokes it
  v_res := public.instadm_upsert_instagram_connection(
    v_ws_b, v_owner_b, 'instagram', 'live', 'instagram_login',
    'ig-live-1-' || v_run, 'creator_live_ws_b', 'Reauthorized Account', 'BUSINESS', NULL,
    ARRAY['instagram_business_basic'], now() + interval '60 days', TRUE, NULL,
    '{}'::jsonb, '{}'::jsonb, 'v1.k2.wsb_cipher2', 'k2', 2, NULL, 750
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workspace B should reconnect after prior revoke: %', v_res;
  END IF;
  v_res := public.instadm_process_meta_deauthorize('ig-live-1-' || v_run);
  IF (v_res->>'connections_revoked')::integer <> 1 THEN
    RAISE EXCEPTION 'Expected 1 revoked connection on Meta deauthorize callback, got %', v_res;
  END IF;

  -- Sandbox message recording + webhook telemetry
  v_res := public.instadm_sandbox_record_message(
    v_ws_a, v_conn_sbx_2, 'outbound', 'private_reply', 'sbx-user-1', 'follower_test',
    'cmt-1', 'media-1', 'conv-1', 'Welcome to Biolio Sandbox', '[]'::jsonb, NULL, '{}'::jsonb
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Sandbox message recording failed: %', v_res;
  END IF;

  PERFORM public.instadm_record_webhook_status('instagram', TRUE, FALSE);
  IF (SELECT verified_at FROM public.instadm_webhook_status WHERE channel_type = 'instagram') IS NULL THEN
    RAISE EXCEPTION 'instadm_record_webhook_status must record verified_at';
  END IF;
END;
$functional_phase4$;

-- =============================================================================
-- 3. RLS TENANT ISOLATION FOR SANDBOX MESSAGES & DATA DELETION REQUESTS
-- =============================================================================
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.i4.owner_b'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.i4.owner_b'), 'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $rls_phase4$
DECLARE
  v_ws_a UUID := current_setting('biolio.i4.ws_a')::uuid;
  v_denied BOOLEAN := FALSE;
BEGIN
  IF (SELECT count(*) FROM public.instadm_sandbox_messages WHERE workspace_id = v_ws_a) <> 0 THEN
    RAISE EXCEPTION 'Owner B leaked access to Owner A sandbox messages';
  END IF;

  BEGIN
    PERFORM count(*) FROM public.instadm_data_deletion_requests;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated non-admin must not query instadm_data_deletion_requests directly';
  END IF;
END;
$rls_phase4$;

RESET ROLE;

SELECT 'instadm_phase4_accounts_passed' AS result;

ROLLBACK;
