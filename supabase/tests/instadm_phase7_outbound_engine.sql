-- =============================================================================
-- BIOLIO INSTADM PHASE 7 — OUTBOUND RELIABILITY, SEND ATTEMPTS, STATE MACHINE,
-- SAFE RECLAIM, AUDIT RECONCILIATION & IMMUTABLE VERSION LINKS SQL VERIFICATION
-- File: supabase/tests/instadm_phase7_outbound_engine.sql
--
-- Transactional verification inside ROLLBACK-wrapped psql (ON_ERROR_STOP=1).
-- Zero side effects on local Supabase database.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i7.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i7.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i7.owner_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i7.ws_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i7.ws_b', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC SECURITY, FLAGS, LEAST-PRIVILEGE RPCs & NON-PARTIAL FK INDEX CHECKS
-- =============================================================================
DO $static_phase7$
DECLARE
  v_live_flag BOOLEAN;
  v_fn RECORD;
  v_dup_fn RECORD;
  v_tbl RECORD;
  v_unindexed RECORD;
  v_required_priv TEXT;
BEGIN
  -- Live Instagram automation must remain paused by default
  SELECT is_enabled INTO v_live_flag
    FROM public.feature_flags
   WHERE key = 'feature.instagram_automation_enabled';
  IF v_live_flag IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must stay FALSE during pilot';
  END IF;

  -- All Phase 7 RPCs must have exactly 1 unambiguous signature (zero accidental overloads)
  FOR v_dup_fn IN
    SELECT p.proname, pg_catalog.count(*)::INTEGER AS cnt
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'instadm_create_rule_version',
         'instadm_register_tracked_link_click',
         'instadm_acquire_account_rate_slot_v2',
         'instadm_release_account_rate_slot_v2',
         'instadm_claim_outbound_jobs_v4',
         'instadm_plan_delivery_with_actions',
         'instadm_reserve_outbound_dispatch',
         'instadm_mark_dispatch_started',
         'instadm_record_dispatch_outcome',
         'instadm_record_postback_continuation_v2',
         'instadm_reclaim_expired_leases_v3',
         'instadm_operator_reconcile_attempt',
         'instadm_replay_unsent_dead_letter_action',
         'instadm_stop_worker_lease',
         'instadm_get_send_attempts_for_delivery',
         'instadm_get_outbound_diagnostics',
         'instadm_renew_outbound_lease',
         'instadm_enqueue_independent_action_job',
         'instadm_cancel_unsent_action',
         'instadm_get_queue_health'
       )
     GROUP BY p.proname
    HAVING pg_catalog.count(*) <> 1
  LOOP
    RAISE EXCEPTION 'Expected exactly 1 overload for %, found %', v_dup_fn.proname, v_dup_fn.cnt;
  END LOOP;

  -- Verify RLS & zero client privileges on private_integrations Phase 7 tables
  FOREACH v_required_priv IN ARRAY ARRAY[
    'private_integrations.instadm_send_attempts',
    'private_integrations.instadm_operator_recovery_audit',
    'private_integrations.instadm_outbound_queue',
    'private_integrations.instadm_rate_windows'
  ] LOOP
    IF pg_catalog.has_table_privilege('anon', v_required_priv, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', v_required_priv, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', v_required_priv, 'INSERT') THEN
      RAISE EXCEPTION 'SECURITY VIOLATION: client role holds privileges on %', v_required_priv;
    END IF;
  END LOOP;

  -- Verify RLS enabled on public.instadm_rule_version_links & SELECT-only for authenticated
  SELECT * INTO v_tbl
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public' AND c.relname = 'instadm_rule_version_links';
  IF NOT v_tbl.relrowsecurity THEN
    RAISE EXCEPTION 'public.instadm_rule_version_links must enable RLS';
  END IF;
  IF pg_catalog.has_table_privilege('anon', 'public.instadm_rule_version_links', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.instadm_rule_version_links', 'INSERT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.instadm_rule_version_links', 'UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.instadm_rule_version_links', 'DELETE') THEN
    RAISE EXCEPTION 'public.instadm_rule_version_links client write/anon leak';
  END IF;

  -- Every Phase 7 RPC must be strictly service_role-only
  FOR v_fn IN
    SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'instadm_create_rule_version',
         'instadm_register_tracked_link_click',
         'instadm_acquire_account_rate_slot_v2',
         'instadm_release_account_rate_slot_v2',
         'instadm_claim_outbound_jobs_v4',
         'instadm_plan_delivery_with_actions',
         'instadm_reserve_outbound_dispatch',
         'instadm_mark_dispatch_started',
         'instadm_record_dispatch_outcome',
         'instadm_record_postback_continuation_v2',
         'instadm_reclaim_expired_leases_v3',
         'instadm_operator_reconcile_attempt',
         'instadm_replay_unsent_dead_letter_action',
         'instadm_stop_worker_lease',
         'instadm_get_send_attempts_for_delivery',
         'instadm_get_outbound_diagnostics',
         'instadm_renew_outbound_lease',
         'instadm_enqueue_independent_action_job',
         'instadm_cancel_unsent_action',
         'instadm_get_queue_health'
       )
  LOOP
    IF pg_catalog.has_function_privilege('anon', v_fn.sig, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 7 RPC % must NOT be executable by anon/authenticated!', v_fn.sig;
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 7 RPC % missing service_role EXECUTE!', v_fn.sig;
    END IF;
  END LOOP;

  -- Non-partial covering B-tree index check on all Phase 7 foreign keys
  FOR v_unindexed IN
    SELECT n.nspname || '.' || cls.relname AS tbl, con.conname
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cls.relnamespace
     WHERE con.contype = 'f'
       AND (
         (n.nspname = 'public' AND cls.relname IN (
           'instadm_deliveries',
           'instadm_delivery_actions',
           'instadm_rule_version_links',
           'instadm_link_clicks'
         ))
         OR (n.nspname = 'private_integrations' AND cls.relname IN (
           'instadm_outbound_queue',
           'instadm_send_attempts',
           'instadm_rate_windows',
           'instadm_operator_recovery_audit'
         ))
       )
       AND NOT EXISTS (
         SELECT 1
           FROM pg_index ix
          WHERE ix.indrelid = con.conrelid
            AND ix.indisvalid
            AND ix.indpred IS NULL
            AND ix.indnkeyatts >= array_length(con.conkey, 1)
            AND (ix.indkey::int2[])[0:array_length(con.conkey, 1) - 1] = con.conkey::int2[]
       )
  LOOP
    RAISE EXCEPTION 'Missing non-partial covering FK index for %.%', v_unindexed.tbl, v_unindexed.conname;
  END LOOP;
END
$static_phase7$;

-- =============================================================================
-- 2. FUNCTIONAL OUTBOUND ENGINE, ATOMIC GUARDS, DAG, RECLAIM & AUDIT TESTS
-- =============================================================================
DO $functional_phase7$
DECLARE
  v_run TEXT := current_setting('biolio.i7.run_id');
  v_owner_a UUID := current_setting('biolio.i7.owner_a')::uuid;
  v_owner_b UUID := current_setting('biolio.i7.owner_b')::uuid;
  v_ws_a UUID := current_setting('biolio.i7.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i7.ws_b')::uuid;

  v_conn_a UUID;
  v_conn_b UUID;
  v_rule_a UUID;
  v_rule_b UUID;
  v_ver1_id UUID;
  v_ver2_id UUID;
  v_v1_slug TEXT;
  v_ev_id UUID;

  v_res JSONB;
  v_deliv1 UUID;
  v_primary1 UUID;
  v_final1 UUID;
  v_pub1 UUID;
  v_job1 UUID;
  v_claimed RECORD;
  v_resv JSONB;
  v_att1 UUID;
  v_slot1 BIGINT;

  v_deliv2 UUID;
  v_job2 UUID;
  v_att2 UUID;
  v_slot2 BIGINT;

  v_deliv3 UUID;
  v_job3 UUID;
  v_att3 UUID;
  v_slot3 BIGINT;

  v_deliv4 UUID;
  v_job4 UUID;
  v_att4 UUID;

  v_pub_job RECORD;
  v_pb1 RECORD;
  v_pb2 RECORD;
  v_pb_final RECORD;

  v_contact_id UUID;
  v_rejected BOOLEAN;
  v_diag JSONB;
  v_audit_id UUID;
BEGIN
  -- 2a. Provision isolated workspaces & sandbox connections
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i7-a-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i7-b-' || v_run || '@biolio.invalid', 'unused', now(), now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i7-a-' || v_run || '@biolio.invalid', 'I7 Creator A', 'active'),
    (v_owner_b, 'i7-b-' || v_run || '@biolio.invalid', 'I7 Creator B', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES
    (v_ws_a, 'I7 Workspace A', v_owner_a, 'i7a-' || substr(v_run, 1, 14), 'active'),
    (v_ws_b, 'I7 Workspace B', v_owner_b, 'i7b-' || substr(v_run, 1, 14), 'active');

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
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-7a-' || v_run, 'sbx_7a', 'connected', FALSE),
    (v_ws_b, 'instagram', 'sandbox', 'sandbox', 'sbx-7b-' || v_run, 'sbx_7b', 'connected', FALSE);

  SELECT id INTO v_conn_a FROM public.instagram_connections WHERE ig_user_id = 'sbx-7a-' || v_run;
  SELECT id INTO v_conn_b FROM public.instagram_connections WHERE ig_user_id = 'sbx-7b-' || v_run;

  INSERT INTO public.instadm_contacts (
    workspace_id, connection_id, external_user_id, username, display_name, is_follower, interaction_count
  ) VALUES (
    v_ws_a, v_conn_a, 'ig-user-alice-' || v_run, 'alice', 'Alice Creator', FALSE, 1
  ) RETURNING id INTO v_contact_id;

  -- Create Rule A & Rule B + Tracked Link
  INSERT INTO public.automation_rules (
    workspace_id, instagram_connection_id, name, status, is_enabled, priority,
    target_scope, post_scope, trigger_type, match_mode, conversa_match_mode,
    keywords, whole_word, once_per_contact, private_message_template, response_config, created_by
  ) VALUES (
    v_ws_a, v_conn_a, 'Phase 7 Rule A', 'ACTIVE', TRUE, 100,
    'all_eligible_posts'::public.ig_target_scope, 'ANY', 'COMMENT',
    'keyword_list'::public.ig_match_mode, 'KEYWORDS', ARRAY['GUIDE'], TRUE, TRUE,
    'Here is your guide {{link:0}}', '{"message":{"text":"Here is your guide"}}'::jsonb, v_owner_a
  ) RETURNING id INTO v_rule_a;

  INSERT INTO public.automation_rules (
    workspace_id, instagram_connection_id, name, status, is_enabled, priority,
    target_scope, post_scope, trigger_type, match_mode, conversa_match_mode,
    keywords, whole_word, once_per_contact, private_message_template, response_config, created_by
  ) VALUES (
    v_ws_b, v_conn_b, 'Phase 7 Rule B', 'ACTIVE', TRUE, 100,
    'all_eligible_posts'::public.ig_target_scope, 'ANY', 'MESSAGE',
    'all_comments'::public.ig_match_mode, 'ANYTHING', ARRAY[]::TEXT[], TRUE, FALSE,
    'Tenant B secret', '{"message":{"text":"Tenant B secret"}}'::jsonb, v_owner_b
  ) RETURNING id INTO v_rule_b;

  INSERT INTO public.instadm_tracked_links (
    workspace_id, rule_id, position, slug, label, destination_url
  ) VALUES (
    v_ws_a, v_rule_a, 0, 'p7a' || substr(v_run, 1, 7), 'Guide v1', 'https://example.com/v1-guide'
  ), (
    v_ws_b, v_rule_b, 0, 'p7b' || substr(v_run, 1, 7), 'Guide B', 'https://example.com/b-secret'
  );

  v_res := public.instadm_create_rule_version(v_rule_a, v_ws_a, v_owner_a);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'instadm_create_rule_version failed: %', v_res;
  END IF;
  v_ver1_id := (v_res->>'version_id')::uuid;

  PERFORM public.instadm_create_rule_version(v_rule_b, v_ws_b, v_owner_b);

  SELECT slug INTO v_v1_slug
    FROM public.instadm_rule_version_links
   WHERE rule_version_id = v_ver1_id AND position = 0;
  IF v_v1_slug IS NULL OR v_v1_slug <> ('p7a' || substr(v_run, 1, 7)) THEN
    RAISE EXCEPTION 'Expected initial v1 snapshot slug to match canonical v1 link slug, got %', v_v1_slug;
  END IF;

  -- Enqueue synthetic inbound event
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_a, 'instagram', 'sandbox', 'comment',
    'sbx-7a-' || v_run, 'evt-p7-1-' || v_run, 'sbx:p7:1:' || v_run,
    '{"text":"GUIDE"}'::jsonb, '{"kind":"comment"}'::jsonb,
    TRUE, now(), 'corr-p7-1', TRUE, NULL, 5, 100
  );
  v_ev_id := (v_res->>'inbound_event_id')::uuid;

  -- 2b. Plan Delivery 1 (Gated: opening_dm -> blocked content_dm + blocked public_reply)
  v_res := public.instadm_plan_delivery_with_actions(
    v_ws_a, v_conn_a, v_rule_a, v_ver1_id, v_ev_id, v_contact_id, 'ig-user-alice-' || v_run,
    'comment', 'cmt-p7-1-' || v_run, 'deliv:p7:1:' || v_run,
    TRUE, 'GUIDE', 'GUIDE please', now() + INTERVAL '24 hours',
    '{"privateReply":true,"publicReply":true}'::jsonb,
    'Sent you the guide! #1', 0,
    'opening_dm', 'start', '{"text":"Hey @alice, tap below","ctaLabel":"Send link"}'::jsonb,
    TRUE, TRUE, '{"text":"Here is your guide https://biolio.site/r/abc"}'::jsonb, now()
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Plan delivery 1 failed: %', v_res;
  END IF;
  v_deliv1 := (v_res->>'delivery_id')::uuid;
  v_primary1 := (v_res->>'primary_action_id')::uuid;
  v_final1 := (v_res->>'final_action_id')::uuid;
  v_pub1 := (v_res->>'public_reply_action_id')::uuid;
  v_job1 := (v_res->>'job_id')::uuid;

  -- Edit rule destination AFTER v1 delivery was planned -> snapshot v2 must allocate a new slug
  UPDATE public.instadm_tracked_links
     SET destination_url = 'https://example.com/v2-edited'
   WHERE rule_id = v_rule_a AND position = 0;
  v_res := public.instadm_create_rule_version(v_rule_a, v_ws_a, v_owner_a);
  v_ver2_id := (v_res->>'version_id')::uuid;

  DECLARE
    v_v2_slug TEXT;
  BEGIN
    SELECT slug INTO v_v2_slug
      FROM public.instadm_rule_version_links
     WHERE rule_version_id = v_ver2_id AND position = 0;
    IF v_v2_slug IS NULL OR v_v2_slug = v_v1_slug THEN
      RAISE EXCEPTION 'Expected v2 snapshot to allocate fresh immutable slug distinct from v1 (%)', v_v1_slug;
    END IF;
    v_res := public.instadm_register_tracked_link_click(v_v2_slug, NULL, 'vis_v2_1', FALSE);
    IF (v_res->>'destination_url') <> 'https://example.com/v2-edited' THEN
      RAISE EXCEPTION 'v2 slug click did not route to v2 URL: %', v_res;
    END IF;
  END;

  -- Historical v1 click MUST still redirect to v1-guide EVEN AFTER v2 edit!
  v_res := public.instadm_register_tracked_link_click(v_v1_slug, v_deliv1, 'vis_human_1', FALSE);
  IF (v_res->>'destination_url') <> 'https://example.com/v1-guide'
     OR (v_res->>'click_attribution_kind') <> 'human_suspected' THEN
    RAISE EXCEPTION 'Historical v1 link click did not preserve v1 URL: %', v_res;
  END IF;

  -- Direct v1 click without delivery ref MUST STILL resolve v1-guide even after v2 edit
  v_res := public.instadm_register_tracked_link_click('p7a' || substr(v_run, 1, 7), NULL, 'vis_human_2', FALSE);
  IF (v_res->>'destination_url') <> 'https://example.com/v1-guide' THEN
    RAISE EXCEPTION 'Direct v1 click without delivery ref must resolve v1 URL, got %', v_res;
  END IF;
  PERFORM public.instadm_register_tracked_link_click(v_v1_slug, v_deliv1, 'bot_scanner_1', TRUE);

  -- Confirm blocked public_reply cannot be independently enqueued before dependency accepted
  v_res := public.instadm_enqueue_independent_action_job(v_deliv1, v_pub1, 'public_reply', now());
  IF COALESCE((v_res->>'enqueued')::boolean, TRUE) IS NOT FALSE
     OR (v_res->>'code') <> 'DEPENDENCY_NOT_SATISFIED' THEN
    RAISE EXCEPTION 'Expected DEPENDENCY_NOT_SATISFIED before opening_dm accepted, got %', v_res;
  END IF;

  -- Keep claim v4 deterministic inside this rolled-back transaction if unrelated
  -- pre-existing dev sandbox queue rows exist in local DB.
  UPDATE private_integrations.instadm_outbound_queue
     SET available_at = pg_catalog.clock_timestamp() + INTERVAL '1 hour'
   WHERE workspace_id <> v_ws_a
     AND status IN ('ready', 'delayed', 'leased')
     AND available_at <= pg_catalog.clock_timestamp() + INTERVAL '1 minute';

  -- 2c. Claim, renew lease, reserve with rate slot, mark dispatching, hold early postback
  SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 1, 60, 'h7') LIMIT 1;
  IF v_claimed.id <> v_job1 THEN
    RAISE EXCEPTION 'Claim v4 did not claim job1: %', v_claimed;
  END IF;

  v_res := public.instadm_renew_outbound_lease(v_claimed.id, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token, 90);
  IF COALESCE((v_res->>'renewed')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Lease renewal failed: %', v_res;
  END IF;

  v_resv := public.instadm_reserve_outbound_dispatch(
    v_claimed.id, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token,
    'opening_dm', 'start', '{}'::jsonb, 'digest-open-1', 'private_reply', 750, TRUE
  );
  IF COALESCE((v_resv->>'reserved')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Reserve failed: %', v_resv;
  END IF;
  v_att1 := (v_resv->>'attempt_id')::uuid;
  v_slot1 := (v_resv->>'rate_slot_id')::bigint;

  -- Physical duplicate active attempt prevention (uidx_send_attempts_active_action)
  v_rejected := FALSE;
  BEGIN
    INSERT INTO private_integrations.instadm_send_attempts (
      workspace_id, connection_id, provider_mode, delivery_id, action_id, job_id,
      attempt_number, action_kind, idempotency_key, request_digest, worker_id, fence_token, status
    ) VALUES (
      v_ws_a, v_conn_a, 'sandbox', v_deliv1, v_primary1, v_claimed.id,
      99, 'opening_dm', 'dup-active-' || v_run, 'digest', 'wkr-evil', 1, 'reserved'
    );
  EXCEPTION WHEN unique_violation THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected uidx_send_attempts_active_action to reject duplicate active attempt';
  END IF;

  v_res := public.instadm_mark_dispatch_started(v_att1, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token);
  IF COALESCE((v_res->>'started')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Mark dispatch started failed: %', v_res;
  END IF;

  -- Early user tap arrives WHILE opening_dm is still dispatching -> must be held cleanly!
  v_res := public.instadm_record_postback_continuation_v2(
    v_ws_a, v_conn_a, v_deliv1, 'ig-user-alice-' || v_run, 0
  );
  IF COALESCE((v_res->>'held_early_interaction')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected early postback tap hold during PROCESSING dispatch, got %', v_res;
  END IF;

  -- Record confirmed acceptance for opening_dm -> unblocks public_reply + promotes held postback!
  v_res := public.instadm_record_dispatch_outcome(
    v_att1, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token,
    'confirmed_acceptance', 'AWAITING_RESPONSE', 'AWAITING_FOLLOW', 'sbx_mid_open_1',
    200, NULL, NULL, 'Accepted by sandbox provider', 30, NULL, FALSE, NULL, NULL, NULL, FALSE
  );
  IF (v_res->>'delivery_status') <> 'AWAITING_RESPONSE'
     OR (v_res->>'public_reply_job_id') IS NULL
     OR (v_res->>'promoted_early_postback_job_id') IS NULL THEN
    RAISE EXCEPTION 'Expected public_reply unblock and early postback promotion, got %', v_res;
  END IF;

  -- Verify physical accepted uniqueness index (uidx_send_attempts_accepted_action)
  v_rejected := FALSE;
  BEGIN
    INSERT INTO private_integrations.instadm_send_attempts (
      workspace_id, connection_id, provider_mode, delivery_id, action_id,
      attempt_number, action_kind, idempotency_key, request_digest, worker_id, fence_token, status
    ) VALUES (
      v_ws_a, v_conn_a, 'sandbox', v_deliv1, v_primary1,
      2, 'opening_dm', 'dup-acc-' || v_run, 'digest', 'wkr-7', 1, 'provider_accepted'
    );
  EXCEPTION WHEN unique_violation THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected uidx_send_attempts_accepted_action to reject second accepted attempt';
  END IF;

  -- 2d. Claim both unblocked public_reply + promoted postback in one batch,
  -- fail independent public_reply -> primary DM delivery MUST stay AWAITING_RESPONSE!
  CREATE TEMP TABLE tmp_p7_claims ON COMMIT DROP AS
    SELECT * FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 5, 60, 'h7');

  SELECT * INTO v_pub_job FROM tmp_p7_claims
   WHERE id = (v_res->>'public_reply_job_id')::uuid;
  SELECT * INTO v_pb1 FROM tmp_p7_claims
   WHERE id = (v_res->>'promoted_early_postback_job_id')::uuid;
  IF v_pub_job.id IS NULL OR v_pb1.id IS NULL THEN
    RAISE EXCEPTION 'Expected both public_reply_job_id and promoted_early_postback_job_id to be claimed cleanly';
  END IF;

  v_resv := public.instadm_reserve_outbound_dispatch(
    v_pub_job.id, 'wkr-7', v_pub_job.lease_token, v_pub_job.fence_token,
    'public_reply', 'public_reply', '{}'::jsonb, 'digest-pub-1', 'public_reply', 750, TRUE
  );
  PERFORM public.instadm_mark_dispatch_started((v_resv->>'attempt_id')::uuid, 'wkr-7', v_pub_job.lease_token, v_pub_job.fence_token);
  PERFORM public.instadm_record_dispatch_outcome(
    (v_resv->>'attempt_id')::uuid, 'wkr-7', v_pub_job.lease_token, v_pub_job.fence_token,
    'definitive_rejection', NULL, NULL, NULL, 400, 'META_COMMENT_HIDDEN', NULL,
    'Target comment was hidden or deleted', 30, NULL, FALSE, NULL, NULL, NULL, FALSE
  );

  IF (SELECT status FROM public.instadm_deliveries WHERE id = v_deliv1) <> 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Public reply failure corrupted primary delivery status!';
  END IF;

  -- 2e. Repeated follow_gate_dm steps on same delivery must NOT collide on attempt_number!
  v_resv := public.instadm_reserve_outbound_dispatch(
    v_pb1.id, 'wkr-7', v_pb1.lease_token, v_pb1.fence_token,
    'follow_gate_dm', 'follow_prompt_1', '{"text":"Follow us first!"}'::jsonb, 'digest-fg-1', 'direct_message', 750, FALSE
  );
  PERFORM public.instadm_mark_dispatch_started((v_resv->>'attempt_id')::uuid, 'wkr-7', v_pb1.lease_token, v_pb1.fence_token);
  PERFORM public.instadm_record_dispatch_outcome(
    (v_resv->>'attempt_id')::uuid, 'wkr-7', v_pb1.lease_token, v_pb1.fence_token,
    'confirmed_acceptance', 'AWAITING_RESPONSE', 'AWAITING_FOLLOW', 'sbx_mid_fg_1',
    200, NULL, NULL, 'Follow prompt 1 accepted', 30, NULL, TRUE, NULL, NULL, NULL, FALSE
  );

  -- Concurrent double-tap & stale generation checks
  v_res := public.instadm_record_postback_continuation_v2(v_ws_a, v_conn_a, v_deliv1, 'ig-user-alice-' || v_run, 0);
  IF (v_res->>'code') <> 'STALE_CONTINUATION_GENERATION' THEN
    RAISE EXCEPTION 'Expected STALE_CONTINUATION_GENERATION for gen=0, got %', v_res;
  END IF;

  v_res := public.instadm_record_postback_continuation_v2(v_ws_a, v_conn_a, v_deliv1, 'ig-user-alice-' || v_run, 1);
  IF COALESCE((v_res->>'enqueued')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected gen=1 postback enqueue, got %', v_res;
  END IF;
  -- Rapid second tap without expected_generation must collapse cleanly!
  v_res := public.instadm_record_postback_continuation_v2(v_ws_a, v_conn_a, v_deliv1, 'ig-user-alice-' || v_run, NULL);
  IF COALESCE((v_res->>'duplicate')::boolean, FALSE) IS NOT TRUE
     OR (v_res->>'code') <> 'DUPLICATE_POSTBACK_IN_FLIGHT' THEN
    RAISE EXCEPTION 'Expected DUPLICATE_POSTBACK_IN_FLIGHT on double tap, got %', v_res;
  END IF;

  SELECT * INTO v_pb2 FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 5, 60, 'h7') LIMIT 1;
  v_resv := public.instadm_reserve_outbound_dispatch(
    v_pb2.id, 'wkr-7', v_pb2.lease_token, v_pb2.fence_token,
    'follow_gate_dm', 'follow_prompt_2', '{"text":"Tap verify follow"}'::jsonb, 'digest-fg-2', 'direct_message', 750, FALSE
  );
  IF COALESCE((v_resv->>'reserved')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Second follow_gate_dm action failed to reserve without collision: %', v_resv;
  END IF;
  PERFORM public.instadm_mark_dispatch_started((v_resv->>'attempt_id')::uuid, 'wkr-7', v_pb2.lease_token, v_pb2.fence_token);
  PERFORM public.instadm_record_dispatch_outcome(
    (v_resv->>'attempt_id')::uuid, 'wkr-7', v_pb2.lease_token, v_pb2.fence_token,
    'confirmed_acceptance', 'AWAITING_RESPONSE', 'AWAITING_FOLLOW', 'sbx_mid_fg_2',
    200, NULL, NULL, 'Follow prompt 2 accepted', 30, NULL, TRUE, NULL, NULL, NULL, FALSE
  );

  -- Final tap finishes pre-planned blocked content_dm action!
  v_res := public.instadm_record_postback_continuation_v2(v_ws_a, v_conn_a, v_deliv1, 'ig-user-alice-' || v_run, 2);
  SELECT * INTO v_pb_final FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 5, 60, 'h7') LIMIT 1;
  v_resv := public.instadm_reserve_outbound_dispatch(
    v_pb_final.id, 'wkr-7', v_pb_final.lease_token, v_pb_final.fence_token,
    'content_dm', 'content', '{}'::jsonb, 'digest-content-final', 'direct_message', 750, FALSE
  );
  IF (v_resv->>'action_id')::uuid <> v_final1 THEN
    RAISE EXCEPTION 'Expected final reservation to claim pre-planned content_dm action %', v_final1;
  END IF;
  PERFORM public.instadm_mark_dispatch_started((v_resv->>'attempt_id')::uuid, 'wkr-7', v_pb_final.lease_token, v_pb_final.fence_token);
  v_res := public.instadm_record_dispatch_outcome(
    (v_resv->>'attempt_id')::uuid, 'wkr-7', v_pb_final.lease_token, v_pb_final.fence_token,
    'confirmed_acceptance', 'SENT', 'COMPLETED', 'sbx_mid_final_1',
    200, NULL, NULL, 'Final link DM accepted', 30, NULL, FALSE, NULL, NULL, NULL, FALSE
  );
  IF (v_res->>'delivery_status') <> 'SENT' THEN
    RAISE EXCEPTION 'Expected final delivery_status=SENT, got %', v_res;
  END IF;

  -- 2f. Delivery 2: Interrupted during dispatching -> Lease Reaper MUST isolate into OUTCOME_UNKNOWN!
  v_res := public.instadm_plan_delivery_with_actions(
    v_ws_a, v_conn_a, v_rule_a, v_ver2_id, v_ev_id, v_contact_id, 'ig-user-bob-' || v_run,
    'comment', 'cmt-p7-2-' || v_run, 'deliv:p7:2:' || v_run,
    FALSE, 'GUIDE', 'Need link', now() + INTERVAL '24 hours',
    '{}'::jsonb, NULL, NULL,
    'content_dm', 'start', '{"text":"Hi Bob"}'::jsonb,
    FALSE, FALSE, '{}'::jsonb, now()
  );
  v_deliv2 := (v_res->>'delivery_id')::uuid;
  v_job2 := (v_res->>'job_id')::uuid;

  SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 1, 60, 'h7') LIMIT 1;
  v_resv := public.instadm_reserve_outbound_dispatch(
    v_claimed.id, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token,
    'content_dm', 'start', '{}'::jsonb, 'digest-2', 'private_reply', 750, TRUE
  );
  v_att2 := (v_resv->>'attempt_id')::uuid;
  v_slot2 := (v_resv->>'rate_slot_id')::bigint;
  PERFORM public.instadm_mark_dispatch_started(v_att2, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token);

  -- Simulate crashed worker leaving lease expired while attempt is dispatching
  UPDATE private_integrations.instadm_outbound_queue
     SET lease_expires_at = clock_timestamp() - INTERVAL '2 minutes'
   WHERE id = v_job2;

  v_res := public.instadm_reclaim_expired_leases_v3();
  IF COALESCE((v_res->>'unknown_isolated_outbound')::integer, 0) < 1 THEN
    RAISE EXCEPTION 'Reaper v3 failed to isolate interrupted dispatching job into OUTCOME_UNKNOWN: %', v_res;
  END IF;
  IF (SELECT status FROM public.instadm_deliveries WHERE id = v_deliv2) <> 'OUTCOME_UNKNOWN' THEN
    RAISE EXCEPTION 'Expected delivery 2 in OUTCOME_UNKNOWN after dispatch lease expiry';
  END IF;
  IF (SELECT released_at FROM private_integrations.instadm_rate_windows WHERE id = v_slot2) IS NOT NULL THEN
    RAISE EXCEPTION 'Rate slot must NOT be released for OUTCOME_UNKNOWN attempt!';
  END IF;

  -- Verify physical unknown uniqueness index (uidx_send_attempts_unknown_action)
  v_rejected := FALSE;
  BEGIN
    INSERT INTO private_integrations.instadm_send_attempts (
      workspace_id, connection_id, provider_mode, delivery_id, action_id,
      attempt_number, action_kind, idempotency_key, request_digest, worker_id, fence_token, status
    ) VALUES (
      v_ws_a, v_conn_a, 'sandbox', v_deliv2, (SELECT action_id FROM private_integrations.instadm_send_attempts WHERE id = v_att2),
      9, 'content_dm', 'dup-unk-' || v_run, 'digest', 'wkr-7', 1, 'outcome_unknown'
    );
  EXCEPTION WHEN unique_violation THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected uidx_send_attempts_unknown_action to block duplicate unknown attempt';
  END IF;

  -- Operator reconciliation rejects accept without evidence, succeeds with evidence + immutable audit check
  v_res := public.instadm_operator_reconcile_attempt(
    v_att2, v_owner_a, 'admin_console', 'reconcile_accepted', 'meta_message_id', '', 'Missing evidence test'
  );
  IF (v_res->>'code') <> 'AUTHORITATIVE_EVIDENCE_REQUIRED' THEN
    RAISE EXCEPTION 'Expected AUTHORITATIVE_EVIDENCE_REQUIRED without evidence, got %', v_res;
  END IF;

  v_res := public.instadm_operator_reconcile_attempt(
    v_att2, v_owner_a, 'admin_console', 'reconcile_accepted', 'meta_message_id', 'sbx_mid_reconciled_2', 'Verified sent in sandbox trace'
  );
  IF (v_res->>'delivery_status') <> 'SENT' OR (v_res->>'attempt_status') <> 'reconciled_accepted' THEN
    RAISE EXCEPTION 'Operator reconciliation accept failed: %', v_res;
  END IF;

  SELECT id INTO v_audit_id
    FROM private_integrations.instadm_operator_recovery_audit
   WHERE delivery_id = v_deliv2
   LIMIT 1;
  v_rejected := FALSE;
  BEGIN
    DELETE FROM private_integrations.instadm_operator_recovery_audit WHERE id = v_audit_id;
  EXCEPTION WHEN insufficient_privilege THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Recovery audit log MUST be append-only (DELETE must fail)';
  END IF;

  -- 2g. Delivery 3: Reserved-only expired lease reclaims cleanly & refunds rate slot!
  v_res := public.instadm_plan_delivery_with_actions(
    v_ws_a, v_conn_a, v_rule_a, v_ver2_id, v_ev_id, NULL, 'ig-user-carol-' || v_run,
    'comment', 'cmt-p7-3-' || v_run, 'deliv:p7:3:' || v_run,
    FALSE, 'GUIDE', 'Carol here', now() + INTERVAL '24 hours',
    '{}'::jsonb, NULL, NULL,
    'content_dm', 'start', '{"text":"Hi Carol"}'::jsonb,
    FALSE, FALSE, '{}'::jsonb, now()
  );
  v_deliv3 := (v_res->>'delivery_id')::uuid;
  v_job3 := (v_res->>'job_id')::uuid;

  SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 1, 60, 'h7') LIMIT 1;
  v_resv := public.instadm_reserve_outbound_dispatch(
    v_claimed.id, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token,
    'content_dm', 'start', '{}'::jsonb, 'digest-3', 'private_reply', 750, TRUE
  );
  v_att3 := (v_resv->>'attempt_id')::uuid;
  v_slot3 := (v_resv->>'rate_slot_id')::bigint;

  UPDATE private_integrations.instadm_outbound_queue
     SET lease_expires_at = clock_timestamp() - INTERVAL '2 minutes'
   WHERE id = v_job3;

  v_res := public.instadm_reclaim_expired_leases_v3();
  IF COALESCE((v_res->>'requeued_outbound')::integer, 0) < 1 THEN
    RAISE EXCEPTION 'Reaper v3 failed to reclaim pre-send reserved job: %', v_res;
  END IF;
  IF (SELECT released_at FROM private_integrations.instadm_rate_windows WHERE id = v_slot3) IS NULL THEN
    RAISE EXCEPTION 'Pre-send aborted reservation MUST refund its rate window slot!';
  END IF;

  -- Cancel unsent Delivery 3 safely & verify retry/dead-letter replay on Delivery 4
  v_res := public.instadm_cancel_unsent_action(
    (SELECT action_id FROM private_integrations.instadm_send_attempts WHERE id = v_att3),
    v_owner_a, 'workspace_api', 'Creator canceled unsent delivery 3'
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE OR (v_res->>'delivery_status') <> 'CANCELED' THEN
    RAISE EXCEPTION 'Unsent action cancel failed: %', v_res;
  END IF;

  -- Delivery 4: Exhaust max attempts on definitive retryable failure -> dead_letter -> replay cleanly!
  v_res := public.instadm_plan_delivery_with_actions(
    v_ws_a, v_conn_a, v_rule_a, v_ver2_id, v_ev_id, NULL, 'ig-user-dave-' || v_run,
    'comment', 'cmt-p7-4-' || v_run, 'deliv:p7:4:' || v_run,
    FALSE, 'GUIDE', 'Dave here', now() + INTERVAL '24 hours',
    '{}'::jsonb, NULL, NULL,
    'content_dm', 'start', '{"text":"Hi Dave"}'::jsonb,
    FALSE, FALSE, '{}'::jsonb, now()
  );
  v_deliv4 := (v_res->>'delivery_id')::uuid;
  v_job4 := (v_res->>'job_id')::uuid;

  UPDATE private_integrations.instadm_outbound_queue SET max_attempts = 1 WHERE id = v_job4;
  SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v4('wkr-7', 'sandbox', 1, 60, 'h7') LIMIT 1;
  v_resv := public.instadm_reserve_outbound_dispatch(
    v_claimed.id, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token,
    'content_dm', 'start', '{}'::jsonb, 'digest-4', 'private_reply', 750, FALSE
  );
  v_att4 := (v_resv->>'attempt_id')::uuid;
  PERFORM public.instadm_mark_dispatch_started(v_att4, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token);
  v_res := public.instadm_record_dispatch_outcome(
    v_att4, 'wkr-7', v_claimed.lease_token, v_claimed.fence_token,
    'retryable_rejection', NULL, NULL, NULL, 503, 'META_503', NULL,
    'Upstream 503 at max attempts', 30, NULL, FALSE, NULL, NULL, NULL, FALSE
  );
  IF (v_res->>'delivery_status') <> 'FAILED' THEN
    RAISE EXCEPTION 'Expected FAILED after retryable exhaustion, got %', v_res;
  END IF;

  v_res := public.instadm_replay_unsent_dead_letter_action(v_job4, v_owner_a, 'admin_console', 'Replay safe unsent 503');
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Replay of definitively unsent dead-letter action failed (check OR/AND parens): %', v_res;
  END IF;

  -- Check diagnostics + grace stop worker
  v_diag := public.instadm_get_outbound_diagnostics(v_ws_a, 'sandbox');
  IF (v_diag->>'clicks_total')::integer <> 4
     OR (v_diag->>'clicks_human_suspected')::integer <> 3
     OR (v_diag->>'provider_accepted')::integer < 4 THEN
    RAISE EXCEPTION 'Diagnostics counters mismatch: %', v_diag;
  END IF;

  PERFORM public.instadm_stop_worker_lease('wkr-7');
  PERFORM pg_catalog.set_config('biolio.i7.deliv2', v_deliv2::text, true);
END
$functional_phase7$;

-- =============================================================================
-- 3. AUTHENTICATED TENANT ISOLATION & PRIVATE SCHEMA/RPC DENIAL
-- =============================================================================
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.i7.owner_a'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.i7.owner_a'),
  'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $rls_phase7_a$
DECLARE
  v_ws_a UUID := current_setting('biolio.i7.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i7.ws_b')::uuid;
  v_deliv2 UUID := current_setting('biolio.i7.deliv2')::uuid;
  v_denied BOOLEAN;
BEGIN
  IF EXISTS (SELECT 1 FROM public.instadm_rule_version_links WHERE workspace_id = v_ws_b) THEN
    RAISE EXCEPTION 'RLS LEAK: Owner A read Owner B instadm_rule_version_links!';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.instadm_rule_version_links WHERE workspace_id = v_ws_a) THEN
    RAISE EXCEPTION 'Owner A must read own workspace instadm_rule_version_links!';
  END IF;

  v_denied := FALSE;
  BEGIN
    PERFORM public.instadm_get_send_attempts_for_delivery(v_ws_a, v_deliv2);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated role must NOT call instadm_get_send_attempts_for_delivery';
  END IF;

  v_denied := FALSE;
  BEGIN
    PERFORM public.instadm_get_outbound_diagnostics(v_ws_a, 'sandbox');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated role must NOT call instadm_get_outbound_diagnostics';
  END IF;
END
$rls_phase7_a$;

RESET ROLE;

-- Verify DPDP / parent workspace ON DELETE CASCADE cleanup succeeds cleanly even when
-- instadm_operator_recovery_audit contains append-only entries (inside rolled-back test tx)
DO $cascade_audit_cleanup$
DECLARE
  v_ws_a UUID := current_setting('biolio.i7.ws_a')::uuid;
  v_deliv2 UUID := current_setting('biolio.i7.deliv2')::uuid;
BEGIN
  DELETE FROM public.workspaces WHERE id = v_ws_a;
  IF EXISTS (
    SELECT 1 FROM private_integrations.instadm_operator_recovery_audit
     WHERE workspace_id = v_ws_a OR delivery_id = v_deliv2
  ) THEN
    RAISE EXCEPTION 'Workspace cascade delete did not clean up instadm_operator_recovery_audit rows';
  END IF;
END
$cascade_audit_cleanup$;

SELECT 'instadm_phase7_outbound_engine_passed' AS result;

ROLLBACK;
