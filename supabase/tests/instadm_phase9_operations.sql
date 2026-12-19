-- =============================================================================
-- BIOLIO INSTADM PHASE 9 — MAINTENANCE ORCHESTRATOR & OPERATIONS SQL SUITE
-- File: supabase/tests/instadm_phase9_operations.sql
--
-- Transactional verification inside ROLLBACK-wrapped psql (ON_ERROR_STOP=1).
-- Zero persistent side effects on the local Supabase database.
-- =============================================================================

BEGIN;

SELECT set_config('biolio.i9.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.i9.owner_a', gen_random_uuid()::text, true);
SELECT set_config('biolio.i9.admin_u', gen_random_uuid()::text, true);
SELECT set_config('biolio.i9.ws_a', gen_random_uuid()::text, true);

-- =============================================================================
-- 1. STATIC SECURITY, FLAGS, LEAST-PRIVILEGE RPCs & NON-PARTIAL FK INDEX CHECKS
-- =============================================================================
DO $static_phase9$
DECLARE
  v_live_flag BOOLEAN;
  v_webhook_flag BOOLEAN;
  v_dup_fn RECORD;
  v_fn RECORD;
  v_priv_tbl TEXT;
  v_tbl RECORD;
  v_unindexed RECORD;
  v_task_count INTEGER;
BEGIN
  -- Pilot safety invariants remain FALSE
  SELECT is_enabled INTO v_live_flag
    FROM public.feature_flags
   WHERE key = 'feature.instagram_automation_enabled';
  IF v_live_flag IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must stay FALSE';
  END IF;

  SELECT is_enabled INTO v_webhook_flag
    FROM public.feature_flags
   WHERE key = 'feature.instagram_webhook_ingestion_enabled';
  IF v_webhook_flag IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'feature.instagram_webhook_ingestion_enabled must stay FALSE';
  END IF;

  -- Every Phase 9 (and modified Phase 4) RPC must have strictly 1 unambiguous signature
  FOR v_dup_fn IN
    SELECT p.proname, pg_catalog.count(*)::INTEGER AS cnt
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'instadm_claim_maintenance_task',
         'instadm_renew_maintenance_lease',
         'instadm_complete_maintenance_task',
         'instadm_reclaim_expired_maintenance_leases',
         'instadm_cleanup_expired_auth_and_invites',
         'instadm_reconcile_meta_data_deletion_requests',
         'instadm_list_maintenance_overview',
         'instadm_claim_token_refresh_candidates',
         'instadm_record_token_refresh_failure',
         'instadm_list_and_claim_buffer_rotation',
         'instadm_rotate_buffer_credential',
         'instadm_get_keyring_rotation_status',
         'instadm_rotate_instagram_credentials',
         'instadm_update_connection_diagnostics',
         'instadm_get_queue_health',
         'instadm_disconnect_instagram_connection',
         'instadm_process_meta_deauthorize',
         'instadm_process_meta_data_deletion',
         'instadm_cleanup_closed_workspace',
         'instadm_purge_expired_inbound_events',
         'instadm_run_privacy_retention_cleanup',
         'instadm_reserve_media_upload',
         'instadm_finalize_media_upload',
         'instadm_claim_stale_media_upload_intents',
         'instadm_release_failed_media_upload_intents',
         'instadm_delete_media_upload_intents',
         'instadm_get_or_init_notification_preferences',
         'instadm_upsert_notification_preferences',
         'instadm_claim_notification_delivery',
         'instadm_finalize_notification_delivery',
         'instadm_purge_old_notification_deliveries'
       )
     GROUP BY p.proname
    HAVING pg_catalog.count(*) <> 1
  LOOP
    RAISE EXCEPTION 'Expected strictly 1 overload for %, found %', v_dup_fn.proname, v_dup_fn.cnt;
  END LOOP;

  -- All Stage 9.1 & 9.2 RPCs must exist, lock search_path = '', and restrict EXECUTE to service_role
  SELECT pg_catalog.count(*)::INTEGER INTO v_task_count
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname IN (
       'instadm_claim_maintenance_task',
       'instadm_renew_maintenance_lease',
       'instadm_complete_maintenance_task',
       'instadm_reclaim_expired_maintenance_leases',
       'instadm_cleanup_expired_auth_and_invites',
       'instadm_reconcile_meta_data_deletion_requests',
       'instadm_list_maintenance_overview',
       'instadm_claim_token_refresh_candidates',
       'instadm_record_token_refresh_failure',
       'instadm_list_and_claim_buffer_rotation',
       'instadm_rotate_buffer_credential',
       'instadm_get_keyring_rotation_status'
     );
  IF v_task_count <> 12 THEN
    RAISE EXCEPTION 'Expected 12 Stage 9.1–9.2 RPCs, found %', v_task_count;
  END IF;

  FOR v_fn IN
    SELECT p.oid::regprocedure::text AS sig, p.prosecdef, p.proconfig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname IN (
         'instadm_claim_maintenance_task',
         'instadm_renew_maintenance_lease',
         'instadm_complete_maintenance_task',
         'instadm_reclaim_expired_maintenance_leases',
         'instadm_cleanup_expired_auth_and_invites',
         'instadm_reconcile_meta_data_deletion_requests',
         'instadm_list_maintenance_overview',
         'instadm_claim_token_refresh_candidates',
         'instadm_record_token_refresh_failure',
         'instadm_list_and_claim_buffer_rotation',
         'instadm_rotate_buffer_credential',
         'instadm_get_keyring_rotation_status'
       )
  LOOP
    IF NOT v_fn.prosecdef OR NOT (
      'search_path=""' = ANY(COALESCE(v_fn.proconfig, ARRAY[]::TEXT[]))
      OR 'search_path=' = ANY(COALESCE(v_fn.proconfig, ARRAY[]::TEXT[]))
    ) THEN
      RAISE EXCEPTION 'Phase 9 RPC % must be SECURITY DEFINER SET search_path = '''' (got %)', v_fn.sig, v_fn.proconfig;
    END IF;
    IF pg_catalog.has_function_privilege('anon', v_fn.sig, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 9 RPC % must NOT be executable by anon/authenticated', v_fn.sig;
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_fn.sig, 'EXECUTE') THEN
      RAISE EXCEPTION 'Phase 9 RPC % missing service_role EXECUTE', v_fn.sig;
    END IF;
  END LOOP;

  -- RLS enabled & zero anon/authenticated privileges on private_integrations maintenance tables
  FOREACH v_priv_tbl IN ARRAY ARRAY[
    'private_integrations.instadm_maintenance_tasks',
    'private_integrations.instadm_maintenance_runs'
  ] LOOP
    SELECT c.relrowsecurity INTO v_tbl
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname || '.' || c.relname = v_priv_tbl;
    IF NOT COALESCE(v_tbl.relrowsecurity, FALSE) THEN
      RAISE EXCEPTION '% must have RLS enabled', v_priv_tbl;
    END IF;
    IF pg_catalog.has_table_privilege('anon', v_priv_tbl, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', v_priv_tbl, 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', v_priv_tbl, 'INSERT')
       OR pg_catalog.has_table_privilege('authenticated', v_priv_tbl, 'UPDATE') THEN
      RAISE EXCEPTION 'SECURITY VIOLATION: client role holds privileges on %', v_priv_tbl;
    END IF;
  END LOOP;

  -- Non-partial covering B-tree index check on private_integrations maintenance FKs
  FOR v_unindexed IN
    SELECT n.nspname || '.' || cls.relname AS tbl, con.conname
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cls.relnamespace
     WHERE con.contype = 'f'
       AND n.nspname = 'private_integrations'
       AND cls.relname IN ('instadm_maintenance_tasks', 'instadm_maintenance_runs')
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

  SELECT pg_catalog.count(*)::INTEGER INTO v_task_count
    FROM private_integrations.instadm_maintenance_tasks;
  IF v_task_count <> 11 THEN
    RAISE EXCEPTION 'Expected 11 seeded maintenance tasks, found %', v_task_count;
  END IF;
END
$static_phase9$;

-- =============================================================================
-- 2. FUNCTIONAL LEASE CLAIMING, FENCING, CLEANUP, META RECONCILIATION & ADMIN RBAC
-- =============================================================================
DO $functional_phase9$
DECLARE
  v_run TEXT := current_setting('biolio.i9.run_id');
  v_owner_a UUID := current_setting('biolio.i9.owner_a')::uuid;
  v_admin_u UUID := current_setting('biolio.i9.admin_u')::uuid;
  v_ws_a UUID := current_setting('biolio.i9.ws_a')::uuid;

  v_claim1 JSONB;
  v_claim2 JSONB;
  v_renew JSONB;
  v_comp1 JSONB;
  v_comp_stale JSONB;
  v_reclaim JSONB;
  v_conn_id UUID;
  v_rule_id UUID;
  v_inv_old UUID := gen_random_uuid();
  v_inv_fresh UUID := gen_random_uuid();
  v_nonce_expired TEXT := pg_catalog.md5('exp-n-' || v_run) || pg_catalog.md5('exp-n2-' || v_run);
  v_nonce_fresh TEXT := pg_catalog.md5('frsh-n-' || v_run) || pg_catalog.md5('frsh-n2-' || v_run);
  v_sess_h TEXT := pg_catalog.md5('sess-' || v_run) || pg_catalog.md5('sess2-' || v_run);
  v_cleanup JSONB;
  v_meta_rec JSONB;
  v_overview JSONB;
  v_rejected BOOLEAN := FALSE;
  v_task_row RECORD;
  v_run_row RECORD;
  v_req_status TEXT;
  v_cred_cnt INTEGER;
  v_rule_status TEXT;
BEGIN
  -- Provision creator + super_admin (or reuse active super_admin) + workspace
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES (
    v_owner_a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'i9-owner-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()
  );

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES (v_owner_a, 'i9-owner-' || v_run || '@biolio.invalid', 'I9 Creator', 'active')
  ON CONFLICT (id) DO NOTHING;

  SELECT user_id INTO v_admin_u
    FROM public.admin_user_roles
   WHERE is_active = TRUE
     AND revoked_at IS NULL
     AND role_id = 'super_admin'
   LIMIT 1;

  IF v_admin_u IS NULL THEN
    v_admin_u := current_setting('biolio.i9.admin_u')::uuid;
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
    ) VALUES (
      v_admin_u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'i9-admin-' || v_run || '@biolio.invalid', 'unused', now(), now(), now()
    );
    INSERT INTO public.user_profiles (id, email, full_name, account_status)
    VALUES (v_admin_u, 'i9-admin-' || v_run || '@biolio.invalid', 'I9 Admin', 'active')
    ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.admin_user_roles (
      user_id, role_id, is_active, revoked_at, mfa_enforced
    ) VALUES (
      v_admin_u, 'super_admin', TRUE, NULL, FALSE
    );
  END IF;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES (v_ws_a, 'I9 Workspace', v_owner_a, 'i9w-' || substr(v_run, 1, 14), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws_a, v_owner_a, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  PERFORM public.project_workspace_entitlements(v_ws_a);

  -- A) Atomic claim, concurrent ALREADY_RUNNING conflict, renewal, completion & NOT_DUE guard
  UPDATE private_integrations.instadm_maintenance_tasks
     SET status = 'idle', next_eligible_at = now() - INTERVAL '5 minutes', lease_expires_at = NULL, current_run_id = NULL
   WHERE task_key = 'worker_lease_recovery';

  v_claim1 := public.instadm_claim_maintenance_task('worker_lease_recovery', 'sql-w1', 'test', NULL, 60, FALSE);
  IF v_claim1->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'First maintenance claim failed: %', v_claim1;
  END IF;

  v_claim2 := public.instadm_claim_maintenance_task('worker_lease_recovery', 'sql-w2', 'test', NULL, 60, FALSE);
  IF v_claim2->>'ok' IS DISTINCT FROM 'false' OR v_claim2->>'code' IS DISTINCT FROM 'ALREADY_RUNNING' THEN
    RAISE EXCEPTION 'Concurrent second claim should fail with ALREADY_RUNNING: %', v_claim2;
  END IF;

  v_renew := public.instadm_renew_maintenance_lease(
    'worker_lease_recovery',
    (v_claim1->>'run_id')::uuid,
    'sql-w1',
    (v_claim1->>'lease_token')::uuid,
    (v_claim1->>'fence_token')::bigint,
    120
  );
  IF v_renew->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Lease renewal failed unexpectedly: %', v_renew;
  END IF;

  v_comp1 := public.instadm_complete_maintenance_task(
    'worker_lease_recovery',
    (v_claim1->>'run_id')::uuid,
    'sql-w1',
    (v_claim1->>'lease_token')::uuid,
    (v_claim1->>'fence_token')::bigint,
    'succeeded',
    NULL,
    4, 4, 0, NULL, NULL,
    '{"reclaimed_inbound":2}'::jsonb,
    NULL
  );
  IF v_comp1->>'ok' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Completion failed: %', v_comp1;
  END IF;

  -- Duplicate run without force is blocked by NOT_DUE
  v_claim2 := public.instadm_claim_maintenance_task('worker_lease_recovery', 'sql-w1', 'test', NULL, 60, FALSE);
  IF v_claim2->>'code' IS DISTINCT FROM 'NOT_DUE' THEN
    RAISE EXCEPTION 'Expected NOT_DUE immediately after completion, got %', v_claim2;
  END IF;

  -- B) Expired lease takeover, STALE_WORKER_COMMIT fence rejection & partial failure last_succeeded_at preservation
  v_claim1 := public.instadm_claim_maintenance_task('next_post_scope_reconciliation', 'crashed-w1', 'test', NULL, 60, TRUE);
  UPDATE private_integrations.instadm_maintenance_tasks
     SET lease_expires_at = now() - INTERVAL '5 seconds'
   WHERE task_key = 'next_post_scope_reconciliation';

  v_claim2 := public.instadm_claim_maintenance_task('next_post_scope_reconciliation', 'takeover-w2', 'system_reap', NULL, 60, FALSE);
  IF v_claim2->>'ok' IS DISTINCT FROM 'true' OR v_claim2->>'reclaimed_stale' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Stale lease reclamation on claim failed: %', v_claim2;
  END IF;

  SELECT status, failure_class INTO v_run_row
    FROM private_integrations.instadm_maintenance_runs
   WHERE id = (v_claim1->>'run_id')::uuid;
  IF v_run_row.status <> 'failed' OR v_run_row.failure_class <> 'lease_expired' THEN
    RAISE EXCEPTION 'Reclaimed run should be marked failed/lease_expired, got %/%', v_run_row.status, v_run_row.failure_class;
  END IF;

  -- Stale worker attempts commit -> must reject cleanly
  v_comp_stale := public.instadm_complete_maintenance_task(
    'next_post_scope_reconciliation',
    (v_claim1->>'run_id')::uuid,
    'crashed-w1',
    (v_claim1->>'lease_token')::uuid,
    (v_claim1->>'fence_token')::bigint,
    'succeeded',
    NULL, 1, 1, 0, NULL, NULL, '{}'::jsonb, NULL
  );
  IF v_comp_stale->>'ok' IS DISTINCT FROM 'false' OR v_comp_stale->>'code' IS DISTINCT FROM 'STALE_WORKER_COMMIT' THEN
    RAISE EXCEPTION 'Stale commit must return STALE_WORKER_COMMIT: %', v_comp_stale;
  END IF;

  -- Takeover worker completes with succeeded -> partial_failure later must NOT erase last_succeeded_at
  PERFORM public.instadm_complete_maintenance_task(
    'next_post_scope_reconciliation',
    (v_claim2->>'run_id')::uuid,
    'takeover-w2',
    (v_claim2->>'lease_token')::uuid,
    (v_claim2->>'fence_token')::bigint,
    'succeeded',
    NULL, 2, 2, 0, NULL, NULL, '{}'::jsonb, NULL
  );
  SELECT * INTO v_task_row FROM private_integrations.instadm_maintenance_tasks WHERE task_key = 'next_post_scope_reconciliation';
  IF v_task_row.last_succeeded_at IS NULL THEN
    RAISE EXCEPTION 'last_succeeded_at must be populated on succeeded';
  END IF;

  v_claim1 := public.instadm_claim_maintenance_task('next_post_scope_reconciliation', 'w3', 'test', NULL, 60, TRUE);
  PERFORM public.instadm_complete_maintenance_task(
    'next_post_scope_reconciliation',
    (v_claim1->>'run_id')::uuid,
    'w3',
    (v_claim1->>'lease_token')::uuid,
    (v_claim1->>'fence_token')::bigint,
    'partial_failure',
    'partial',
    5, 3, 2, 'PARTIAL_ERR', '2 items failed', '{}'::jsonb, NULL
  );
  SELECT * INTO v_task_row FROM private_integrations.instadm_maintenance_tasks WHERE task_key = 'next_post_scope_reconciliation';
  IF v_task_row.status <> 'partial_failure' OR v_task_row.consecutive_failures <> 1 OR v_task_row.last_succeeded_at IS NULL THEN
    RAISE EXCEPTION 'partial_failure invariant broken (status=%, failures=%)', v_task_row.status, v_task_row.consecutive_failures;
  END IF;

  -- Dedicated reaper clears expired running task
  v_claim1 := public.instadm_claim_maintenance_task('buffer_post_reconciliation', 'crashed-reaper', 'test', NULL, 60, TRUE);
  UPDATE private_integrations.instadm_maintenance_tasks
     SET lease_expires_at = now() - INTERVAL '1 second'
   WHERE task_key = 'buffer_post_reconciliation';
  v_reclaim := public.instadm_reclaim_expired_maintenance_leases();
  IF (v_reclaim->>'reclaimed_tasks')::integer < 1 THEN
    RAISE EXCEPTION 'Expected >= 1 reclaimed maintenance task: %', v_reclaim;
  END IF;

  -- C) Expired OAuth nonces, MFA codes & old invitations cleanup vs active preservation
  PERFORM public.instadm_issue_oauth_nonce_v3(
    v_nonce_expired, v_ws_a, v_owner_a, v_sess_h, 'instagram',
    'sandbox', 'connect', NULL, '/dashboard/automation/accounts', 600
  );
  PERFORM public.instadm_issue_oauth_nonce_v3(
    v_nonce_fresh, v_ws_a, v_owner_a, v_sess_h, 'instagram',
    'sandbox', 'connect', NULL, '/dashboard/automation/accounts', 600
  );
  UPDATE private_integrations.oauth_nonces
     SET expires_at = now() - INTERVAL '2 hours'
   WHERE nonce_hash = v_nonce_expired;

  INSERT INTO private_integrations.mfa_used_codes (user_id, code_hash, expires_at)
  VALUES
    (v_owner_a, 'expired-mfa-' || v_run, now() - INTERVAL '2 hours'),
    (v_owner_a, 'fresh-mfa-' || v_run, now() + INTERVAL '5 minutes');

  INSERT INTO public.instadm_workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, expires_at)
  VALUES
    (v_inv_old, v_ws_a, 'old-inv-' || v_run || '@biolio.invalid', 'editor', 'hash-old-' || v_run, v_owner_a, now() - INTERVAL '20 days'),
    (v_inv_fresh, v_ws_a, 'fresh-inv-' || v_run || '@biolio.invalid', 'editor', 'hash-fresh-' || v_run, v_owner_a, now() + INTERVAL '5 days');

  v_cleanup := public.instadm_cleanup_expired_auth_and_invites(500, 30);
  IF (v_cleanup->>'deleted_oauth_nonces')::integer < 1
     OR (v_cleanup->>'deleted_mfa_used_codes')::integer < 1
     OR (v_cleanup->>'deleted_invitations')::integer < 1 THEN
    RAISE EXCEPTION 'Expected cleanup counts >= 1 across nonces/mfa/invites: %', v_cleanup;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM private_integrations.oauth_nonces WHERE nonce_hash = v_nonce_fresh)
     OR NOT EXISTS (SELECT 1 FROM public.instadm_workspace_invitations WHERE id = v_inv_fresh) THEN
    RAISE EXCEPTION 'Cleanup deleted active unexpired nonce or invitation!';
  END IF;

  -- D) Meta data deletion reconciliation purges orphaned credentials, pauses lingering rules & closes pending receipts
  INSERT INTO public.instagram_connections (
    workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username,
    status, is_paused
  ) VALUES (
    v_ws_a, 'instagram', 'sandbox', 'sandbox', 'live-meta-del-' || v_run, 'del_user',
    'connected', FALSE
  ) RETURNING id INTO v_conn_id;

  INSERT INTO private_integrations.instagram_credentials (
    connection_id, encrypted_access_token, credentials_ciphertext, key_id, key_version, token_version
  ) VALUES (
    v_conn_id, convert_to('dummy-stale-cipher', 'UTF8'), 'dummy-stale-cipher', 'deadbeef', 1, 1
  );

  INSERT INTO public.automation_rules (
    workspace_id, instagram_connection_id, name, status, is_enabled, priority,
    target_scope, post_scope, trigger_type, match_mode, conversa_match_mode,
    keywords, whole_word, once_per_contact, private_message_template, response_config, created_by
  ) VALUES (
    v_ws_a, v_conn_id, 'Should Pause Rule ' || v_run, 'ACTIVE', TRUE, 100,
    'all_eligible_posts'::public.ig_target_scope, 'ANY', 'COMMENT',
    'all_comments'::public.ig_match_mode, 'ANYTHING', ARRAY[]::TEXT[], TRUE, TRUE,
    'Hello!', '{"message":{"text":"Hello!"}}'::jsonb, v_owner_a
  ) RETURNING id INTO v_rule_id;

  UPDATE public.instagram_connections
     SET provider_mode = 'live',
         status = 'error',
         last_error_code = 'META_DATA_DELETION'
   WHERE id = v_conn_id;

  INSERT INTO public.instadm_data_deletion_requests (
    confirmation_code, channel_type, external_user_id_hash, status, connections_revoked
  ) VALUES (
    'meta-del-' || substr(v_run, 1, 12), 'instagram', 'hash-' || v_run, 'pending', 1
  );

  v_meta_rec := public.instadm_reconcile_meta_data_deletion_requests(100);
  IF (v_meta_rec->>'orphaned_credentials_purged')::integer < 1
     OR (v_meta_rec->>'rules_paused')::integer < 1
     OR (v_meta_rec->>'requests_completed')::integer < 1 THEN
    RAISE EXCEPTION 'Meta data deletion reconciliation incomplete: %', v_meta_rec;
  END IF;

  SELECT status INTO v_req_status FROM public.instadm_data_deletion_requests WHERE confirmation_code = 'meta-del-' || substr(v_run, 1, 12);
  SELECT pg_catalog.count(*)::integer INTO v_cred_cnt FROM private_integrations.instagram_credentials WHERE connection_id = v_conn_id;
  SELECT status INTO v_rule_status FROM public.automation_rules WHERE id = v_rule_id;
  IF v_req_status <> 'completed' OR v_cred_cnt <> 0 OR v_rule_status <> 'PAUSED' THEN
    RAISE EXCEPTION 'Post-reconcile checks failed (req=%, creds=%, rule=%)', v_req_status, v_cred_cnt, v_rule_status;
  END IF;

  -- E) Admin overview RBAC check
  BEGIN
    PERFORM public.instadm_list_maintenance_overview(v_owner_a, 'super_admin', 10);
  EXCEPTION WHEN SQLSTATE '42501' THEN
    v_rejected := TRUE;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Non-admin user must be denied instadm_list_maintenance_overview';
  END IF;

  v_overview := public.instadm_list_maintenance_overview(v_admin_u, 'super_admin', 10);
  IF jsonb_array_length(v_overview->'tasks') <> 11 OR jsonb_array_length(v_overview->'recent_runs') < 1 THEN
    RAISE EXCEPTION 'Expected 11 tasks and >= 1 run in admin overview: %', v_overview;
  END IF;

  -- F) Stage 9.2 per-account refresh claim exclusivity, backoff & revocation race protection
  DECLARE
    v_conn_ref UUID;
    v_claim_a JSONB;
    v_claim_b JSONB;
    v_ver_before INTEGER;
    v_ver_after INTEGER;
    v_fail_res JSONB;
    v_rot_res JSONB;
    v_buf_list JSONB;
    v_buf_rot JSONB;
    v_keyring JSONB;
  BEGIN
    INSERT INTO public.instagram_connections (
      workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username,
      status, is_paused, token_expires_at, credential_key_id
    ) VALUES (
      v_ws_a, 'instagram', 'live', 'instagram_login', 'live-ref-' || v_run, 'ref_user',
      'connected', FALSE, now() + INTERVAL '2 days', '00001111'
    ) RETURNING id, token_version INTO v_conn_ref, v_ver_before;

    INSERT INTO private_integrations.instagram_credentials (
      connection_id, encrypted_access_token, credentials_ciphertext, key_id, key_version, token_version
    ) VALUES (
      v_conn_ref, convert_to('v1.00001111.dummy', 'UTF8'), 'v1.00001111.dummy', '00001111', 1, v_ver_before
    );

    -- Exclusive per-account claim prevents overlapping refresh workers
    v_claim_a := public.instadm_claim_token_refresh_candidates('ref-w1', FALSE, '99998888', now() + INTERVAL '10 days', 10, 120, FALSE);
    v_claim_b := public.instadm_claim_token_refresh_candidates('ref-w2', FALSE, '99998888', now() + INTERVAL '10 days', 10, 120, FALSE);
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_claim_a->'claimed') el WHERE (el->>'id')::uuid = v_conn_ref
    ) OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_claim_b->'claimed') el WHERE (el->>'id')::uuid = v_conn_ref
    ) THEN
      RAISE EXCEPTION 'Token refresh per-account lease claim failed exclusivity';
    END IF;

    -- Transient failure releases lease + sets backoff so immediate retry does not re-claim
    v_fail_res := public.instadm_record_token_refresh_failure(
      v_conn_ref, v_ver_before, 'META_429', 'rate_limited', 'Temporary throttle', FALSE, 1800
    );
    IF v_fail_res->>'ok' IS DISTINCT FROM 'true' OR (v_fail_res->>'consecutive_failures')::integer <> 1 THEN
      RAISE EXCEPTION 'Transient refresh failure recording failed: %', v_fail_res;
    END IF;
    v_claim_b := public.instadm_claim_token_refresh_candidates('ref-w2', FALSE, '99998888', now() + INTERVAL '10 days', 10, 120, FALSE);
    IF EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_claim_b->'claimed') el WHERE (el->>'id')::uuid = v_conn_ref
    ) THEN
      RAISE EXCEPTION 'Backed-off account should NOT be claimed before next_token_refresh_at';
    END IF;

    -- Revoking via diagnostics bumps token_version AND rotate refuses to resurrect revoked connection!
    PERFORM public.instadm_update_connection_diagnostics(
      v_ws_a, v_conn_ref, v_owner_a, 'revoked'::public.ig_connection_status, TRUE,
      FALSE, NULL, 'REVOKED', 'auth', 'Revoked by user', FALSE, NULL, NULL, NULL, NULL, NULL, NULL
    );
    SELECT token_version INTO v_ver_after FROM public.instagram_connections WHERE id = v_conn_ref;
    IF v_ver_after <= v_ver_before THEN
      RAISE EXCEPTION 'Revoking via instadm_update_connection_diagnostics must bump token_version';
    END IF;

    v_rot_res := public.instadm_rotate_instagram_credentials(
      v_conn_ref, v_ver_before, 'v1.99998888.hijack', '99998888', 1, now() + INTERVAL '60 days', TRUE
    );
    IF v_rot_res->>'ok' IS DISTINCT FROM 'false'
       OR (v_rot_res->>'code') NOT IN ('CONNECTION_REVOKED', 'VERSION_CONFLICT')
       OR (SELECT status FROM public.instagram_connections WHERE id = v_conn_ref) <> 'revoked' THEN
      RAISE EXCEPTION 'Revoked account was resurrected or rotation failed to reject: %', v_rot_res;
    END IF;

    -- Buffer key_id sync trigger, rotation claim, atomic conflict & keyring counts
    INSERT INTO public.instadm_buffer_integrations (workspace_id, organization_id, organization_name, connected_by)
    VALUES (v_ws_a, 'org-1', 'Test Org', v_owner_a)
    ON CONFLICT (workspace_id) DO NOTHING;

    INSERT INTO private_integrations.buffer_credentials (workspace_id, encrypted_api_key, key_version)
    VALUES (v_ws_a, 'v1.00001111.bufpayload', 1)
    ON CONFLICT (workspace_id) DO UPDATE SET encrypted_api_key = EXCLUDED.encrypted_api_key;

    v_buf_list := public.instadm_list_and_claim_buffer_rotation('99998888', 25);
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_buf_list->'items') bi
       WHERE (bi->>'workspace_id')::uuid = v_ws_a AND bi->>'key_id' = '00001111'
    ) THEN
      RAISE EXCEPTION 'Buffer credential trigger failed to sync key_id or claim failed: %', v_buf_list;
    END IF;

    v_buf_rot := public.instadm_rotate_buffer_credential(
      v_ws_a, 'wrong-expected-cipher', 'v1.99998888.bufnew', '99998888', 1
    );
    IF v_buf_rot->>'code' IS DISTINCT FROM 'VERSION_CONFLICT' THEN
      RAISE EXCEPTION 'Expected VERSION_CONFLICT on stale Buffer rotation, got %', v_buf_rot;
    END IF;

    v_buf_rot := public.instadm_rotate_buffer_credential(
      v_ws_a, 'v1.00001111.bufpayload', 'v1.99998888.bufnew', '99998888', 1
    );
    IF v_buf_rot->>'ok' IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'Buffer credential rotation failed: %', v_buf_rot;
    END IF;

    v_keyring := public.instadm_get_keyring_rotation_status(v_admin_u, 'super_admin', '99998888');
    IF COALESCE((v_keyring->'buffer_credentials'->>'on_primary')::integer, 0) < 1 THEN
      RAISE EXCEPTION 'Keyring status should reflect rotated Buffer credential on primary key: %', v_keyring;
    END IF;
  END;

  -- G) Stage 9.3 queue health enrichment: per-mode pending depth, stale worker leases,
  --    active cooldowns, latency summary, control flags, maintenance alerts & RBAC denial
  DECLARE
    v_conn_sbx UUID;
    v_qh JSONB;
    v_enq JSONB;
    v_stale_id TEXT := 'p9-stale-' || substr(v_run, 1, 10);
    v_live_id TEXT := 'p9-active-' || substr(v_run, 1, 10);
    v_found_stale BOOLEAN := FALSE;
    v_found_active BOOLEAN := FALSE;
    v_found_cd BOOLEAN := FALSE;
    v_rbac_denied BOOLEAN := FALSE;
  BEGIN
    INSERT INTO public.instagram_connections (
      workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username,
      status, is_paused, token_expires_at, credential_key_id
    ) VALUES (
      v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-g-' || v_run, 'sbx_health_user',
      'connected', FALSE, now() + INTERVAL '30 days', '99998888'
    ) RETURNING id INTO v_conn_sbx;

    v_enq := public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_sbx, 'instagram', 'sandbox', 'comment',
      'sbx-g-' || v_run, 'evt-g-' || v_run, 'sbx:g:' || v_run,
      '{"text":"price"}'::jsonb, '{"kind":"comment"}'::jsonb,
      TRUE, now() - INTERVAL '3 minutes', 'corr-g-' || v_run, TRUE, NULL, 3, 100
    );
    IF COALESCE((v_enq->>'enqueued')::boolean, FALSE) IS NOT TRUE THEN
      RAISE EXCEPTION 'Expected Stage 9.3 test inbound event to enqueue, got %', v_enq;
    END IF;

    UPDATE public.instagram_connections
       SET cooldown_until = clock_timestamp() + INTERVAL '15 minutes',
           cooldown_reason = 'META_RATE_LIMIT_TEST'
     WHERE id = v_conn_sbx;

    PERFORM public.instadm_claim_outbound_jobs_v4(v_stale_id, 'sandbox', 1, 60, 'host-stale');
    PERFORM public.instadm_claim_outbound_jobs_v4(v_live_id, 'sandbox', 1, 60, 'host-live');

    UPDATE private_integrations.instadm_worker_leases
       SET lease_expires_at = clock_timestamp() - INTERVAL '5 minutes',
           last_heartbeat_at = clock_timestamp() - INTERVAL '6 minutes',
           status = 'active'
     WHERE worker_id = v_stale_id;

    BEGIN
      PERFORM public.instadm_get_queue_health(v_owner_a, 'editor');
    EXCEPTION WHEN SQLSTATE '42501' THEN
      v_rbac_denied := TRUE;
    END;
    IF NOT v_rbac_denied THEN
      RAISE EXCEPTION 'Non-admin actor must be denied instadm_get_queue_health';
    END IF;

    v_qh := public.instadm_get_queue_health(v_admin_u, 'super_admin');
    IF COALESCE((v_qh->'inbound_queue'->>'sandbox_pending')::integer, 0) < 1
       OR NULLIF(v_qh->'inbound_queue'->>'oldest_pending_at', '') IS NULL
       OR NULLIF(v_qh->'inbound_queue'->>'oldest_sandbox_pending_at', '') IS NULL THEN
      RAISE EXCEPTION 'Queue health missing inbound sandbox pending metrics: %', v_qh->'inbound_queue';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_qh->'all_workers') w
       WHERE w->>'worker_id' = v_stale_id
    ), EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_qh->'active_workers') w
       WHERE w->>'worker_id' = v_live_id
    ) INTO v_found_stale, v_found_active;
    IF NOT v_found_stale OR NOT v_found_active THEN
      RAISE EXCEPTION 'Expected both stale worker in all_workers and live worker in active_workers: %', v_qh;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_qh->'cooldown_connections') c
       WHERE (c->>'connection_id')::uuid = v_conn_sbx
         AND c->>'cooldown_reason' = 'META_RATE_LIMIT_TEST'
    ) INTO v_found_cd;
    IF NOT v_found_cd THEN
      RAISE EXCEPTION 'Expected active cooldown connection in cooldown_connections: %', v_qh->'cooldown_connections';
    END IF;

    IF NOT (v_qh->'recent_attempts_1h' ? 'accepted_1h'
            AND v_qh->'recent_attempts_1h' ? 'failed_1h'
            AND v_qh->'recent_attempts_1h' ? 'unknown_1h'
            AND v_qh->'recent_attempts_1h' ? 'avg_dispatch_ms') THEN
      RAISE EXCEPTION 'Missing recent_attempts_1h fields: %', v_qh->'recent_attempts_1h';
    END IF;

    IF COALESCE((v_qh->'control_flags'->>'feature.instagram_automation_enabled')::boolean, TRUE) IS NOT FALSE THEN
      RAISE EXCEPTION 'Live instagram automation control flag must stay false: %', v_qh->'control_flags';
    END IF;

    IF NOT (v_qh->'maintenance_alerts' ? 'failing_tasks'
            AND v_qh->'maintenance_alerts' ? 'stale_leases'
            AND v_qh->'maintenance_alerts' ? 'overdue_tasks') THEN
      RAISE EXCEPTION 'Missing maintenance_alerts fields: %', v_qh->'maintenance_alerts';
    END IF;
  END;

  -- H) Stage 9.6 account/Meta/workspace lifecycle hardening (cancel unsent work,
  --    preserve OUTCOME_UNKNOWN, replay-safe duplicate deletion confirmation_code)
  DECLARE
    v_ws_close UUID := gen_random_uuid();
    v_conn_disc UUID;
    v_conn_live_del UUID;
    v_conn_live_deauth UUID;
    v_conn_close UUID;
    v_rule_disc UUID;
    v_ver_disc UUID;
    v_rule_close UUID;
    v_ver_close UUID;
    v_cnt_disc UUID;
    v_cnt_close UUID;
    v_ev_disc UUID;
    v_ev_unk UUID;
    v_ev_close UUID;
    v_ev_close_unk UUID;
    v_deliv_unsent UUID;
    v_deliv_unk UUID;
    v_deliv_close_unsent UUID;
    v_deliv_close_unk UUID;
    v_job_unk UUID;
    v_job_close_unk UUID;
    v_claimed RECORD;
    v_resv JSONB;
    v_res_h JSONB;
    v_res_h2 JSONB;
    v_disc_inv_id UUID := gen_random_uuid();
    v_token_ver_before INTEGER;
  BEGIN
    -- H1. Disconnect cancels unsent PLANNED/QUEUED/inbound jobs without corrupting OUTCOME_UNKNOWN
    INSERT INTO public.instagram_connections (
      workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username,
      status, is_paused, token_expires_at, credential_key_id
    ) VALUES (
      v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-h1-' || v_run, 'sbx_disc_h1',
      'connected', FALSE, now() + INTERVAL '30 days', '99998888'
    ) RETURNING id INTO v_conn_disc;

    INSERT INTO private_integrations.instagram_credentials (
      connection_id, encrypted_access_token, credentials_ciphertext, key_id, key_version, token_version
    ) VALUES (
      v_conn_disc, convert_to('v1.99998888.disc', 'UTF8'), 'v1.99998888.disc', '99998888', 1, 1
    );

    v_res_h := public.instadm_save_automation_rule(
      v_ws_a, v_owner_a, NULL, v_conn_disc, 'Stage 9.6 Disconnect Rule', 'ACTIVE', 'COMMENT', 'ANY',
      ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['HELP'], TRUE, TRUE,
      '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Hi","buttons":[]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
      '[]'::jsonb, 100
    );
    v_rule_disc := (v_res_h->'rule'->>'id')::uuid;
    v_ver_disc := (v_res_h->'rule'->>'current_version_id')::uuid;
    v_cnt_disc := ((public.instadm_touch_contact(v_ws_a, v_conn_disc, 'fan-h1-' || v_run, 'fanh1', NULL, NULL, TRUE, 'comment', TRUE))->'contact'->>'id')::uuid;

    v_res_h := public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_disc, 'instagram', 'sandbox', 'comment',
      'sbx-h1-' || v_run, 'ev-h1-unk-' || v_run, 'sbx:h1:unk:' || v_run,
      '{"text":"HELP"}'::jsonb, '{"kind":"comment"}'::jsonb, TRUE, now(), 'c-h1-u', TRUE, NULL, 3, 100
    );
    v_ev_unk := (v_res_h->>'inbound_event_id')::uuid;

    v_res_h := public.instadm_plan_delivery_with_actions(
      v_ws_a, v_conn_disc, v_rule_disc, v_ver_disc, v_ev_unk, v_cnt_disc, 'fan-h1-' || v_run,
      'comment', 'cmt-h1-unk-' || v_run, 'deliv:h1:unk:' || v_run,
      TRUE, 'HELP', 'HELP please', now() + INTERVAL '24 hours',
      '{}'::jsonb, NULL, NULL, 'content_dm', 'start', '{"text":"Hi"}'::jsonb,
      FALSE, FALSE, '{}'::jsonb, now()
    );
    v_deliv_unk := (v_res_h->>'delivery_id')::uuid;
    v_job_unk := (v_res_h->>'job_id')::uuid;

    SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v4('wkr-h1-' || v_run, 'sandbox', 50, 60, 'host-h1')
     WHERE delivery_id = v_deliv_unk LIMIT 1;
    IF v_claimed.id IS NULL THEN
      RAISE EXCEPTION 'Expected claim of v_deliv_unk';
    END IF;
    v_resv := public.instadm_reserve_outbound_dispatch(
      v_claimed.id, 'wkr-h1-' || v_run, v_claimed.lease_token, v_claimed.fence_token,
      'content_dm', 'start', '{}'::jsonb, 'dig-h1-unk', 'private_reply', 750, FALSE
    );
    PERFORM public.instadm_mark_dispatch_started((v_resv->>'attempt_id')::uuid, 'wkr-h1-' || v_run, v_claimed.lease_token, v_claimed.fence_token);
    UPDATE private_integrations.instadm_outbound_queue
       SET lease_expires_at = clock_timestamp() - INTERVAL '2 minutes'
     WHERE id = v_job_unk;
    PERFORM public.instadm_reclaim_expired_leases_v3();

    -- Also add a fresh unsent delivery + fresh pending inbound job on v_conn_disc
    v_res_h := public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_disc, 'instagram', 'sandbox', 'comment',
      'sbx-h1-' || v_run, 'ev-h1-unsent-' || v_run, 'sbx:h1:unsent:' || v_run,
      '{"text":"HELP"}'::jsonb, '{"kind":"comment"}'::jsonb, TRUE, now(), 'c-h1-un', TRUE, NULL, 3, 100
    );
    v_ev_disc := (v_res_h->>'inbound_event_id')::uuid;

    v_res_h := public.instadm_plan_delivery_with_actions(
      v_ws_a, v_conn_disc, v_rule_disc, v_ver_disc, v_ev_disc, v_cnt_disc, 'fan-h1-2-' || v_run,
      'comment', 'cmt-h1-unsent-' || v_run, 'deliv:h1:unsent:' || v_run,
      FALSE, 'HELP', 'HELP two', now() + INTERVAL '24 hours',
      '{}'::jsonb, NULL, NULL, 'content_dm', 'start', '{"text":"Hi 2"}'::jsonb,
      FALSE, FALSE, '{}'::jsonb, now()
    );
    v_deliv_unsent := (v_res_h->>'delivery_id')::uuid;

    v_res_h := public.instadm_disconnect_instagram_connection(v_ws_a, v_conn_disc, v_owner_a, 'stage9_6_test');
    IF COALESCE((v_res_h->>'canceled_deliveries')::integer, 0) < 1
       OR (SELECT status FROM public.instadm_deliveries WHERE id = v_deliv_unsent) <> 'CANCELED'
       OR (SELECT status FROM public.instadm_deliveries WHERE id = v_deliv_unk) <> 'OUTCOME_UNKNOWN' THEN
      RAISE EXCEPTION 'Disconnect hardening failed (must cancel unsent and preserve OUTCOME_UNKNOWN): %', v_res_h;
    END IF;

    -- H2. Meta Data Deletion duplicate confirmation_code idempotent replay + scrub
    v_res_h := public.instadm_upsert_instagram_connection(
      v_ws_a, v_owner_a, 'instagram', 'live', 'instagram_login',
      'live-del-' || v_run, 'live_del_user', 'Should Scrub', 'CREATOR', 'https://cdn.example/a.jpg',
      ARRAY['instagram_business_basic'], now() + INTERVAL '60 days', TRUE, NULL,
      '{}'::jsonb, '{"k":"v"}'::jsonb, 'v1.99998888.livedel', '99998888', 1, NULL, 750
    );
    v_conn_live_del := (v_res_h->'connection'->>'id')::uuid;

    v_res_h := public.instadm_process_meta_data_deletion('DEL-IDEMP-' || v_run, 'live-del-' || v_run, repeat('d', 64));
    IF COALESCE((v_res_h->>'duplicate')::boolean, TRUE) IS NOT FALSE
       OR (v_res_h->>'status') <> 'completed'
       OR (v_res_h->>'connections_revoked')::integer <> 1 THEN
      RAISE EXCEPTION 'Meta data deletion first call mismatch: %', v_res_h;
    END IF;
    IF (SELECT display_name FROM public.instagram_connections WHERE id = v_conn_live_del) IS NOT NULL THEN
      RAISE EXCEPTION 'Meta deletion should scrub display_name PII';
    END IF;

    v_res_h2 := public.instadm_process_meta_data_deletion('DEL-IDEMP-' || v_run, 'live-del-' || v_run, repeat('d', 64));
    IF COALESCE((v_res_h2->>'duplicate')::boolean, FALSE) IS NOT TRUE
       OR (v_res_h2->>'connections_revoked')::integer <> 1 THEN
      RAISE EXCEPTION 'Meta data deletion replay must return duplicate=true idempotently: %', v_res_h2;
    END IF;

    -- H3. Meta Deauthorize revokes live connection + bumps token_version + logs audit
    v_res_h := public.instadm_upsert_instagram_connection(
      v_ws_a, v_owner_a, 'instagram', 'live', 'instagram_login',
      'live-deauth-' || v_run, 'live_deauth_user', 'Deauth User', 'CREATOR', NULL,
      ARRAY['instagram_business_basic'], now() + INTERVAL '60 days', TRUE, NULL,
      '{}'::jsonb, '{}'::jsonb, 'v1.99998888.deauth', '99998888', 1, NULL, 750
    );
    v_conn_live_deauth := (v_res_h->'connection'->>'id')::uuid;
    v_token_ver_before := (v_res_h->'connection'->>'token_version')::integer;

    v_res_h := public.instadm_process_meta_deauthorize('live-deauth-' || v_run);
    IF (v_res_h->>'connections_revoked')::integer <> 1
       OR (SELECT token_version FROM public.instagram_connections WHERE id = v_conn_live_deauth) <= v_token_ver_before THEN
      RAISE EXCEPTION 'Meta deauthorize failed to revoke & bump token_version: %', v_res_h;
    END IF;

    -- H4. Closed workspace cleanup revokes invites, clears Buffer/IG creds, pauses rules & preserves OUTCOME_UNKNOWN
    INSERT INTO public.workspaces (id, name, owner_id, slug, status)
    VALUES (v_ws_close, 'I9 Close WS', v_owner_a, 'i9c-' || substr(v_run, 1, 14), 'active');
    INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
    VALUES (v_ws_close, v_owner_a, 'owner', 'active') ON CONFLICT DO NOTHING;
    PERFORM public.project_workspace_entitlements(v_ws_close);

    INSERT INTO public.instadm_workspace_invitations (
      id, workspace_id, email, role, token_hash, invited_by, expires_at
    ) VALUES (
      v_disc_inv_id, v_ws_close, 'pending-i9-' || v_run || '@biolio.invalid', 'editor',
      repeat('e', 64), v_owner_a, now() + INTERVAL '7 days'
    );
    INSERT INTO public.instadm_buffer_integrations (workspace_id, organization_id, organization_name, connected_by)
    VALUES (v_ws_close, 'org-close', 'Close Org', v_owner_a);
    INSERT INTO private_integrations.buffer_credentials (workspace_id, encrypted_api_key, key_id, key_version)
    VALUES (v_ws_close, 'v1.99998888.closebuf', '99998888', 1);

    INSERT INTO public.instagram_connections (
      workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username,
      status, is_paused, token_expires_at, credential_key_id
    ) VALUES (
      v_ws_close, 'instagram', 'sandbox', 'sandbox', 'sbx-close-' || v_run, 'sbx_close_user',
      'connected', FALSE, now() + INTERVAL '30 days', '99998888'
    ) RETURNING id INTO v_conn_close;

    v_res_h := public.instadm_save_automation_rule(
      v_ws_close, v_owner_a, NULL, v_conn_close, 'Close WS Rule', 'ACTIVE', 'COMMENT', 'ANY',
      ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['CLOSE'], TRUE, TRUE,
      '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Bye","buttons":[{"label":"Go","url":"https://biolio.site/bye"}]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
      jsonb_build_array(jsonb_build_object('position', 0, 'slug', 'Clz' || substr(v_run, 1, 8), 'label', 'Go', 'destination_url', 'https://biolio.site/bye')), 100
    );
    v_rule_close := (v_res_h->'rule'->>'id')::uuid;
    v_ver_close := (v_res_h->'rule'->>'current_version_id')::uuid;
    v_cnt_close := ((public.instadm_touch_contact(v_ws_close, v_conn_close, 'fan-close-' || v_run, 'fanclose', NULL, NULL, TRUE, 'comment', TRUE))->'contact'->>'id')::uuid;

    v_res_h := public.instadm_enqueue_inbound_event_v2(
      v_ws_close, v_conn_close, 'instagram', 'sandbox', 'comment',
      'sbx-close-' || v_run, 'ev-cl-unk-' || v_run, 'sbx:cl:unk:' || v_run,
      '{"text":"CLOSE"}'::jsonb, '{"kind":"comment"}'::jsonb, TRUE, now(), 'c-cl-u', TRUE, NULL, 3, 100
    );
    v_ev_close_unk := (v_res_h->>'inbound_event_id')::uuid;
    v_res_h := public.instadm_plan_delivery_with_actions(
      v_ws_close, v_conn_close, v_rule_close, v_ver_close, v_ev_close_unk, v_cnt_close, 'fan-close-' || v_run,
      'comment', 'cmt-cl-unk-' || v_run, 'deliv:cl:unk:' || v_run,
      TRUE, 'CLOSE', 'CLOSE 1', now() + INTERVAL '24 hours',
      '{}'::jsonb, NULL, NULL, 'content_dm', 'start', '{"text":"Bye"}'::jsonb,
      FALSE, FALSE, '{}'::jsonb, now()
    );
    v_deliv_close_unk := (v_res_h->>'delivery_id')::uuid;
    v_job_close_unk := (v_res_h->>'job_id')::uuid;

    SELECT * INTO v_claimed FROM public.instadm_claim_outbound_jobs_v4('wkr-cl-' || v_run, 'sandbox', 50, 60, 'host-cl')
     WHERE delivery_id = v_deliv_close_unk LIMIT 1;
    IF v_claimed.id IS NULL THEN
      RAISE EXCEPTION 'Expected claim of v_deliv_close_unk';
    END IF;
    v_resv := public.instadm_reserve_outbound_dispatch(
      v_claimed.id, 'wkr-cl-' || v_run, v_claimed.lease_token, v_claimed.fence_token,
      'content_dm', 'start', '{}'::jsonb, 'dig-cl-unk', 'private_reply', 750, FALSE
    );
    PERFORM public.instadm_mark_dispatch_started((v_resv->>'attempt_id')::uuid, 'wkr-cl-' || v_run, v_claimed.lease_token, v_claimed.fence_token);
    UPDATE private_integrations.instadm_outbound_queue
       SET lease_expires_at = clock_timestamp() - INTERVAL '2 minutes'
     WHERE id = v_job_close_unk;
    PERFORM public.instadm_reclaim_expired_leases_v3();

    v_res_h := public.instadm_enqueue_inbound_event_v2(
      v_ws_close, v_conn_close, 'instagram', 'sandbox', 'comment',
      'sbx-close-' || v_run, 'ev-cl-un-' || v_run, 'sbx:cl:un:' || v_run,
      '{"text":"CLOSE"}'::jsonb, '{"kind":"comment"}'::jsonb, TRUE, now(), 'c-cl-un', TRUE, NULL, 3, 100
    );
    v_ev_close := (v_res_h->>'inbound_event_id')::uuid;
    v_res_h := public.instadm_plan_delivery_with_actions(
      v_ws_close, v_conn_close, v_rule_close, v_ver_close, v_ev_close, v_cnt_close, 'fan-close-2-' || v_run,
      'comment', 'cmt-cl-un-' || v_run, 'deliv:cl:un:' || v_run,
      FALSE, 'CLOSE', 'CLOSE 2', now() + INTERVAL '24 hours',
      '{}'::jsonb, NULL, NULL, 'content_dm', 'start', '{"text":"Bye 2"}'::jsonb,
      FALSE, FALSE, '{}'::jsonb, now()
    );
    v_deliv_close_unsent := (v_res_h->>'delivery_id')::uuid;

    v_res_h := public.instadm_cleanup_closed_workspace(v_ws_close, 'DPDP_CLOSURE');
    IF (v_res_h->>'invitations_revoked')::integer <> 1
       OR (v_res_h->>'connections_revoked')::integer <> 1
       OR (v_res_h->>'canceled_deliveries')::integer < 1
       OR (SELECT revoked_at FROM public.instadm_workspace_invitations WHERE id = v_disc_inv_id) IS NULL
       OR EXISTS (SELECT 1 FROM private_integrations.buffer_credentials WHERE workspace_id = v_ws_close)
       OR (SELECT is_active FROM public.instadm_tracked_links WHERE rule_id = v_rule_close LIMIT 1) IS TRUE
       OR (SELECT status FROM public.instadm_deliveries WHERE id = v_deliv_close_unsent) <> 'CANCELED'
       OR (SELECT status FROM public.instadm_deliveries WHERE id = v_deliv_close_unk) <> 'OUTCOME_UNKNOWN' THEN
      RAISE EXCEPTION 'Closed workspace cleanup check failed: %', v_res_h;
    END IF;
  END;

  -- I) Stage 9.7 privacy retention cleanup protects OUTCOME_UNKNOWN & active replay
  --    windows while purging expired unreferenced events and closed workspace PII
  DECLARE
    v_ev_purgeable UUID;
    v_ev_replay UUID;
    v_ev_unk UUID;
    v_conn_ret UUID;
    v_rule_ret UUID;
    v_ver_ret UUID;
    v_cnt_ret UUID;
    v_deliv_ret UUID;
    v_ret_res JSONB;
  BEGIN
    INSERT INTO public.instagram_connections (
      workspace_id, channel_type, provider_mode, login_product, ig_user_id, ig_username,
      status, is_paused, token_expires_at, credential_key_id
    ) VALUES (
      v_ws_a, 'instagram', 'sandbox', 'sandbox', 'sbx-ret97-' || v_run, 'sbx_ret97',
      'connected', FALSE, now() + INTERVAL '30 days', '99998888'
    ) RETURNING id INTO v_conn_ret;

    v_ret_res := public.instadm_save_automation_rule(
      v_ws_a, v_owner_a, NULL, v_conn_ret, 'Retention Test Rule', 'ACTIVE', 'COMMENT', 'ANY',
      ARRAY[]::text[], NULL, 'KEYWORDS', ARRAY['RET'], TRUE, TRUE,
      '{"publicReply":{"enabled":false,"variants":[]},"message":{"text":"Ret","buttons":[]},"opening":{"enabled":false,"text":"","buttonLabel":""},"followGate":{"enabled":false,"text":"","buttonLabel":""}}'::jsonb,
      '[]'::jsonb, 100
    );
    v_rule_ret := (v_ret_res->'rule'->>'id')::uuid;
    v_ver_ret := (v_ret_res->'rule'->>'current_version_id')::uuid;
    v_cnt_ret := ((public.instadm_touch_contact(v_ws_a, v_conn_ret, 'fan-ret97-' || v_run, 'fanret97', 'Fan Ret', NULL, TRUE, 'comment', TRUE))->'contact'->>'id')::uuid;

    v_ret_res := public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_ret, 'instagram', 'sandbox', 'comment',
      'sbx-ret97-' || v_run, 'ev-ret-ok-' || v_run, 'sbx:ret:ok:' || v_run,
      '{}'::jsonb, '{}'::jsonb, TRUE, now(), 'c-r1', TRUE, NULL, 3, 100
    );
    v_ev_purgeable := (v_ret_res->>'inbound_event_id')::uuid;
    UPDATE public.instadm_inbound_events
       SET retention_expires_at = clock_timestamp() - INTERVAL '3 days'
     WHERE id = v_ev_purgeable;

    v_ret_res := public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_ret, 'instagram', 'sandbox', 'comment',
      'sbx-ret97-' || v_run, 'ev-ret-rep-' || v_run, 'sbx:ret:rep:' || v_run,
      '{}'::jsonb, '{}'::jsonb, TRUE, now(), 'c-r2', TRUE, NULL, 3, 100
    );
    v_ev_replay := (v_ret_res->>'inbound_event_id')::uuid;
    UPDATE public.instadm_inbound_events
       SET retention_expires_at = clock_timestamp() - INTERVAL '3 days',
           last_duplicate_at = clock_timestamp() - INTERVAL '1 hour'
     WHERE id = v_ev_replay;

    v_ret_res := public.instadm_enqueue_inbound_event_v2(
      v_ws_a, v_conn_ret, 'instagram', 'sandbox', 'comment',
      'sbx-ret97-' || v_run, 'ev-ret-unk-' || v_run, 'sbx:ret:unk:' || v_run,
      '{}'::jsonb, '{}'::jsonb, TRUE, now(), 'c-r3', TRUE, NULL, 3, 100
    );
    v_ev_unk := (v_ret_res->>'inbound_event_id')::uuid;
    UPDATE public.instadm_inbound_events
       SET retention_expires_at = clock_timestamp() - INTERVAL '3 days'
     WHERE id = v_ev_unk;

    v_ret_res := public.instadm_plan_delivery_with_actions(
      v_ws_a, v_conn_ret, v_rule_ret, v_ver_ret, v_ev_unk, v_cnt_ret, 'fan-ret97-' || v_run,
      'comment', 'cmt-ret97-' || v_run, 'deliv:ret97:' || v_run,
      FALSE, 'RET', 'RET msg', now() + INTERVAL '24 hours',
      '{}'::jsonb, NULL, NULL, 'content_dm', 'start', '{"text":"Ret"}'::jsonb,
      FALSE, FALSE, '{}'::jsonb, now()
    );
    v_deliv_ret := (v_ret_res->>'delivery_id')::uuid;
    UPDATE public.instadm_deliveries
       SET status = 'OUTCOME_UNKNOWN'
     WHERE id = v_deliv_ret;

    -- Closed workspace contact past 30-day retention must anonymize
    UPDATE public.workspaces SET status = 'closed_anonymized' WHERE id = v_ws_a;
    UPDATE public.instadm_contacts SET updated_at = clock_timestamp() - INTERVAL '40 days' WHERE id = v_cnt_ret;

    v_ret_res := public.instadm_run_privacy_retention_cleanup(500);
    IF COALESCE((v_ret_res->>'deleted_inbound_events')::integer, 0) < 1
       OR COALESCE((v_ret_res->>'anonymized_closed_contacts')::integer, 0) < 1
       OR EXISTS (SELECT 1 FROM public.instadm_inbound_events WHERE id = v_ev_purgeable)
       OR NOT EXISTS (SELECT 1 FROM public.instadm_inbound_events WHERE id = v_ev_replay)
       OR NOT EXISTS (SELECT 1 FROM public.instadm_inbound_events WHERE id = v_ev_unk)
       OR (SELECT username FROM public.instadm_contacts WHERE id = v_cnt_ret) IS NOT NULL THEN
      RAISE EXCEPTION 'Stage 9.7 privacy retention cleanup failed checks: %', v_ret_res;
    END IF;
  END;

  -- J) Stage 9.8 isolated InstaDM Cloudinary media upload intents, finalize,
  --    RLS denial & non-partial FK index check
  DECLARE
    v_intent_fin UUID;
    v_intent_abnd UUID;
    v_fin_res JSONB;
    v_unidx INTEGER := 0;
  BEGIN
    IF pg_catalog.has_table_privilege('anon', 'public.instadm_media_upload_intents', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'public.instadm_media_upload_intents', 'SELECT') THEN
      RAISE EXCEPTION 'public.instadm_media_upload_intents must reject client privileges';
    END IF;

    SELECT pg_catalog.count(*)::INTEGER INTO v_unidx
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cls.relnamespace
     WHERE con.contype = 'f'
       AND n.nspname = 'public'
       AND cls.relname = 'instadm_media_upload_intents'
       AND NOT EXISTS (
         SELECT 1 FROM pg_index ix
          WHERE ix.indrelid = con.conrelid
            AND ix.indisvalid
            AND ix.indpred IS NULL
            AND ix.indnkeyatts >= array_length(con.conkey, 1)
            AND (ix.indkey::int2[])[0:array_length(con.conkey, 1) - 1] = con.conkey::int2[]
       );
    IF v_unidx > 0 THEN
      RAISE EXCEPTION 'Missing non-partial FK covering index on public.instadm_media_upload_intents';
    END IF;

    -- Create separate fresh active workspace for isolated upload test
    DECLARE
      v_ws_med UUID := gen_random_uuid();
      v_pub_fin TEXT;
    BEGIN
      INSERT INTO public.workspaces (id, name, owner_id, slug, status)
      VALUES (v_ws_med, 'Media WS', v_owner_a, 'med-' || substr(v_run, 1, 12), 'active');
      INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
      VALUES (v_ws_med, v_owner_a, 'owner', 'active') ON CONFLICT DO NOTHING;

      v_intent_fin := public.instadm_reserve_media_upload(v_ws_med, v_owner_a, 'instadm_card');
      v_intent_abnd := public.instadm_reserve_media_upload(v_ws_med, v_owner_a, 'instadm_attachment');
      IF v_intent_fin IS NULL OR v_intent_abnd IS NULL THEN
        RAISE EXCEPTION 'InstaDM media reservation failed unexpectedly';
      END IF;

      -- Cross-folder or non-instadm public_id finalize must fail validation cleanly
      v_pub_fin := 'biolio/workspaces/' || v_ws_med::text || '/gallery/asset_' || replace(v_intent_fin::text, '-', '');
      v_fin_res := public.instadm_finalize_media_upload(
        v_intent_fin, v_ws_med, v_owner_a, 'instadm_card', 'Alt text',
        'cld_asset_1', v_pub_fin, 'png', 2048, 800, 600,
        'https://res.cloudinary.com/biolio-dev/image/authenticated/s--abc12345--/' || v_pub_fin || '.png'
      );
      IF v_fin_res->>'ok' IS DISTINCT FROM 'false' THEN
        RAISE EXCEPTION 'Finalize must reject Bio folder path for instadm_card: %', v_fin_res;
      END IF;

      -- Valid isolated /instadm/ path finalizes cleanly and clears intent
      v_pub_fin := 'biolio/workspaces/' || v_ws_med::text || '/instadm/instadm_card/asset_' || replace(v_intent_fin::text, '-', '');
      v_fin_res := public.instadm_finalize_media_upload(
        v_intent_fin, v_ws_med, v_owner_a, 'instadm_card', 'Card Art',
        'cld_asset_1', v_pub_fin, 'png', 2048, 800, 600,
        'https://res.cloudinary.com/biolio-dev/image/authenticated/s--abc12345--/' || v_pub_fin || '.png'
      );
      IF v_fin_res->>'ok' IS DISTINCT FROM 'true' THEN
        RAISE EXCEPTION 'Valid isolated InstaDM media finalize failed: %', v_fin_res;
      END IF;

      -- Claim stale abandoned intent safely
      UPDATE public.instadm_media_upload_intents
         SET created_at = clock_timestamp() - INTERVAL '8 hours'
       WHERE id = v_intent_abnd;

      IF NOT EXISTS (
        SELECT 1 FROM public.instadm_claim_stale_media_upload_intents(clock_timestamp() - INTERVAL '6 hours', 10) cl
         WHERE cl.id = v_intent_abnd AND cl.has_media_asset IS FALSE
      ) THEN
        RAISE EXCEPTION 'Stale abandoned InstaDM intent claim missed v_intent_abnd';
      END IF;

      PERFORM public.instadm_release_failed_media_upload_intents(ARRAY[v_intent_abnd]);
      IF (SELECT cleanup_claimed_at FROM public.instadm_media_upload_intents WHERE id = v_intent_abnd) IS NOT NULL THEN
        RAISE EXCEPTION 'Release failed to reset cleanup_claimed_at';
      END IF;

      IF public.instadm_delete_media_upload_intents(ARRAY[v_intent_abnd]) <> 1 THEN
        RAISE EXCEPTION 'Expected delete of 1 abandoned intent';
      END IF;
    END;
  END;

  -- K) Stage 9.9 bilingual operational notifications: preferences RLS, non-partial
  --    FK indexes, atomic dedup ledger, finalization & 90-day retention purge
  DECLARE
    v_ws_notif UUID := gen_random_uuid();
    v_stranger UUID := gen_random_uuid();
    v_notif_res JSONB;
    v_claim1 JSONB;
    v_claim2 JSONB;
    v_fin_notif JSONB;
    v_purge_notif JSONB;
    v_deliv_old UUID := gen_random_uuid();
    v_deliv_fresh UUID;
    v_dedup_key TEXT := 'token_expiring:ws:' || v_ws_notif::text || ':u:' || v_owner_a::text || ':2026-12-18';
    v_unidx_k INTEGER := 0;
    v_rls_forced BOOLEAN := FALSE;
    v_policy_cnt INTEGER := 0;
  BEGIN
    INSERT INTO public.workspaces (id, name, owner_id, slug, status)
    VALUES (v_ws_notif, 'Notif WS', v_owner_a, 'ntf-' || substr(v_run, 1, 12), 'active');
    INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
    VALUES (v_ws_notif, v_owner_a, 'owner', 'active') ON CONFLICT DO NOTHING;

    IF pg_catalog.has_table_privilege('anon', 'public.instadm_notification_preferences', 'SELECT')
       OR pg_catalog.has_table_privilege('anon', 'private_integrations.instadm_notification_deliveries', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'private_integrations.instadm_notification_deliveries', 'SELECT') THEN
      RAISE EXCEPTION 'Stage 9.9 notification tables violated least-privilege grants';
    END IF;

    SELECT c.relrowsecurity AND c.relforcerowsecurity INTO v_rls_forced
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = 'instadm_notification_preferences';
    IF v_rls_forced IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'public.instadm_notification_preferences must enable FORCE ROW LEVEL SECURITY';
    END IF;

    SELECT pg_catalog.count(*)::INTEGER INTO v_policy_cnt
      FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'instadm_notification_preferences';
    IF v_policy_cnt < 4 THEN
      RAISE EXCEPTION 'Expected 4 strict RLS policies on instadm_notification_preferences, found %', v_policy_cnt;
    END IF;

    SELECT pg_catalog.count(*)::INTEGER INTO v_unidx_k
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cls.relnamespace
     WHERE con.contype = 'f'
       AND (
         (n.nspname = 'public' AND cls.relname = 'instadm_notification_preferences')
         OR (n.nspname = 'private_integrations' AND cls.relname = 'instadm_notification_deliveries')
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_index ix
          WHERE ix.indrelid = con.conrelid
            AND ix.indisvalid
            AND ix.indpred IS NULL
            AND ix.indnkeyatts >= array_length(con.conkey, 1)
            AND (ix.indkey::int2[])[0:array_length(con.conkey, 1) - 1] = con.conkey::int2[]
       );
    IF v_unidx_k > 0 THEN
      RAISE EXCEPTION 'Missing non-partial FK covering index on Stage 9.9 notification tables (% found)', v_unidx_k;
    END IF;

    -- Closed workspace (v_ws_a from Section I) and non-member access must fail closed
    v_notif_res := public.instadm_get_or_init_notification_preferences(v_ws_a, v_owner_a, 'en');
    IF v_notif_res->>'ok' IS DISTINCT FROM 'false' OR v_notif_res->>'code' IS DISTINCT FROM 'FORBIDDEN' THEN
      RAISE EXCEPTION 'Expected FORBIDDEN for closed_anonymized workspace: %', v_notif_res;
    END IF;

    v_notif_res := public.instadm_get_or_init_notification_preferences(v_ws_notif, v_stranger, 'en');
    IF v_notif_res->>'ok' IS DISTINCT FROM 'false' OR v_notif_res->>'code' IS DISTINCT FROM 'FORBIDDEN' THEN
      RAISE EXCEPTION 'Expected FORBIDDEN for non-member notification preferences: %', v_notif_res;
    END IF;

    -- Active workspace member gets initialized defaults & can persist ES locale + toggles + audit
    v_notif_res := public.instadm_get_or_init_notification_preferences(v_ws_notif, v_owner_a, 'en');
    IF v_notif_res->>'ok' IS DISTINCT FROM 'true'
       OR (v_notif_res->'preferences'->>'locale') IS DISTINCT FROM 'en'
       OR (v_notif_res->'preferences'->>'token_expiring_enabled')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'Unexpected default notification preferences: %', v_notif_res;
    END IF;

    v_notif_res := public.instadm_upsert_notification_preferences(
      v_ws_notif, v_owner_a, v_owner_a, 'es', TRUE, FALSE, TRUE, TRUE
    );
    IF v_notif_res->>'ok' IS DISTINCT FROM 'true'
       OR (v_notif_res->'preferences'->>'locale') IS DISTINCT FROM 'es'
       OR (v_notif_res->'preferences'->>'channel_disconnected_enabled')::boolean IS NOT FALSE
       OR (v_notif_res->'preferences'->>'weekly_digest_enabled')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'Notification preference update mismatch: %', v_notif_res;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM public.instadm_audit_logs
       WHERE workspace_id = v_ws_notif
         AND actor_user_id = v_owner_a
         AND action = 'workspace.notifications_updated'
    ) THEN
      RAISE EXCEPTION 'Missing workspace.notifications_updated audit log entry';
    END IF;

    -- Atomic dedup claim: first claim succeeds, second identical claim suppresses duplicate
    v_claim1 := public.instadm_claim_notification_delivery(
      v_ws_notif, 'token_expiring', v_dedup_key, 'es', repeat('a', 64), v_owner_a, NULL, '{"bucket":"2026-12-18"}'::jsonb
    );
    IF v_claim1->>'ok' IS DISTINCT FROM 'true' OR (v_claim1->>'claimed')::boolean IS NOT TRUE THEN
      RAISE EXCEPTION 'Expected first notification dedup claim to succeed: %', v_claim1;
    END IF;
    v_deliv_fresh := (v_claim1->>'delivery_id')::uuid;

    v_claim2 := public.instadm_claim_notification_delivery(
      v_ws_notif, 'token_expiring', v_dedup_key, 'es', repeat('a', 64), v_owner_a, NULL, '{"bucket":"2026-12-18"}'::jsonb
    );
    IF v_claim2->>'ok' IS DISTINCT FROM 'true'
       OR (v_claim2->>'claimed')::boolean IS NOT FALSE
       OR v_claim2->>'reason' IS DISTINCT FROM 'duplicate_dedup_key' THEN
      RAISE EXCEPTION 'Expected duplicate notification dedup claim suppression: %', v_claim2;
    END IF;

    v_fin_notif := public.instadm_finalize_notification_delivery(
      v_deliv_fresh, 'skipped_unconfigured', 'none', NULL, 'mail_provider_not_configured'
    );
    IF v_fin_notif->>'ok' IS DISTINCT FROM 'true'
       OR (SELECT status FROM private_integrations.instadm_notification_deliveries WHERE id = v_deliv_fresh) <> 'skipped_unconfigured' THEN
      RAISE EXCEPTION 'Notification finalize failed: %', v_fin_notif;
    END IF;

    -- Aged (>90d) delivery is purged while recent delivery stays intact
    INSERT INTO private_integrations.instadm_notification_deliveries (
      id, workspace_id, user_id, notification_kind, dedup_key, locale, recipient_email_hash, status, provider, created_at
    ) VALUES (
      v_deliv_old, v_ws_notif, v_owner_a, 'weekly_digest', 'old:' || v_run, 'en', repeat('b', 64), 'sent', 'resend', now() - INTERVAL '120 days'
    );

    v_purge_notif := public.instadm_purge_old_notification_deliveries(90, 100);
    IF v_purge_notif->>'ok' IS DISTINCT FROM 'true'
       OR EXISTS (SELECT 1 FROM private_integrations.instadm_notification_deliveries WHERE id = v_deliv_old)
       OR NOT EXISTS (SELECT 1 FROM private_integrations.instadm_notification_deliveries WHERE id = v_deliv_fresh) THEN
      RAISE EXCEPTION 'Notification delivery retention purge failed: %', v_purge_notif;
    END IF;
  END;

  -- L) Stage 9.10 global Phase 9 security, least-privilege, search_path, non-partial
  --    FK index, and composite hot-path index audit across all Phase 9 objects
  DECLARE
    v_priv_leak_tbl RECORD;
    v_no_rls_tbl RECORD;
    v_unidx_global RECORD;
    v_unsafe_fn RECORD;
    v_hot_idx TEXT;
  BEGIN
    -- Every private_integrations table must enable RLS and deny anon/authenticated
    FOR v_priv_leak_tbl IN
      SELECT n.nspname, c.relname, c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'private_integrations'
         AND c.relkind = 'r'
    LOOP
      IF NOT v_priv_leak_tbl.relrowsecurity THEN
        RAISE EXCEPTION 'private_integrations.% missing RLS', v_priv_leak_tbl.relname;
      END IF;
      IF pg_catalog.has_table_privilege('anon', 'private_integrations.' || v_priv_leak_tbl.relname, 'SELECT')
         OR pg_catalog.has_table_privilege('authenticated', 'private_integrations.' || v_priv_leak_tbl.relname, 'SELECT') THEN
        RAISE EXCEPTION 'private_integrations.% leaked SELECT privilege to client role', v_priv_leak_tbl.relname;
      END IF;
    END LOOP;

    -- Every public instadm/automation table must enable RLS
    FOR v_no_rls_tbl IN
      SELECT c.relname, c.relrowsecurity
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relkind = 'r'
         AND (
           c.relname LIKE 'instadm\_%' ESCAPE '\'
           OR c.relname IN ('instagram_connections', 'automation_rules')
         )
    LOOP
      IF NOT v_no_rls_tbl.relrowsecurity THEN
        RAISE EXCEPTION 'public.% must enable RLS', v_no_rls_tbl.relname;
      END IF;
    END LOOP;

    -- All Phase 9 tables must have zero foreign keys missing a non-partial B-tree covering index
    SELECT n.nspname, cls.relname, con.conname
      INTO v_unidx_global
      FROM pg_constraint con
      JOIN pg_class cls ON cls.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = cls.relnamespace
     WHERE con.contype = 'f'
       AND (
         (
           n.nspname = 'private_integrations'
           AND cls.relname IN (
             'instadm_maintenance_tasks',
             'instadm_maintenance_runs',
             'instadm_operator_recovery_audit',
             'instadm_notification_deliveries'
           )
         )
         OR (
           n.nspname = 'public'
           AND cls.relname IN (
             'instadm_notification_preferences',
             'instadm_media_upload_intents'
           )
         )
       )
       AND NOT EXISTS (
         SELECT 1 FROM pg_index ix
          WHERE ix.indrelid = con.conrelid
            AND ix.indisvalid
            AND ix.indpred IS NULL
            AND ix.indnkeyatts >= array_length(con.conkey, 1)
            AND (ix.indkey::int2[])[0:array_length(con.conkey, 1) - 1] = con.conkey::int2[]
       )
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Unindexed FK without non-partial covering index: %.% (%)',
        v_unidx_global.nspname, v_unidx_global.relname, v_unidx_global.conname;
    END IF;

    -- Every public.instadm_* SECURITY DEFINER function must lock search_path = '' and stay service_role/locked
    FOR v_unsafe_fn IN
      SELECT p.oid::regprocedure::text AS sig, p.proconfig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname LIKE 'instadm\_%' ESCAPE '\'
         AND p.prosecdef
    LOOP
      IF NOT (
        'search_path=""' = ANY(COALESCE(v_unsafe_fn.proconfig, ARRAY[]::TEXT[]))
        OR 'search_path=' = ANY(COALESCE(v_unsafe_fn.proconfig, ARRAY[]::TEXT[]))
      ) THEN
        RAISE EXCEPTION 'SECURITY DEFINER RPC % lacks locked search_path', v_unsafe_fn.sig;
      END IF;
    END LOOP;

    -- Stage 9.10 composite hot-path indexes must exist and be valid
    FOREACH v_hot_idx IN ARRAY ARRAY[
      'private_integrations.idx_instadm_maint_runs_status_started',
      'public.idx_instadm_data_deletion_status_requested',
      'public.idx_instadm_deliveries_ws_status_updated',
      'public.idx_ig_connections_mode_status_disc_exp'
    ] LOOP
      IF pg_catalog.to_regclass(v_hot_idx) IS NULL THEN
        RAISE EXCEPTION 'Missing Stage 9.10 hot-path index: %', v_hot_idx;
      END IF;
    END LOOP;
  END;
END
$functional_phase9$;

SELECT 'instadm_phase9_operations_passed' AS result;

ROLLBACK;
