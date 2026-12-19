-- =============================================================================
-- BIOLIO INSTADM PHASE 10.7 SQL FIXTURE — ANALYTICS UTC MIDNIGHT BOUNDARY
-- File: supabase/tests/instadm_phase10_analytics_utc.sql
-- =============================================================================

BEGIN;

SELECT set_config('test.p10a_stamp', pg_catalog.replace(pg_catalog.gen_random_uuid()::TEXT, '-', ''), true);

DO $$
DECLARE
  v_stamp TEXT := current_setting('test.p10a_stamp');
  v_owner UUID := pg_catalog.gen_random_uuid();
  v_ws UUID := pg_catalog.gen_random_uuid();
  v_conn UUID;
  v_rule_res JSONB;
  v_rule UUID;
  v_ver UUID;
  v_contact UUID;
  v_in_1 UUID;
  v_in_2 UUID;
  v_today_utc DATE := (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_start_day DATE := v_today_utc - 6;
  v_start_ts TIMESTAMPTZ := (v_start_day::timestamp AT TIME ZONE 'UTC');
  v_analytics JSONB;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at)
  VALUES (v_owner, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'p10a-' || v_stamp || '@biolio.invalid', 'x', NOW(), NOW(), NOW());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES (v_owner, 'p10a-' || v_stamp || '@biolio.invalid', 'P10A Owner', 'active')
  ON CONFLICT (id) DO UPDATE SET account_status = 'active';

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES (v_ws, 'P10A WS', v_owner, 'p10an-' || pg_catalog.substr(v_stamp, 1, 10), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws, v_owner, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws);

  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, status, hourly_ceiling
  ) VALUES (
    v_ws, 'instagram', 'sandbox', 'sandbox', 'p10a-' || v_stamp, 'p10a_user', 'connected', 50
  ) RETURNING id INTO v_conn;

  v_rule_res := public.instadm_save_automation_rule(
    v_ws, v_owner, NULL, v_conn, 'UTC Boundary Rule', 'ACTIVE', 'COMMENT', 'ANY',
    ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['UTC'], TRUE, FALSE,
    '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Hi","buttons":[]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
    '[]'::jsonb, 100
  );
  v_rule := (v_rule_res->'rule'->>'id')::uuid;
  v_ver := (v_rule_res->'rule'->>'current_version_id')::uuid;
  v_contact := ((public.instadm_touch_contact(v_ws, v_conn, 'ext-utc', 'utc_fan', NULL, NULL, TRUE, 'comment', TRUE))->'contact'->>'id')::uuid;

  v_in_1 := ((public.instadm_enqueue_inbound_event_v2(
    v_ws, v_conn, 'instagram', 'sandbox', 'comment', 'p10a-' || v_stamp,
    'evt_in_1_' || v_stamp, 'instagram:sandbox:' || v_conn::text || ':comment:u1_' || v_stamp,
    '{"text":"UTC"}'::jsonb, '{}'::jsonb, TRUE, now(), NULL, TRUE, NULL, 5, 100
  ))->>'inbound_event_id')::uuid;
  v_in_2 := ((public.instadm_enqueue_inbound_event_v2(
    v_ws, v_conn, 'instagram', 'sandbox', 'comment', 'p10a-' || v_stamp,
    'evt_in_2_' || v_stamp, 'instagram:sandbox:' || v_conn::text || ':comment:u2_' || v_stamp,
    '{"text":"UTC"}'::jsonb, '{}'::jsonb, TRUE, now(), NULL, TRUE, NULL, 5, 100
  ))->>'inbound_event_id')::uuid;

  -- Inside oldest UTC bucket at 00:00:01 UTC -> MUST be counted
  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id, contact_id, contact_external_id,
    trigger_kind, external_event_id, dedup_key, status, stage, created_at
  ) VALUES (
    v_ws, v_conn, v_rule, v_ver, v_in_1, v_contact, 'ext-utc',
    'comment', 'ev_in_' || v_stamp, 'dk_in_' || v_stamp, 'SENT', 'COMPLETED',
    v_start_ts + INTERVAL '1 second'
  );

  -- 1 second before oldest UTC bucket -> MUST be excluded
  INSERT INTO public.instadm_deliveries (
    workspace_id, connection_id, rule_id, rule_version_id, inbound_event_id, contact_id, contact_external_id,
    trigger_kind, external_event_id, dedup_key, status, stage, created_at
  ) VALUES (
    v_ws, v_conn, v_rule, v_ver, v_in_2, v_contact, 'ext-utc',
    'comment', 'ev_out_' || v_stamp, 'dk_out_' || v_stamp, 'SENT', 'COMPLETED',
    v_start_ts - INTERVAL '1 second'
  );

  v_analytics := public.instadm_get_workspace_analytics_v2(v_ws, 'sandbox', 7, v_conn);

  IF pg_catalog.jsonb_array_length(v_analytics->'daily') <> 7 THEN
    RAISE EXCEPTION 'Expected 7 UTC daily buckets, got %', pg_catalog.jsonb_array_length(v_analytics->'daily');
  END IF;

  IF (v_analytics->'totals'->>'triggered')::integer <> 1 THEN
    RAISE EXCEPTION 'Expected strictly 1 triggered delivery inside UTC window, got %', v_analytics->'totals';
  END IF;

  IF (v_analytics->'daily'->0->>'date') <> pg_catalog.to_char(v_start_day, 'YYYY-MM-DD')
     OR (v_analytics->'daily'->0->>'triggered')::integer <> 1 THEN
    RAISE EXCEPTION 'Oldest UTC bucket failed boundary alignment: %', v_analytics->'daily'->0;
  END IF;
END;
$$;

SELECT 'instadm_phase10_analytics_utc_passed' AS result;

ROLLBACK;
