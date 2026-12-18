-- =============================================================================
-- BIOLIO INSTADM PHASE 6 — AUTOMATION ENGINE, POSTBACK QUEUE, CONTACTS,
-- TRACKED LINKS, BUFFER & ANALYTICS SQL VERIFICATION
-- File: supabase/tests/instadm_phase6_automation_engine.sql
--
-- Safe transactional test wrapped cleanly in BEGIN ... ROLLBACK.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i6.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i6.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i6.owner_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i6.ws_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i6.ws_b', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC SECURITY, PRIVILEGE & INDEX INVARIANTS
-- =============================================================================
DO $static_phase6$
DECLARE
  v_fn RECORD;
  v_flag BOOLEAN;
  v_unindexed INTEGER;
BEGIN
  -- Live Instagram automation must stay paused/disabled
  SELECT is_enabled INTO v_flag
    FROM public.feature_flags
   WHERE key = 'feature.instagram_automation_enabled';
  IF v_flag IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must stay FALSE in Phase 6, got %', v_flag;
  END IF;

  -- private_integrations.buffer_api_cache must have RLS + deny anon/authenticated
  IF NOT EXISTS (
    SELECT 1 FROM pg_tables
     WHERE schemaname = 'private_integrations' AND tablename = 'buffer_api_cache' AND rowsecurity = TRUE
  ) THEN
    RAISE EXCEPTION 'private_integrations.buffer_api_cache missing or RLS disabled';
  END IF;

  IF has_table_privilege('anon', 'private_integrations.buffer_api_cache', 'SELECT')
     OR has_table_privilege('authenticated', 'private_integrations.buffer_api_cache', 'SELECT') THEN
    RAISE EXCEPTION 'private_integrations.buffer_api_cache must never grant SELECT to clients';
  END IF;

  -- Verify all Phase 6 RPCs revoke anon/authenticated EXECUTE and grant service_role
  FOR v_fn IN
    SELECT p.oid::regprocedure::text AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'instadm_touch_contact',
         'instadm_save_automation_rule',
         'instadm_set_automation_rule_status',
         'instadm_duplicate_automation_rule',
         'instadm_delete_automation_rule',
         'instadm_resolve_automation_scope',
         'instadm_enqueue_outbound_delivery_v2',
         'instadm_enqueue_outbound_postback',
         'instadm_claim_outbound_jobs_v3',
         'instadm_release_account_rate_slot',
         'instadm_reschedule_outbound_rate_limited_v2',
         'instadm_finish_outbound_job_v2',
         'instadm_record_delivery_action',
         'instadm_register_tracked_link_click',
         'instadm_get_rule_stats',
         'instadm_get_workspace_analytics',
         'instadm_upsert_buffer_connection',
         'instadm_get_buffer_credentials',
         'instadm_update_buffer_selection',
         'instadm_record_buffer_sync_status',
         'instadm_get_buffer_cache',
         'instadm_set_buffer_cache',
         'instadm_disconnect_buffer_connection'
       )
  LOOP
    IF has_function_privilege('anon', v_fn.sig, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 6 RPC % is executable by anon or authenticated!', v_fn.sig;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 6 RPC % missing service_role EXECUTE!', v_fn.sig;
    END IF;
  END LOOP;

  -- Check no unindexed FK on instadm_outbound_queue or buffer_api_cache
  SELECT count(*) INTO v_unindexed
    FROM pg_constraint c
    JOIN pg_class cl ON cl.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = cl.relnamespace
   WHERE c.contype = 'f'
     AND n.nspname = 'private_integrations'
     AND cl.relname IN ('instadm_outbound_queue', 'buffer_api_cache')
     AND NOT EXISTS (
       SELECT 1 FROM pg_index i
        WHERE i.indrelid = c.conrelid AND i.indisvalid AND i.indisready
          AND i.indnkeyatts >= array_length(c.conkey, 1)
          AND (SELECT array_agg(k ORDER BY ord) FROM unnest(i.indkey) WITH ORDINALITY AS idx(k, ord) WHERE ord <= array_length(c.conkey, 1))
            = (SELECT array_agg(attnum ORDER BY ord) FROM unnest(c.conkey) WITH ORDINALITY AS fk(attnum, ord))
          AND i.indpred IS NULL
     );
  IF v_unindexed > 0 THEN
    RAISE EXCEPTION 'Found % unindexed foreign key on outbound/buffer cache tables', v_unindexed;
  END IF;
END
$static_phase6$;

-- =============================================================================
-- 2. FUNCTIONAL LIFECYCLE, POSTBACK STEPS, SCOPE BINDING, LINKS & ANALYTICS
-- =============================================================================
DO $functional_phase6$
DECLARE
  v_run TEXT := current_setting('biolio.i6.run_id');
  v_owner_a UUID := current_setting('biolio.i6.owner_a')::uuid;
  v_owner_b UUID := current_setting('biolio.i6.owner_b')::uuid;
  v_ws_a UUID := current_setting('biolio.i6.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i6.ws_b')::uuid;
  v_conn_live UUID;
  v_conn_sbx UUID;
  v_res JSONB;
  v_rule_id UUID;
  v_ver1_id UUID;
  v_dup_id UUID;
  v_slug1 TEXT;
  v_dup_slug TEXT;
  v_contact_id UUID;
  v_in_ev_id UUID;
  v_deliv_id UUID;
  v_job_id UUID;
  v_claimed RECORD;
  v_pb_res JSONB;
  v_pb_job RECORD;
  v_slot JSONB;
  v_analytics JSONB;
  v_click JSONB;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i6-a-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i6-b-' || v_run || '@biolio.invalid', 'unused', now(), now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i6-a-' || v_run || '@biolio.invalid', 'I6 Owner A', 'active'),
    (v_owner_b, 'i6-b-' || v_run || '@biolio.invalid', 'I6 Owner B', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES
    (v_ws_a, 'I6 Workspace A', v_owner_a, 'i6a-' || substr(v_run, 1, 14), 'active'),
    (v_ws_b, 'I6 Workspace B', v_owner_b, 'i6b-' || substr(v_run, 1, 14), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws_a, v_owner_a, 'owner', 'active'), (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);
  PERFORM public.project_workspace_entitlements(v_ws_b);

  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, status, hourly_ceiling
  ) VALUES
    (v_ws_a, 'instagram', 'live', 'instagram_login', 'i6-live-' || v_run, 'i6_live', 'connected', 100),
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'i6-sbx-' || v_run, 'i6_sbx', 'connected', 5);

  SELECT id INTO v_conn_live FROM public.instagram_connections WHERE workspace_id = v_ws_a AND provider_mode = 'live';
  SELECT id INTO v_conn_sbx FROM public.instagram_connections WHERE workspace_id = v_ws_a AND provider_mode = 'sandbox';

  -- Live rule creation stays strictly locked
  v_res := public.instadm_save_automation_rule(
    v_ws_a, v_owner_a, NULL, v_conn_live, 'Locked Live Rule', 'ACTIVE', 'COMMENT', 'ANY',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['link'], TRUE, TRUE,
    '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Hi","buttons":[]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
    '[]'::jsonb, 100
  );
  IF (v_res->>'code') <> 'MODULE_LOCKED' THEN
    RAISE EXCEPTION 'Live rule insert must fail with MODULE_LOCKED, got %', v_res;
  END IF;

  -- Sandbox rule with NEXT_POST + button tracked link + follow gate creates version + stable slug
  v_res := public.instadm_save_automation_rule(
    v_ws_a, v_owner_a, NULL, v_conn_sbx, 'VIP Guide Gate', 'ACTIVE', 'COMMENT', 'NEXT_POST',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['GUIDE'], TRUE, TRUE,
    '{"publicReply":{"enabled":true,"variants":["Sent DM, {username}!"]},"message":{"text":"Your guide","buttons":[{"label":"Open guide","url":"https://biolio.site/guide"}]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":true,"text":"Follow first","buttonLabel":"I follow"}}'::jsonb,
    '[{"position":0,"slug":"SlugA1234","label":"Open guide","destination_url":"https://biolio.site/guide"}]'::jsonb, 100
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Sandbox save_automation_rule failed: %', v_res;
  END IF;
  v_rule_id := (v_res->'rule'->>'id')::uuid;
  v_ver1_id := (v_res->'rule'->>'current_version_id')::uuid;
  v_slug1 := v_res->'tracked_links'->0->>'slug';
  IF v_slug1 <> 'SlugA1234' OR (v_res->'rule'->>'armed_at') IS NULL THEN
    RAISE EXCEPTION 'Expected armed NEXT_POST rule with SlugA1234, got %', v_res;
  END IF;

  -- Updating label/destination preserves existing slug and creates v2 without resetting NEXT_POST scope
  v_res := public.instadm_resolve_automation_scope(v_rule_id, v_ws_a, 'media-next-1', v_owner_a);
  IF COALESCE((v_res->>'bound')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'First NEXT_POST bind must succeed: %', v_res;
  END IF;
  -- Second concurrent bind loser returns bound=false
  v_res := public.instadm_resolve_automation_scope(v_rule_id, v_ws_a, 'media-next-2', v_owner_a);
  IF COALESCE((v_res->>'bound')::boolean, TRUE) IS NOT FALSE THEN
    RAISE EXCEPTION 'Second NEXT_POST bind must lose idempotently: %', v_res;
  END IF;

  v_res := public.instadm_save_automation_rule(
    v_ws_a, v_owner_a, v_rule_id, v_conn_sbx, 'VIP Guide Gate v2', 'ACTIVE', 'COMMENT', 'NEXT_POST',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['GUIDE'], TRUE, TRUE,
    '{"publicReply":{"enabled":true,"variants":["Sent DM, {username}!"]},"message":{"text":"Updated guide","buttons":[{"label":"Open v2","url":"http://localhost:3000/guide"}]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":true,"text":"Follow first","buttonLabel":"I follow"}}'::jsonb,
    '[{"position":0,"slug":"DifferentSlug99","label":"Open v2","destination_url":"http://localhost:3000/guide"}]'::jsonb, 100
  );
  IF (v_res->'tracked_links'->0->>'slug') <> 'SlugA1234' THEN
    RAISE EXCEPTION 'Tracked link slug must stay stable on update, got %', v_res->'tracked_links';
  END IF;
  IF (v_res->'rule'->'target_media_ids'->>0) <> 'media-next-1' THEN
    RAISE EXCEPTION 'Unchanged NEXT_POST rule must preserve resolved media_id, got %', v_res->'rule';
  END IF;

  -- Duplicate creates fresh slug and DRAFT status
  v_res := public.instadm_duplicate_automation_rule(v_ws_a, v_owner_a, v_rule_id, ARRAY['DupSlug56']);
  v_dup_id := (v_res->'rule'->>'id')::uuid;
  v_dup_slug := v_res->'tracked_links'->0->>'slug';
  IF (v_res->'rule'->>'status') <> 'DRAFT' OR v_dup_slug <> 'DupSlug56' OR v_dup_slug = v_slug1 THEN
    RAISE EXCEPTION 'Duplicate rule mismatch: %', v_res;
  END IF;

  -- Touch contact preserves null is_follower when unknown
  v_res := public.instadm_touch_contact(v_ws_a, v_conn_sbx, 'ext-alice', 'alice', NULL, NULL, TRUE, 'comment', TRUE);
  v_contact_id := (v_res->'contact'->>'id')::uuid;
  v_res := public.instadm_touch_contact(v_ws_a, v_conn_sbx, 'ext-alice', NULL, NULL, NULL, NULL, 'message', TRUE);
  IF (v_res->'contact'->>'is_follower')::boolean IS NOT TRUE OR (v_res->'contact'->>'interaction_count')::integer <> 2 THEN
    RAISE EXCEPTION 'touch_contact failed to preserve is_follower and increment interactions: %', v_res;
  END IF;

  -- Inbound + Outbound step 1 ('start') -> AWAITING_RESPONSE -> step 2 ('postback') -> SENT
  v_res := public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_sbx, 'instagram', 'sandbox', 'comment', 'i6-sbx-' || v_run,
    'cmt-6-' || v_run, 'dedup-in-6-' || v_run, '{"text":"GUIDE"}'::jsonb, '{}'::jsonb, TRUE, now(), NULL, TRUE, NULL, 5, 100
  );
  v_in_ev_id := (v_res->>'inbound_event_id')::uuid;

  v_res := public.instadm_enqueue_outbound_delivery_v2(
    v_ws_a, v_conn_sbx, v_rule_id, v_ver1_id, v_in_ev_id, v_contact_id, 'ext-alice', 'comment',
    'cmt-6-' || v_run, 'sandbox:rule:' || v_rule_id::text || ':cmt-6-' || v_run,
    TRUE, 'GUIDE', 'Need GUIDE please', '{}'::jsonb, 'PENDING', now()
  );
  v_deliv_id := (v_res->>'delivery_id')::uuid;
  v_job_id := (v_res->>'job_id')::uuid;

  -- Second trigger from same contact + rule must skip cleanly WITHOUT creating a second delivery row!
  v_res := public.instadm_enqueue_outbound_delivery_v2(
    v_ws_a, v_conn_sbx, v_rule_id, v_ver1_id, v_in_ev_id, v_contact_id, 'ext-alice', 'comment',
    'cmt-6-second-' || v_run, 'sandbox:rule:' || v_rule_id::text || ':cmt-6-second-' || v_run,
    TRUE, 'GUIDE', 'GUIDE again', '{}'::jsonb, 'PENDING', now()
  );
  IF (v_res->>'skipped')::boolean IS NOT TRUE OR (v_res->>'reason') <> 'ONCE_PER_CONTACT' THEN
    RAISE EXCEPTION 'Expected atomic ONCE_PER_CONTACT skip, got %', v_res;
  END IF;
  IF (SELECT count(*) FROM public.instadm_deliveries WHERE rule_id = v_rule_id AND contact_id = v_contact_id) <> 1 THEN
    RAISE EXCEPTION 'ONCE_PER_CONTACT skip must not create extra clutter delivery row';
  END IF;

  -- Rate slot acquire & release
  v_slot := public.instadm_acquire_account_rate_slot(v_conn_sbx, v_deliv_id, 750);
  IF COALESCE((v_slot->>'allowed')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected rate slot allowed: %', v_slot;
  END IF;
  v_slot := public.instadm_release_account_rate_slot(v_conn_sbx, v_deliv_id);
  IF COALESCE((v_slot->>'released')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected rate slot released: %', v_slot;
  END IF;

  -- Keep SQL claim assertions isolated from any unrelated pre-existing dev sandbox queue rows
  -- inside this rolled-back test transaction.
  UPDATE private_integrations.instadm_outbound_queue
     SET available_at = pg_catalog.clock_timestamp() + INTERVAL '1 hour'
   WHERE delivery_id <> v_deliv_id
     AND status IN ('ready', 'delayed', 'leased')
     AND available_at <= pg_catalog.clock_timestamp() + INTERVAL '1 minute';

  -- Claim start job via v3 & finish to AWAITING_RESPONSE ('AWAITING_FOLLOW')
  SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v3('w6', 'sandbox', 5, 60, 'host') LIMIT 1;
  IF v_claimed.id <> v_job_id OR v_claimed.job_kind <> 'start' THEN
    RAISE EXCEPTION 'Claim v3 failed to return start job cleanly';
  END IF;

  v_res := public.instadm_finish_outbound_job_v2(
    v_claimed.id, 'w6', v_claimed.lease_token, v_claimed.fence_token,
    'awaiting_response', 'AWAITING_RESPONSE', 'AWAITING_FOLLOW',
    NULL, NULL, 'sbx_pr_1', 30, FALSE, now(), NULL, NULL
  );
  IF (v_res->>'delivery_status') <> 'AWAITING_RESPONSE' THEN
    RAISE EXCEPTION 'Expected AWAITING_RESPONSE after gate send, got %', v_res;
  END IF;

  -- Enqueue postback step on SAME delivery_id (verifying removal of UNIQUE(delivery_id)) & claim v3
  v_pb_res := public.instadm_enqueue_outbound_postback(v_ws_a, v_conn_sbx, v_deliv_id, 'ext-alice');
  IF COALESCE((v_pb_res->>'enqueued')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Postback job enqueue failed on same delivery_id: %', v_pb_res;
  END IF;

  -- Duplicate postback tap while state unchanged collapses cleanly
  v_pb_res := public.instadm_enqueue_outbound_postback(v_ws_a, v_conn_sbx, v_deliv_id, 'ext-alice');
  IF COALESCE((v_pb_res->>'duplicate')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Duplicate tap on same stage+prompts must deduplicate: %', v_pb_res;
  END IF;

  SELECT * INTO v_pb_job FROM public.instadm_claim_outbound_jobs_v3('w6', 'sandbox', 5, 60, 'host') LIMIT 1;
  IF v_pb_job.delivery_id <> v_deliv_id OR v_pb_job.job_kind <> 'postback' THEN
    RAISE EXCEPTION 'Claim v3 failed to return postback job';
  END IF;

  v_res := public.instadm_finish_outbound_job_v2(
    v_pb_job.id, 'w6', v_pb_job.lease_token, v_pb_job.fence_token,
    'sent', 'SENT', 'COMPLETED', NULL, NULL, 'sbx_dm_2', 30, FALSE, NULL, NULL, NULL
  );
  IF (v_res->>'delivery_status') <> 'SENT' THEN
    RAISE EXCEPTION 'Expected final SENT status, got %', v_res;
  END IF;

  -- Tracked link click attribution & workspace analytics
  v_click := public.instadm_register_tracked_link_click(v_slug1, v_deliv_id, 'vis_hash_1');
  IF (v_click->>'attributed_delivery_id')::uuid <> v_deliv_id THEN
    RAISE EXCEPTION 'Tracked link click must attribute delivery_id: %', v_click;
  END IF;

  v_analytics := public.instadm_get_workspace_analytics(v_ws_a, 'sandbox', 30);
  IF (v_analytics->'totals'->>'sent')::integer <> 1 OR (v_analytics->'totals'->>'clicks')::integer <> 1 THEN
    RAISE EXCEPTION 'Analytics totals mismatch: %', v_analytics;
  END IF;

  -- Buffer integration credentials & cache isolation
  v_res := public.instadm_upsert_buffer_connection(v_ws_a, v_owner_a, 'v1.mockkey1.abc', 1, 'org-1', 'Creator Studio');
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Buffer upsert failed: %', v_res;
  END IF;
  PERFORM public.instadm_set_buffer_cache(v_ws_a, 'posts:scheduled', '[{"id":"buf-1"}]'::jsonb, 120);
  v_res := public.instadm_get_buffer_cache(v_ws_a, 'posts:scheduled');
  IF COALESCE((v_res->>'hit')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected buffer cache hit: %', v_res;
  END IF;
  v_res := public.instadm_disconnect_buffer_connection(v_ws_a, v_owner_a);
  IF COALESCE((v_res->>'disconnected')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected buffer disconnect: %', v_res;
  END IF;

  -- Delete duplicate rule cleanly
  v_res := public.instadm_delete_automation_rule(v_ws_a, v_owner_a, v_dup_id);
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Delete rule failed: %', v_res;
  END IF;
END
$functional_phase6$;

SELECT 'instadm_phase6_automation_engine_passed' AS result;

ROLLBACK;
