-- =============================================================================
-- BIOLIO INSTADM PHASE 2 — DATABASE, MULTI-ACCOUNT, QUEUE FENCING & RLS TEST
-- File: supabase/tests/instadm_phase2_rls_and_queues.sql
--
-- Safe transactional test: wraps all mutations in BEGIN ... ROLLBACK.
-- Execute locally ONLY:
--   Get-Content -Raw supabase/tests/instadm_phase2_rls_and_queues.sql |
--     docker exec -i supabase_db_biolio psql -U postgres -d postgres -v ON_ERROR_STOP=1
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i2.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i2.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i2.owner_b', gen_random_uuid()::text, true);
SELECT set_config('biolio.i2.ws_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i2.ws_b', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC SECURITY & PRIVILEGE INVARIANTS
-- =============================================================================
DO $static_checks$
DECLARE
  v_tbl TEXT;
  v_fn TEXT;
  v_unindexed INTEGER;
  v_unindexed_detail TEXT;
BEGIN
  -- 1a. Verify private_integrations schema & all Phase 2 private tables reject anon/authenticated
  IF has_schema_privilege('anon', 'private_integrations', 'USAGE')
     OR has_schema_privilege('authenticated', 'private_integrations', 'USAGE') THEN
    RAISE EXCEPTION 'private_integrations schema must never grant USAGE to anon or authenticated';
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY[
    'oauth_nonces',
    'creator_security',
    'mfa_used_codes',
    'buffer_credentials',
    'instadm_worker_leases',
    'instadm_inbound_queue',
    'instadm_outbound_queue',
    'instadm_rate_windows'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_tables
       WHERE schemaname = 'private_integrations' AND tablename = v_tbl AND rowsecurity = TRUE
    ) THEN
      RAISE EXCEPTION 'Missing or RLS-disabled table private_integrations.%', v_tbl;
    END IF;

    IF has_table_privilege('anon', 'private_integrations.' || v_tbl, 'SELECT')
       OR has_table_privilege('authenticated', 'private_integrations.' || v_tbl, 'SELECT') THEN
      RAISE EXCEPTION 'private_integrations.% leaks SELECT to anon or authenticated', v_tbl;
    END IF;
  END LOOP;

  -- 1b. Verify all Phase 2 public tables enable RLS, deny anon, and deny client writes
  FOREACH v_tbl IN ARRAY ARRAY[
    'instadm_rule_versions',
    'instadm_workspace_invitations',
    'instadm_contacts',
    'instadm_tracked_links',
    'instadm_inbound_events',
    'instadm_deliveries',
    'instadm_delivery_actions',
    'instadm_once_per_contact',
    'instadm_link_clicks',
    'instadm_buffer_integrations',
    'instadm_media_cache',
    'instadm_webhook_status',
    'instadm_audit_logs'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_tables
       WHERE schemaname = 'public' AND tablename = v_tbl AND rowsecurity = TRUE
    ) THEN
      RAISE EXCEPTION 'Missing or RLS-disabled table public.%', v_tbl;
    END IF;

    IF has_table_privilege('anon', 'public.' || v_tbl, 'SELECT')
       OR has_table_privilege('anon', 'public.' || v_tbl, 'INSERT') THEN
      RAISE EXCEPTION 'public.% must deny anon privileges', v_tbl;
    END IF;

    IF has_table_privilege('authenticated', 'public.' || v_tbl, 'INSERT')
       OR has_table_privilege('authenticated', 'public.' || v_tbl, 'UPDATE')
       OR has_table_privilege('authenticated', 'public.' || v_tbl, 'DELETE') THEN
      RAISE EXCEPTION 'public.% must deny direct authenticated INSERT/UPDATE/DELETE', v_tbl;
    END IF;
  END LOOP;

  -- 1c. Invitations token_hash must NOT be selectable by authenticated
  IF has_column_privilege('authenticated', 'public.instadm_workspace_invitations', 'token_hash', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must not have SELECT grant on instadm_workspace_invitations.token_hash';
  END IF;

  -- 1d. Keep Instagram live automation disabled by default
  IF NOT EXISTS (
    SELECT 1 FROM public.feature_flags
     WHERE key = 'feature.instagram_automation_enabled' AND is_enabled = FALSE
  ) THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must stay false after Phase 2 migration';
  END IF;

  -- 1e. Verify every new service_role RPC revokes EXECUTE from anon & authenticated
  FOREACH v_fn IN ARRAY ARRAY[
    'public.instadm_create_rule_version(uuid,uuid,uuid)',
    'public.instadm_issue_oauth_nonce(text,uuid,uuid,text,text,text,integer)',
    'public.instadm_consume_oauth_nonce(text,uuid,uuid,text)',
    'public.instadm_consume_mfa_code(uuid,text,integer)',
    'public.instadm_enqueue_inbound_event(uuid,uuid,text,text,text,text,text,text,jsonb,boolean,timestamptz)',
    'public.instadm_worker_heartbeat(text,text,integer,text)',
    'public.instadm_claim_inbound_jobs(text,integer,integer,text)',
    'public.instadm_complete_inbound_job(uuid,text,uuid,bigint,text)',
    'public.instadm_fail_inbound_job(uuid,text,uuid,bigint,text,text,boolean,integer)',
    'public.instadm_enqueue_outbound_delivery(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text,text,boolean,text,jsonb,text,timestamptz)',
    'public.instadm_release_once_per_contact(uuid,uuid,uuid)',
    'public.instadm_claim_outbound_jobs(text,integer,integer,text)',
    'public.instadm_renew_outbound_lease(uuid,text,uuid,bigint,integer)',
    'public.instadm_acquire_account_rate_slot(uuid,uuid,integer)',
    'public.instadm_reschedule_outbound_rate_limited(uuid,text,uuid,bigint,timestamptz)',
    'public.instadm_finish_outbound_job(uuid,text,uuid,bigint,text,text,text,text,text,text,integer)',
    'public.instadm_reclaim_expired_leases()',
    'public.instadm_replay_dead_letter_jobs(text,uuid[],integer)',
    'public.instadm_get_queue_health(uuid,text)'
  ] LOOP
    IF to_regprocedure(v_fn) IS NULL THEN
      RAISE EXCEPTION 'Missing Phase 2 RPC: %', v_fn;
    END IF;
    IF has_function_privilege('anon', v_fn, 'EXECUTE')
       OR has_function_privilege('authenticated', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'RPC % must not be executable by anon or authenticated', v_fn;
    END IF;
    IF NOT has_function_privilege('service_role', v_fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'RPC % must be executable by service_role', v_fn;
    END IF;
  END LOOP;

  -- 1f. Verify every FK on Phase 2 public & private_integrations tables has a valid,
  --     ready, leading key-column index (ignoring INCLUDE attributes and unrelated partial filters)
  SELECT
    count(*),
    string_agg(
      format(
        '%I.%I.%I (%s)',
        n.nspname,
        cl.relname,
        c.conname,
        (
          SELECT string_agg(att.attname, ', ' ORDER BY ord)
            FROM unnest(c.conkey) WITH ORDINALITY AS fc(attnum, ord)
            JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = fc.attnum
        )
      ),
      '; '
      ORDER BY n.nspname, cl.relname, c.conname
    )
  INTO v_unindexed, v_unindexed_detail
  FROM pg_constraint c
  JOIN pg_class cl ON cl.oid = c.conrelid
  JOIN pg_namespace n ON n.oid = cl.relnamespace
  WHERE c.contype = 'f'
    AND (
      (n.nspname = 'public' AND cl.relname LIKE 'instadm_%')
      OR (n.nspname = 'private_integrations' AND cl.relname IN (
        'oauth_nonces', 'creator_security', 'mfa_used_codes', 'buffer_credentials',
        'instadm_inbound_queue', 'instadm_outbound_queue', 'instadm_rate_windows'
      ))
      OR (n.nspname = 'public' AND cl.relname IN ('user_profiles', 'instagram_connections', 'automation_rules')
        AND EXISTS (
          SELECT 1 FROM pg_attribute fa
           WHERE fa.attrelid = c.conrelid
             AND fa.attnum = ANY(c.conkey)
             AND fa.attname IN ('primary_bio_workspace_id', 'connected_by_user_id', 'created_by', 'current_version_id')
        )
      )
    )
    AND NOT EXISTS (
      SELECT 1
        FROM pg_index i
       WHERE i.indrelid = c.conrelid
         AND i.indisvalid
         AND i.indisready
         AND i.indnkeyatts >= array_length(c.conkey, 1)
         AND (
           SELECT array_agg(k ORDER BY ord)
             FROM unnest(i.indkey) WITH ORDINALITY AS idxcol(k, ord)
            WHERE ord <= array_length(c.conkey, 1)
              AND ord <= i.indnkeyatts
         ) = (
           SELECT array_agg(attnum ORDER BY ord)
             FROM unnest(c.conkey) WITH ORDINALITY AS fkcol(attnum, ord)
         )
         AND (
           i.indpred IS NULL
           OR EXISTS (
             SELECT 1
               FROM pg_attribute na
              WHERE na.attrelid = c.conrelid
                AND na.attnum = ANY(c.conkey)
                AND NOT na.attnotnull
                AND regexp_replace(pg_get_expr(i.indpred, i.indrelid), '^[() ]+|[() ]+$', '', 'g')
                    = format('%I IS NOT NULL', na.attname)
           )
         )
    );
  IF v_unindexed > 0 THEN
    RAISE EXCEPTION 'Found % unindexed foreign keys across Phase 2 tables: %', v_unindexed, v_unindexed_detail;
  END IF;
END
$static_checks$;

-- =============================================================================
-- 2. MULTI-ACCOUNT, IMMUTABLE VERSIONING, NONCE, QUEUES, FENCING & RATE LIMITS
-- =============================================================================
DO $functional$
DECLARE
  v_run TEXT := current_setting('biolio.i2.run_id');
  v_owner_a UUID := current_setting('biolio.i2.owner_a')::uuid;
  v_owner_b UUID := current_setting('biolio.i2.owner_b')::uuid;
  v_ws_a UUID := current_setting('biolio.i2.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i2.ws_b')::uuid;

  v_conn_a1 UUID;
  v_conn_a2 UUID;
  v_conn_a_sbx UUID;
  v_conn_b1 UUID;
  v_conn_b_sbx UUID;
  v_rule_a UUID;
  v_rule_b UUID;
  v_ver_res JSONB;
  v_ver_id UUID;
  v_contact_a UUID;
  v_contact_b UUID;

  v_res JSONB;
  v_in_ev1 UUID;
  v_in_ev2 UUID;
  v_in_job1 UUID;
  v_in_job2 UUID;
  v_in_rec RECORD;
  v_in_rec_stale RECORD;
  v_in_rec_w2 RECORD;

  v_out_enq1 JSONB;
  v_out_enq2 JSONB;
  v_out_enq_once JSONB;
  v_out_deliv1 UUID;
  v_out_deliv2 UUID;
  v_out_job1 UUID;
  v_out_job2 UUID;
  v_out_rec1 RECORD;
  v_out_rec2 RECORD;
  v_slot_res JSONB;
  v_rejected BOOLEAN;
  v_i INTEGER;
BEGIN
  -- Seed two synthetic isolated creator users & workspaces
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES
    (v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i2-a-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()),
    (v_owner_b, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
     'i2-b-' || v_run || '@biolio.invalid', 'unused', now(), now(), now());

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES
    (v_owner_a, 'i2-a-' || v_run || '@biolio.invalid', 'I2 Creator A', 'active'),
    (v_owner_b, 'i2-b-' || v_run || '@biolio.invalid', 'I2 Creator B', 'active')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES
    (v_ws_a, 'I2 Workspace A', v_owner_a, 'i2a-' || substr(v_run, 1, 14), 'active'),
    (v_ws_b, 'I2 Workspace B', v_owner_b, 'i2b-' || substr(v_run, 1, 14), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES
    (v_ws_a, v_owner_a, 'owner', 'active'),
    (v_ws_b, v_owner_b, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);
  PERFORM public.project_workspace_entitlements(v_ws_b);

  -- 2a. Multi-account connection per workspace + Sandbox vs Live isolation
  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, account_type, status, hourly_ceiling
  ) VALUES
    (v_ws_a, 'instagram', 'live', 'instagram_login', 'live-ig-a1-' || v_run, 'creator_a1', 'CREATOR', 'connected', 100),
    (v_ws_a, 'instagram', 'live', 'facebook_login', 'live-ig-a2-' || v_run, 'creator_a2', 'BUSINESS', 'connected', 100),
    (v_ws_a, 'instagram', 'sandbox', 'sandbox', 'live-ig-a1-' || v_run, 'sandbox_a1', 'CREATOR', 'connected', 3),
    (v_ws_b, 'instagram', 'live', 'instagram_login', 'live-ig-b1-' || v_run, 'creator_b1', 'CREATOR', 'connected', 100),
    (v_ws_b, 'instagram', 'sandbox', 'sandbox', 'live-ig-b1-' || v_run, 'sandbox_b1', 'CREATOR', 'connected', 10);

  SELECT id INTO v_conn_a1 FROM public.instagram_connections WHERE workspace_id = v_ws_a AND ig_user_id = 'live-ig-a1-' || v_run AND provider_mode = 'live';
  SELECT id INTO v_conn_a2 FROM public.instagram_connections WHERE workspace_id = v_ws_a AND ig_user_id = 'live-ig-a2-' || v_run AND provider_mode = 'live';
  SELECT id INTO v_conn_a_sbx FROM public.instagram_connections WHERE workspace_id = v_ws_a AND provider_mode = 'sandbox';
  SELECT id INTO v_conn_b1 FROM public.instagram_connections WHERE workspace_id = v_ws_b AND provider_mode = 'live';
  SELECT id INTO v_conn_b_sbx FROM public.instagram_connections WHERE workspace_id = v_ws_b AND provider_mode = 'sandbox';

  -- Duplicate external account across workspaces in the same live mode must fail cleanly
  v_rejected := FALSE;
  BEGIN
    INSERT INTO public.instagram_connections (
      workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username, status
    ) VALUES (
      v_ws_b, 'instagram', 'live', 'instagram_login', 'live-ig-a1-' || v_run, 'hijack', 'connected'
    );
  EXCEPTION WHEN unique_violation THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Same live ig_user_id must not be insertable in a second workspace';
  END IF;

  -- 2b. Automation rules: live rules remain MODULE_LOCKED while sandbox rules work & version cleanly
  v_rejected := FALSE;
  BEGIN
    INSERT INTO public.automation_rules (
      workspace_id, instagram_connection_id, name, status, trigger_type, post_scope,
      conversa_match_mode, keywords, private_message_template, response_config, created_by
    ) VALUES (
      v_ws_b, v_conn_b1, 'Blocked Live Rule', 'ACTIVE', 'MESSAGE', 'ANY',
      'ANYTHING', ARRAY[]::text[], 'Blocked', '{"message":{"text":"Blocked"}}'::jsonb, v_owner_b
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM LIKE '%MODULE_LOCKED%' THEN
      v_rejected := TRUE;
    END IF;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Live automation rule insert must fail with MODULE_LOCKED while ig_state=locked';
  END IF;

  INSERT INTO public.automation_rules (
    workspace_id, instagram_connection_id, name, status, trigger_type, post_scope,
    conversa_match_mode, keywords, private_message_template, response_config, created_by
  ) VALUES (
    v_ws_a, v_conn_a_sbx, 'Rule A Guide', 'ACTIVE', 'COMMENT', 'NEXT_POST',
    'KEYWORDS', ARRAY['guide'], 'Here is your guide', '{"message":{"text":"Here is your guide"}}'::jsonb, v_owner_a
  ) RETURNING id INTO v_rule_a;

  INSERT INTO public.automation_rules (
    workspace_id, instagram_connection_id, name, status, trigger_type, post_scope,
    conversa_match_mode, keywords, private_message_template, response_config, created_by
  ) VALUES (
    v_ws_b, v_conn_b_sbx, 'Rule B Secret', 'ACTIVE', 'MESSAGE', 'ANY',
    'ANYTHING', ARRAY[]::text[], 'Secret B DM', '{"message":{"text":"Secret B DM"}}'::jsonb, v_owner_b
  ) RETURNING id INTO v_rule_b;

  PERFORM public.instadm_create_rule_version(v_rule_b, v_ws_b, v_owner_b);

  v_ver_res := public.instadm_create_rule_version(v_rule_a, v_ws_a, v_owner_a);
  IF COALESCE((v_ver_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Failed to create rule version: %', v_ver_res;
  END IF;
  v_ver_id := (v_ver_res->>'version_id')::uuid;

  -- Updating an immutable rule version must fail
  v_rejected := FALSE;
  BEGIN
    UPDATE public.instadm_rule_versions SET keywords = ARRAY['hacked'] WHERE id = v_ver_id;
  EXCEPTION WHEN OTHERS THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'instadm_rule_versions must reject UPDATE';
  END IF;

  -- Direct DELETE of rule version while rule exists must fail
  v_rejected := FALSE;
  BEGIN
    DELETE FROM public.instadm_rule_versions WHERE id = v_ver_id;
  EXCEPTION WHEN OTHERS THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'instadm_rule_versions must reject direct DELETE while parent rule exists';
  END IF;

  -- 2c. Single-use OAuth nonce issue, consume, and replay/hijack rejection
  v_res := public.instadm_issue_oauth_nonce(
    repeat('a', 64), v_ws_a, v_owner_a, 'instagram', 'instagram_login', '/dashboard/automation/accounts', 600
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Failed to issue OAuth nonce: %', v_res;
  END IF;

  -- Wrong user must fail binding check without consuming
  v_res := public.instadm_consume_oauth_nonce(repeat('a', 64), v_ws_a, v_owner_b, 'instagram');
  IF (v_res->>'code') <> 'NONCE_BINDING_MISMATCH' THEN
    RAISE EXCEPTION 'Wrong user must trigger NONCE_BINDING_MISMATCH, got %', v_res;
  END IF;

  -- Right user consumes once
  v_res := public.instadm_consume_oauth_nonce(repeat('a', 64), v_ws_a, v_owner_a, 'instagram');
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Valid OAuth nonce consume failed: %', v_res;
  END IF;

  -- Replay immediately fails
  v_res := public.instadm_consume_oauth_nonce(repeat('a', 64), v_ws_a, v_owner_a, 'instagram');
  IF (v_res->>'code') <> 'NONCE_ALREADY_CONSUMED' THEN
    RAISE EXCEPTION 'Replayed OAuth nonce must return NONCE_ALREADY_CONSUMED, got %', v_res;
  END IF;

  -- 2d. MFA single-use code guard
  IF public.instadm_consume_mfa_code(v_owner_a, 'hash-123456', 120) IS NOT TRUE THEN
    RAISE EXCEPTION 'First MFA code consume must succeed';
  END IF;
  IF public.instadm_consume_mfa_code(v_owner_a, 'hash-123456', 120) IS NOT FALSE THEN
    RAISE EXCEPTION 'Replayed MFA code must be rejected';
  END IF;

  -- 2e. Transactional inbound enqueue + atomic dedup + two-worker SKIP LOCKED + lease fencing
  v_res := public.instadm_enqueue_inbound_event(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'comment',
    'live-ig-a1-' || v_run, 'cmt-1-' || v_run, 'dedup-in-1-' || v_run,
    '{"text":"guide please"}'::jsonb, FALSE, now()
  );
  IF COALESCE((v_res->>'duplicate')::boolean, TRUE) IS NOT FALSE THEN
    RAISE EXCEPTION 'First inbound enqueue should not be duplicate: %', v_res;
  END IF;
  v_in_ev1 := (v_res->>'inbound_event_id')::uuid;
  v_in_job1 := (v_res->>'job_id')::uuid;

  -- Duplicate dedup_key is atomically ignored
  v_res := public.instadm_enqueue_inbound_event(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'comment',
    'live-ig-a1-' || v_run, 'cmt-1-' || v_run, 'dedup-in-1-' || v_run,
    '{"text":"guide please"}'::jsonb, FALSE, now()
  );
  IF COALESCE((v_res->>'duplicate')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Duplicate inbound dedup_key must report duplicate=true: %', v_res;
  END IF;

  -- Live unverified webhook enqueue must fail closed
  v_rejected := FALSE;
  BEGIN
    PERFORM public.instadm_enqueue_inbound_event(
      v_ws_a, v_conn_a1, 'instagram', 'live', 'comment',
      'live-ig-a1-' || v_run, 'cmt-live-' || v_run, 'dedup-live-' || v_run,
      '{}'::jsonb, FALSE, now()
    );
  EXCEPTION WHEN OTHERS THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Live webhook without verified signature must be rejected';
  END IF;

  -- Second distinct inbound event for worker claiming
  v_res := public.instadm_enqueue_inbound_event(
    v_ws_a, v_conn_a_sbx, 'instagram', 'sandbox', 'story_reply',
    'live-ig-a1-' || v_run, 'story-2-' || v_run, 'dedup-in-2-' || v_run,
    '{"text":"link"}'::jsonb, FALSE, now()
  );
  v_in_ev2 := (v_res->>'inbound_event_id')::uuid;
  v_in_job2 := (v_res->>'job_id')::uuid;

  -- Worker 1 claims 1st job
  SELECT * INTO v_in_rec FROM public.instadm_claim_inbound_jobs('worker-1', 1, 5, 'host-1') LIMIT 1;
  IF v_in_rec.id IS NULL OR v_in_rec.fence_token <> 1 THEN
    RAISE EXCEPTION 'Worker 1 claim failed or invalid initial fence_token';
  END IF;

  -- Worker 2 skips locked 1st job and claims strictly 2nd distinct job
  SELECT * INTO v_in_rec_w2 FROM public.instadm_claim_inbound_jobs('worker-2', 5, 60, 'host-2') LIMIT 1;
  IF v_in_rec_w2.id IS NULL OR v_in_rec_w2.id = v_in_rec.id THEN
    RAISE EXCEPTION 'SKIP LOCKED must partition distinct jobs between worker-1 and worker-2';
  END IF;

  -- Simulate stale expired lease on worker-1's job and Worker 2 stealing with higher fence_token
  UPDATE private_integrations.instadm_inbound_queue
     SET lease_expires_at = pg_catalog.clock_timestamp() - interval '1 second'
   WHERE id = v_in_rec.id;

  SELECT * INTO v_in_rec_stale FROM public.instadm_claim_inbound_jobs('worker-2', 1, 60, 'host-2') LIMIT 1;
  IF v_in_rec_stale.id <> v_in_rec.id OR v_in_rec_stale.fence_token <> 2 THEN
    RAISE EXCEPTION 'Expired job should reclaim with fence_token=2';
  END IF;

  -- Stale worker-1 trying to complete with fence_token=1 MUST fail with LEASE_FENCE_LOST
  v_res := public.instadm_complete_inbound_job(v_in_rec.id, 'worker-1', v_in_rec.lease_token, v_in_rec.fence_token, 'processed');
  IF (v_res->>'ok')::boolean IS NOT FALSE OR (v_res->>'code') <> 'LEASE_FENCE_LOST' THEN
    RAISE EXCEPTION 'Stale worker completion must fail fence check, got %', v_res;
  END IF;

  -- Fresh worker-2 completes both jobs cleanly
  v_res := public.instadm_complete_inbound_job(v_in_rec_stale.id, 'worker-2', v_in_rec_stale.lease_token, v_in_rec_stale.fence_token, 'processed');
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Fresh worker completion failed: %', v_res;
  END IF;

  -- Fail job 2 permanently -> moves to dead_letter -> replay moves cleanly back to ready
  v_res := public.instadm_fail_inbound_job(v_in_rec_w2.id, 'worker-2', v_in_rec_w2.lease_token, v_in_rec_w2.fence_token, 'BAD_PAYLOAD', 'boom', FALSE, 1);
  IF (v_res->>'status') <> 'dead_letter' THEN
    RAISE EXCEPTION 'Non-retryable inbound failure must dead-letter immediately, got %', v_res;
  END IF;

  v_res := public.instadm_replay_dead_letter_jobs('inbound', ARRAY[v_in_rec_w2.id], 10);
  IF COALESCE((v_res->>'replayed')::integer, 0) <> 1 THEN
    RAISE EXCEPTION 'Dead-letter replay expected 1 job replayed, got %', v_res;
  END IF;

  -- 2f. Contacts, Once-per-Contact, Outbound Queue, Outcome Unknown Non-Retry & 750/hr Rate Window
  INSERT INTO public.instadm_contacts (workspace_id, connection_id, external_user_id, username)
  VALUES
    (v_ws_a, v_conn_a_sbx, 'ig-sender-1', 'sender_one'),
    (v_ws_a, v_conn_a_sbx, 'ig-sender-2', 'sender_two');

  SELECT id INTO v_contact_a FROM public.instadm_contacts WHERE connection_id = v_conn_a_sbx AND external_user_id = 'ig-sender-1';
  SELECT id INTO v_contact_b FROM public.instadm_contacts WHERE connection_id = v_conn_a_sbx AND external_user_id = 'ig-sender-2';

  -- Contact 1 enqueues outbound delivery #1
  v_out_enq1 := public.instadm_enqueue_outbound_delivery(
    v_ws_a, v_conn_a_sbx, v_rule_a, v_ver_id, v_in_ev1,
    v_contact_a, 'ig-sender-1', 'comment', 'cmt-1-' || v_run, 'out-dedup-1-' || v_run,
    TRUE, 'guide', '{"text":"hello"}'::jsonb
  );
  IF COALESCE((v_out_enq1->>'skipped')::boolean, TRUE) IS NOT FALSE THEN
    RAISE EXCEPTION 'First delivery for contact 1 must enqueue: %', v_out_enq1;
  END IF;
  v_out_deliv1 := (v_out_enq1->>'delivery_id')::uuid;
  v_out_job1 := (v_out_enq1->>'job_id')::uuid;

  -- Contact 1 second trigger for same rule must atomically SKIP due to ONCE_PER_CONTACT
  v_out_enq_once := public.instadm_enqueue_outbound_delivery(
    v_ws_a, v_conn_a_sbx, v_rule_a, v_ver_id, v_in_ev2,
    v_contact_a, 'ig-sender-1', 'comment', 'cmt-second-' || v_run, 'out-dedup-once-' || v_run,
    TRUE, 'guide', '{"text":"hello"}'::jsonb
  );
  IF COALESCE((v_out_enq_once->>'skipped')::boolean, FALSE) IS NOT TRUE
     OR (v_out_enq_once->>'reason') <> 'ONCE_PER_CONTACT' THEN
    RAISE EXCEPTION 'Second trigger for same rule+contact must skip with ONCE_PER_CONTACT, got %', v_out_enq_once;
  END IF;

  -- Contact 2 enqueues outbound delivery #2 for outcome_unknown test
  v_out_enq2 := public.instadm_enqueue_outbound_delivery(
    v_ws_a, v_conn_a_sbx, v_rule_a, v_ver_id, v_in_ev2,
    v_contact_b, 'ig-sender-2', 'postback', 'pb-1-' || v_run, 'out-dedup-2-' || v_run,
    TRUE, 'guide', '{"text":"hello2"}'::jsonb
  );
  v_out_deliv2 := (v_out_enq2->>'delivery_id')::uuid;
  v_out_job2 := (v_out_enq2->>'job_id')::uuid;

  -- Live account stays fail-closed disabled (AUTOMATION_DISABLED)
  v_slot_res := public.instadm_acquire_account_rate_slot(v_conn_a1, v_out_deliv1, 750);
  IF (v_slot_res->>'code') <> 'AUTOMATION_DISABLED' THEN
    RAISE EXCEPTION 'Live Instagram account must stay AUTOMATION_DISABLED, got %', v_slot_res;
  END IF;

  -- Sandbox connection rate-window test (hourly_ceiling = 3)
  FOR v_i IN 1..3 LOOP
    v_slot_res := public.instadm_acquire_account_rate_slot(v_conn_a_sbx, v_out_deliv1, 750);
    IF COALESCE((v_slot_res->>'allowed')::boolean, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'Expected sandbox rate slot %/3 to succeed: %', v_i, v_slot_res;
    END IF;
  END LOOP;
  v_slot_res := public.instadm_acquire_account_rate_slot(v_conn_a_sbx, v_out_deliv1, 750);
  IF (v_slot_res->>'code') <> 'HOURLY_RATE_LIMIT_REACHED' THEN
    RAISE EXCEPTION '4th send within hourly_ceiling=3 must return HOURLY_RATE_LIMIT_REACHED, got %', v_slot_res;
  END IF;

  -- Claim both outbound jobs & verify outcome_unknown is NOT retried and NOT replayed
  SELECT * INTO v_out_rec1 FROM public.instadm_claim_outbound_jobs('worker-out', 1, 60, 'host-1') LIMIT 1;
  SELECT * INTO v_out_rec2 FROM public.instadm_claim_outbound_jobs('worker-out', 1, 60, 'host-1') LIMIT 1;

  -- Reschedule job 1 due to rate limit without burning attempt_count
  v_res := public.instadm_reschedule_outbound_rate_limited(
    v_out_rec1.id, 'worker-out', v_out_rec1.lease_token, v_out_rec1.fence_token, pg_catalog.clock_timestamp() + interval '30 seconds'
  );
  IF COALESCE((v_res->>'ok')::boolean, FALSE) IS NOT TRUE THEN
    RAISE EXCEPTION 'Rate-limit reschedule failed: %', v_res;
  END IF;
  IF (SELECT attempt_count FROM private_integrations.instadm_outbound_queue WHERE id = v_out_rec1.id) <> 0 THEN
    RAISE EXCEPTION 'Rate-limit reschedule must preserve remaining attempt budget (reset attempt_count back by 1)';
  END IF;

  -- Finish job 2 with outcome_unknown
  v_res := public.instadm_finish_outbound_job(
    v_out_rec2.id, 'worker-out', v_out_rec2.lease_token, v_out_rec2.fence_token,
    'outcome_unknown', NULL, NULL, 'META_TIMEOUT', 'Socket hung after POST', NULL, 30
  );
  IF (v_res->>'queue_status') <> 'outcome_unknown' OR (v_res->>'delivery_status') <> 'OUTCOME_UNKNOWN' THEN
    RAISE EXCEPTION 'Expected outcome_unknown / OUTCOME_UNKNOWN, got %', v_res;
  END IF;

  -- Replay dead_letter must NEVER pick up outcome_unknown
  v_res := public.instadm_replay_dead_letter_jobs('outbound', ARRAY[v_out_rec2.id], 10);
  IF COALESCE((v_res->>'replayed')::integer, -1) <> 0 THEN
    RAISE EXCEPTION 'Normal dead-letter replay must never auto-replay outcome_unknown jobs, got %', v_res;
  END IF;

  -- Tracked link & click attribution insert
  INSERT INTO public.instadm_tracked_links (workspace_id, rule_id, position, slug, label, destination_url)
  VALUES (v_ws_a, v_rule_a, 0, 'AbCdEf234', 'Open Guide', 'https://biolio.site/guide');

  INSERT INTO public.instadm_link_clicks (workspace_id, link_id, delivery_id, visitor_hash)
  SELECT v_ws_a, id, v_out_deliv1, 'visitor-hmac-1'
    FROM public.instadm_tracked_links WHERE rule_id = v_rule_a AND position = 0;

  INSERT INTO public.instadm_audit_logs (workspace_id, actor_user_id, action, target_type, target_id)
  VALUES (v_ws_a, v_owner_a, 'automation.created', 'automation', v_rule_a::text);

  INSERT INTO public.instadm_workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
  VALUES (v_ws_a, 'invitee-' || v_run || '@biolio.invalid', 'editor', 'tokhash-' || v_run, v_owner_a, now() + interval '7 days');

  -- Expired exhausted-lease reaper check
  UPDATE private_integrations.instadm_inbound_queue
     SET status = 'leased',
         lease_owner = 'dead-worker',
         lease_expires_at = pg_catalog.clock_timestamp() - interval '10 seconds',
         attempt_count = max_attempts
   WHERE id = v_in_job2;

  v_res := public.instadm_reclaim_expired_leases();
  IF COALESCE((v_res->>'reclaimed_inbound')::integer, 0) < 1 THEN
    RAISE EXCEPTION 'Expired exhausted lease reaper should dead-letter abandoned job: %', v_res;
  END IF;
END
$functional$;

-- =============================================================================
-- 3. STRICT AUTHENTICATED TENANT ISOLATION CHECKS (Owner A vs Owner B)
-- =============================================================================
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.i2.owner_a'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.i2.owner_a'), 'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $rls_owner_a$
DECLARE
  v_ws_a UUID := current_setting('biolio.i2.ws_a')::uuid;
  v_ws_b UUID := current_setting('biolio.i2.ws_b')::uuid;
  v_denied BOOLEAN;
BEGIN
  -- Owner A can read all 3 own IG connections (2 live + 1 sandbox) and 0 of Owner B
  IF (SELECT count(*) FROM public.instagram_connections WHERE workspace_id = v_ws_a) <> 3 THEN
    RAISE EXCEPTION 'Owner A must see 3 workspace Instagram connections';
  END IF;
  IF (SELECT count(*) FROM public.instagram_connections WHERE workspace_id = v_ws_b) <> 0 THEN
    RAISE EXCEPTION 'Owner A must NOT see Owner B Instagram connections';
  END IF;

  -- Owner A sees own contacts, deliveries, rule versions, tracked links, clicks, audit logs & 0 of Owner B
  IF (SELECT count(*) FROM public.instadm_rule_versions WHERE workspace_id = v_ws_a) <> 1
     OR (SELECT count(*) FROM public.instadm_rule_versions WHERE workspace_id = v_ws_b) <> 0 THEN
    RAISE EXCEPTION 'Rule version RLS tenant isolation failed';
  END IF;
  IF (SELECT count(*) FROM public.instadm_contacts WHERE workspace_id = v_ws_a) <> 2
     OR (SELECT count(*) FROM public.instadm_contacts WHERE workspace_id = v_ws_b) <> 0 THEN
    RAISE EXCEPTION 'Contacts RLS tenant isolation failed';
  END IF;
  IF (SELECT count(*) FROM public.instadm_deliveries WHERE workspace_id = v_ws_a) < 2
     OR (SELECT count(*) FROM public.instadm_deliveries WHERE workspace_id = v_ws_b) <> 0 THEN
    RAISE EXCEPTION 'Deliveries RLS tenant isolation failed';
  END IF;
  IF (SELECT count(*) FROM public.instadm_link_clicks WHERE workspace_id = v_ws_a) <> 1
     OR (SELECT count(*) FROM public.instadm_link_clicks WHERE workspace_id = v_ws_b) <> 0 THEN
    RAISE EXCEPTION 'Link clicks RLS tenant isolation failed';
  END IF;
  IF (SELECT count(*) FROM public.instadm_audit_logs WHERE workspace_id = v_ws_a) <> 1 THEN
    RAISE EXCEPTION 'Workspace audit logs RLS check failed';
  END IF;
  IF (SELECT count(*) FROM public.instadm_workspace_invitations WHERE workspace_id = v_ws_a) <> 1 THEN
    RAISE EXCEPTION 'Workspace admin should read open invitation non-secret columns';
  END IF;

  -- Authenticated user cannot SELECT private_integrations queues or OAuth nonces
  v_denied := FALSE;
  BEGIN
    PERFORM count(*) FROM private_integrations.instadm_outbound_queue;
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated role accessed private_integrations.instadm_outbound_queue';
  END IF;

  -- Authenticated user cannot call server-only queue RPCs
  v_denied := FALSE;
  BEGIN
    PERFORM public.instadm_claim_outbound_jobs('rogue-worker', 1, 60, NULL);
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := TRUE;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'authenticated role must not invoke instadm_claim_outbound_jobs';
  END IF;
END
$rls_owner_a$;

RESET ROLE;

-- Test Owner B cannot read Owner A's rows OR Owner A's invitations
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.i2.owner_b'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.i2.owner_b'), 'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $rls_owner_b$
DECLARE
  v_ws_a UUID := current_setting('biolio.i2.ws_a')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.instadm_contacts WHERE workspace_id = v_ws_a) <> 0
     OR (SELECT count(*) FROM public.instadm_deliveries WHERE workspace_id = v_ws_a) <> 0
     OR (SELECT count(*) FROM public.instadm_workspace_invitations WHERE workspace_id = v_ws_a) <> 0
     OR (SELECT count(*) FROM public.instadm_audit_logs WHERE workspace_id = v_ws_a) <> 0 THEN
    RAISE EXCEPTION 'Owner B leaked access to Owner A InstaDM workspace rows';
  END IF;
END
$rls_owner_b$;

RESET ROLE;

-- Verify cascading automation_rules DELETE cleans up immutable instadm_rule_versions safely during workspace closure
DELETE FROM public.automation_rules WHERE workspace_id = current_setting('biolio.i2.ws_a')::uuid;
DO $cascade_check$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.instadm_rule_versions
     WHERE workspace_id = current_setting('biolio.i2.ws_a')::uuid
  ) THEN
    RAISE EXCEPTION 'Parent automation_rules cascade should remove rule versions cleanly';
  END IF;
END
$cascade_check$;

SELECT 'instadm_phase2_rls_and_queues_passed' AS result;

ROLLBACK;
