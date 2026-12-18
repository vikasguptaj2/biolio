-- =============================================================================
-- BIOLIO INSTADM PHASE 8 — DETAILED ANALYTICS & CHANNEL ISOLATION VERIFICATION
-- File: supabase/tests/instadm_phase8_analytics.sql
--
-- Transactional SQL fixture wrapped in BEGIN ... ROLLBACK.
-- Zero side effects on local Supabase database.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i8.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i8.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i8.owner_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i8.ws_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i8.ws_b', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC SECURITY & PRIVILEGE INVARIANTS
-- =============================================================================
DO $static_phase8$
DECLARE
  v_sig_count INTEGER;
  v_secdef BOOLEAN;
  v_priv BOOLEAN;
  v_live_flag BOOLEAN;
BEGIN
  SELECT is_enabled INTO v_live_flag
    FROM public.feature_flags
   WHERE key = 'feature.instagram_automation_enabled';
  IF v_live_flag IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must remain FALSE';
  END IF;

  SELECT pg_catalog.count(*)::INTEGER, bool_and(p.prosecdef)
    INTO v_sig_count, v_secdef
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'instadm_get_workspace_analytics_v2';

  IF v_sig_count <> 1 OR v_secdef IS NOT TRUE THEN
    RAISE EXCEPTION 'Expected single SECURITY DEFINER instadm_get_workspace_analytics_v2, count=%, secdef=%', v_sig_count, v_secdef;
  END IF;

  IF has_function_privilege('public', 'public.instadm_get_workspace_analytics_v2(uuid,text,integer,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.instadm_get_workspace_analytics_v2(uuid,text,integer,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.instadm_get_workspace_analytics_v2(uuid,text,integer,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'PUBLIC/anon/authenticated must not hold EXECUTE on instadm_get_workspace_analytics_v2';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.instadm_get_workspace_analytics_v2(uuid,text,integer,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'service_role must hold EXECUTE on instadm_get_workspace_analytics_v2';
  END IF;
END;
$static_phase8$;

-- =============================================================================
-- 2. FUNCTIONAL AGGREGATIONS, CHANNEL FILTERING & TENANT ISOLATION
-- =============================================================================
DO $functional_phase8$
DECLARE
  v_run TEXT := current_setting('biolio.i8.run_id');
  v_owner_a UUID := current_setting('biolio.i8.owner_a')::uuid;
  v_owner_b UUID := current_setting('biolio.i8.owner_b')::uuid;
  v_ws_a UUID := current_setting('biolio.i8.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i8.ws_b')::uuid;
  v_conn_alpha UUID;
  v_conn_beta UUID;
  v_conn_live UUID;
  v_conn_b UUID;
  v_rule_alpha_res JSONB;
  v_rule_beta_res JSONB;
  v_rule_b_res JSONB;
  v_rule_alpha UUID;
  v_ver_alpha UUID;
  v_link_alpha UUID;
  v_rule_beta UUID;
  v_ver_beta UUID;
  v_link_beta UUID;
  v_rule_b UUID;
  v_link_b UUID;
  v_contact_alpha UUID;
  v_contact_beta UUID;
  v_in_a UUID;
  v_in_b UUID;
  v_all JSONB;
  v_alpha_only JSONB;
  v_cross_conn JSONB;
  v_live_only JSONB;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i8-a-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'i8-b-' || v_run || '@biolio.invalid', 'unused', now(), now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i8-a-' || v_run || '@biolio.invalid', 'I8 Owner A', 'active'),
    (v_owner_b, 'i8-b-' || v_run || '@biolio.invalid', 'I8 Owner B', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES
    (v_ws_a, 'I8 Workspace A', v_owner_a, 'i8a-' || substr(v_run, 1, 14), 'active'),
    (v_ws_b, 'I8 Workspace B', v_owner_b, 'i8b-' || substr(v_run, 1, 14), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws_a, v_owner_a, 'owner', 'active'), (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);
  PERFORM public.project_workspace_entitlements(v_ws_b);

  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, status, hourly_ceiling
  ) VALUES
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'i8-alpha-' || v_run, 'alpha_studio', 'connected', 50),
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'i8-beta-' || v_run, 'beta_studio', 'connected', 50),
    (v_ws_a, 'instagram', 'live', 'instagram_login', 'i8-live-' || v_run, 'live_studio', 'connected', 50),
    (v_ws_b, 'instagram', 'sandbox', 'sandbox', 'i8-other-' || v_run, 'other_studio', 'connected', 50);

  SELECT id INTO v_conn_alpha FROM public.instagram_connections WHERE ig_user_id = 'i8-alpha-' || v_run;
  SELECT id INTO v_conn_beta FROM public.instagram_connections WHERE ig_user_id = 'i8-beta-' || v_run;
  SELECT id INTO v_conn_live FROM public.instagram_connections WHERE ig_user_id = 'i8-live-' || v_run;
  SELECT id INTO v_conn_b FROM public.instagram_connections WHERE ig_user_id = 'i8-other-' || v_run;

  v_rule_alpha_res := public.instadm_save_automation_rule(
    v_ws_a, v_owner_a, NULL, v_conn_alpha, 'Alpha Guide Rule', 'ACTIVE', 'COMMENT', 'ANY',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['GUIDE'], TRUE, FALSE,
    '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Hi","buttons":[{"label":"Guide","url":"https://biolio.site/alpha"}]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
    ('[{"position":0,"slug":"A' || substr(v_run, 1, 7) || '","label":"Guide","destination_url":"https://biolio.site/alpha"}]')::jsonb, 100
  );
  v_rule_alpha := (v_rule_alpha_res->'rule'->>'id')::uuid;
  v_ver_alpha := (v_rule_alpha_res->'rule'->>'current_version_id')::uuid;
  v_link_alpha := (v_rule_alpha_res->'tracked_links'->0->>'id')::uuid;

  v_rule_beta_res := public.instadm_save_automation_rule(
    v_ws_a, v_owner_a, NULL, v_conn_beta, 'Beta Reel Rule', 'ACTIVE', 'COMMENT', 'ANY',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['REEL'], TRUE, FALSE,
    '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Reel","buttons":[{"label":"Reel","url":"https://biolio.site/beta"}]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
    ('[{"position":0,"slug":"B' || substr(v_run, 1, 7) || '","label":"Reel","destination_url":"https://biolio.site/beta"}]')::jsonb, 100
  );
  v_rule_beta := (v_rule_beta_res->'rule'->>'id')::uuid;
  v_ver_beta := (v_rule_beta_res->'rule'->>'current_version_id')::uuid;
  v_link_beta := (v_rule_beta_res->'tracked_links'->0->>'id')::uuid;

  v_rule_b_res := public.instadm_save_automation_rule(
    v_ws_b, v_owner_b, NULL, v_conn_b, 'Tenant B Rule', 'ACTIVE', 'COMMENT', 'ANY',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['VIP'], TRUE, FALSE,
    '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"B","buttons":[{"label":"B","url":"https://biolio.site/b"}]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
    ('[{"position":0,"slug":"C' || substr(v_run, 1, 7) || '","label":"B","destination_url":"https://biolio.site/b"}]')::jsonb, 100
  );
  v_rule_b := (v_rule_b_res->'rule'->>'id')::uuid;
  v_link_b := (v_rule_b_res->'tracked_links'->0->>'id')::uuid;

  v_contact_alpha := ((public.instadm_touch_contact(v_ws_a, v_conn_alpha, 'ext-a1', 'fan_alpha', NULL, NULL, TRUE, 'comment', TRUE))->'contact'->>'id')::uuid;
  v_contact_beta := ((public.instadm_touch_contact(v_ws_a, v_conn_beta, 'ext-b1', 'fan_beta', NULL, NULL, FALSE, 'comment', TRUE))->'contact'->>'id')::uuid;

  v_in_a := ((public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_alpha, 'instagram', 'sandbox', 'comment', 'i8-alpha-' || v_run,
    'cmt-a-' || v_run, 'dedup-i8-a-' || v_run, '{"text":"GUIDE"}'::jsonb, '{}'::jsonb, TRUE, now(), NULL, TRUE, NULL, 5, 100
  ))->>'inbound_event_id')::uuid;
  v_in_b := ((public.instadm_enqueue_inbound_event_v2(
    v_ws_a, v_conn_beta, 'instagram', 'sandbox', 'comment', 'i8-beta-' || v_run,
    'cmt-b-' || v_run, 'dedup-i8-b-' || v_run, '{"text":"REEL"}'::jsonb, '{}'::jsonb, TRUE, now(), NULL, TRUE, NULL, 5, 100
  ))->>'inbound_event_id')::uuid;

  -- Insert distinct delivery statuses across @alpha (1 SENT, 1 OUTCOME_UNKNOWN, 1 FAILED) and @beta (1 AWAITING_RESPONSE)
  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id, contact_id, contact_external_id,
    trigger_kind, external_event_id, dedup_key, status, stage, created_at
  ) VALUES
    (v_ws_a, v_conn_alpha, v_rule_alpha, v_ver_alpha, v_in_a, v_contact_alpha, 'ext-a1', 'comment', 'ev-i8-1-' || v_run, 'i8-d1-' || v_run, 'SENT', 'COMPLETED', now() - INTERVAL '1 hour'),
    (v_ws_a, v_conn_alpha, v_rule_alpha, v_ver_alpha, v_in_a, v_contact_alpha, 'ext-a1', 'comment', 'ev-i8-2-' || v_run, 'i8-d2-' || v_run, 'OUTCOME_UNKNOWN', 'PENDING', now() - INTERVAL '2 hours'),
    (v_ws_a, v_conn_alpha, v_rule_alpha, v_ver_alpha, v_in_a, v_contact_alpha, 'ext-a1', 'comment', 'ev-i8-3-' || v_run, 'i8-d3-' || v_run, 'FAILED', 'COMPLETED', now() - INTERVAL '3 hours'),
    (v_ws_a, v_conn_beta, v_rule_beta, v_ver_beta, v_in_b, v_contact_beta, 'ext-b1', 'comment', 'ev-i8-4-' || v_run, 'i8-d4-' || v_run, 'AWAITING_RESPONSE', 'AWAITING_FOLLOW', now() - INTERVAL '1 hour');

  -- Tracked link clicks: 2 raw / 1 unique on alpha, 1 unique on beta, 1 on Tenant B
  INSERT INTO public.instadm_link_clicks (workspace_id, link_id, visitor_hash, clicked_at) VALUES
    (v_ws_a, v_link_alpha, 'visitor_same_' || v_run, now() - INTERVAL '10 minutes'),
    (v_ws_a, v_link_alpha, 'visitor_same_' || v_run, now() - INTERVAL '5 minutes'),
    (v_ws_a, v_link_beta, 'visitor_beta_' || v_run, now() - INTERVAL '8 minutes'),
    (v_ws_b, v_link_b, 'visitor_other_' || v_run, now() - INTERVAL '2 minutes');

  -- 1. Combined sandbox view across Workspace A
  v_all := public.instadm_get_workspace_analytics_v2(v_ws_a, 'sandbox', 30, NULL);
  IF (v_all->'totals'->>'triggered')::integer <> 4
     OR (v_all->'totals'->>'sent')::integer <> 1
     OR (v_all->'totals'->>'failed')::integer <> 1
     OR (v_all->'totals'->>'outcomeUnknown')::integer <> 1
     OR (v_all->'totals'->>'awaitingAction')::integer <> 1
     OR (v_all->'totals'->>'clicks')::integer <> 2
     OR (v_all->'totals'->>'totalClicks')::integer <> 3
     OR (v_all->'totals'->>'connectedChannels')::integer <> 2 THEN
    RAISE EXCEPTION 'Workspace A combined sandbox analytics mismatch: %', v_all;
  END IF;

  IF pg_catalog.jsonb_array_length(v_all->'daily') <> 30 THEN
    RAISE EXCEPTION 'Expected 30 daily buckets, got %', pg_catalog.jsonb_array_length(v_all->'daily');
  END IF;

  IF pg_catalog.jsonb_array_length(v_all->'topAutomations') <> 2
     OR pg_catalog.jsonb_array_length(v_all->'topTrackedLinks') <> 2 THEN
    RAISE EXCEPTION 'Expected 2 automations and 2 tracked links in sandbox totals, got %', v_all;
  END IF;

  -- 2. Channel-filtered view for @alpha only
  v_alpha_only := public.instadm_get_workspace_analytics_v2(v_ws_a, 'sandbox', 7, v_conn_alpha);
  IF (v_alpha_only->'totals'->>'triggered')::integer <> 3
     OR (v_alpha_only->'totals'->>'awaitingAction')::integer <> 0
     OR (v_alpha_only->'totals'->>'clicks')::integer <> 1
     OR (v_alpha_only->'totals'->>'totalClicks')::integer <> 2
     OR (v_alpha_only->'totals'->>'connectedChannels')::integer <> 1 THEN
    RAISE EXCEPTION 'Channel-filtered analytics mismatch for alpha: %', v_alpha_only;
  END IF;
  IF pg_catalog.jsonb_array_length(v_alpha_only->'topAutomations') <> 1
     OR (v_alpha_only->'topAutomations'->0->>'id')::uuid <> v_rule_alpha THEN
    RAISE EXCEPTION 'Channel filter must return only Alpha rule, got %', v_alpha_only->'topAutomations';
  END IF;

  -- 3. Cross-tenant connectionId filter returns zero rows cleanly
  v_cross_conn := public.instadm_get_workspace_analytics_v2(v_ws_a, 'sandbox', 30, v_conn_b);
  IF (v_cross_conn->'totals'->>'triggered')::integer <> 0
     OR (v_cross_conn->'totals'->>'clicks')::integer <> 0
     OR (v_cross_conn->'totals'->>'connectedChannels')::integer <> 0 THEN
    RAISE EXCEPTION 'Cross-tenant connectionId must yield strictly empty stats: %', v_cross_conn;
  END IF;

  -- 4. Live mode filter stays strictly isolated from sandbox records
  v_live_only := public.instadm_get_workspace_analytics_v2(v_ws_a, 'live', 30, NULL);
  IF (v_live_only->'totals'->>'triggered')::integer <> 0
     OR (v_live_only->'totals'->>'connectedChannels')::integer <> 1 THEN
    RAISE EXCEPTION 'Live analytics leaked sandbox records: %', v_live_only;
  END IF;
END;
$functional_phase8$;

SELECT 'instadm_phase8_analytics_passed' AS result;

ROLLBACK;
