-- Phase 02 Auth, Onboarding, Suspension, and Account Closure PostgreSQL Verification
-- Safe rollback-only fixture: runs all checks inside BEGIN ... ROLLBACK.

BEGIN;

SELECT set_config('biolio.p2.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.p2.user_unverified', gen_random_uuid()::text, true);
SELECT set_config('biolio.p2.user_active', gen_random_uuid()::text, true);
SELECT set_config('biolio.p2.user_other', gen_random_uuid()::text, true);
SELECT set_config('biolio.p2.handle', 'p2c-' || substr(current_setting('biolio.p2.run_id'), 1, 14), true);

-- 1. Verify `on_auth_user_created` auto-provisions `public.user_profiles`
DO $seed_users$
DECLARE
  v_run text := substr(current_setting('biolio.p2.run_id'), 1, 12);
  v_unverified uuid := current_setting('biolio.p2.user_unverified')::uuid;
  v_active uuid := current_setting('biolio.p2.user_active')::uuid;
  v_other uuid := current_setting('biolio.p2.user_other')::uuid;
  v_profile_count integer;
  v_existing_admin uuid;
  v_synth_admin uuid;
BEGIN
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at
  ) VALUES (
    v_unverified, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'p2-unverified-' || v_run || '@biolio.invalid', 'unused', NULL, '{"full_name":"Unverified Creator"}'::jsonb, now(), now()
  ), (
    v_active, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'p2-active-' || v_run || '@biolio.invalid', 'unused', now(), '{"full_name":"Verified Creator"}'::jsonb, now(), now()
  ), (
    v_other, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'p2-other-' || v_run || '@biolio.invalid', 'unused', now(), '{"full_name":"Other Creator"}'::jsonb, now(), now()
  );

  SELECT count(*) INTO v_profile_count
    FROM public.user_profiles
   WHERE id IN (v_unverified, v_active, v_other) AND account_status = 'active';
  IF v_profile_count <> 3 THEN
    RAISE EXCEPTION 'on_auth_user_created trigger expected 3 active user_profiles rows, found %', v_profile_count;
  END IF;

  SELECT user_id INTO v_existing_admin
    FROM public.admin_user_roles
   WHERE is_active = true AND revoked_at IS NULL
   LIMIT 1;
  IF v_existing_admin IS NULL THEN
    v_synth_admin := gen_random_uuid();
    INSERT INTO auth.users (
      id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at
    ) VALUES (
      v_synth_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
      'p2-admin-' || v_run || '@biolio.invalid', 'unused', now(), '{"full_name":"Phase 2 Admin"}'::jsonb, now(), now()
    );
    INSERT INTO public.admin_user_roles (
      user_id, role_id, is_active, revoked_at, mfa_enforced
    ) VALUES (
      v_synth_admin, 'super_admin', true, NULL, false
    );
    v_existing_admin := v_synth_admin;
  END IF;
  PERFORM set_config('biolio.p2.existing_admin', v_existing_admin::text, true);
END $seed_users$;

-- 2. Unverified creator cannot provision workspace even as authenticated caller
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p2.user_unverified'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('biolio.p2.user_unverified'), 'role', 'authenticated')::text, true);

DO $unverified_check$
DECLARE
  v_handle text := current_setting('biolio.p2.handle');
  v_res jsonb;
BEGIN
  v_res := public.provision_bio_workspace(v_handle, 'Unverified Studio', 'Creator / Influencer', 'sunday-studio');
  IF (v_res->>'ok')::boolean IS NOT FALSE OR v_res->>'code' <> 'ACCOUNT_INACTIVE' THEN
    RAISE EXCEPTION 'Unverified user unexpectedly provisioned workspace: %', v_res;
  END IF;
END $unverified_check$;

-- 3. Active confirmed creator checks handle availability, claims atomically, and retries idempotently
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p2.user_active'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('biolio.p2.user_active'), 'role', 'authenticated')::text, true);

DO $active_provision$
DECLARE
  v_handle text := current_setting('biolio.p2.handle');
  v_res jsonb;
  v_ws uuid;
BEGIN
  IF public.check_creator_handle('signin') <> 'reserved' THEN
    RAISE EXCEPTION 'Reserved handle signin must report reserved';
  END IF;
  IF public.check_creator_handle('a!') <> 'invalid' THEN
    RAISE EXCEPTION 'Invalid handle must report invalid';
  END IF;
  IF public.check_creator_handle(v_handle) <> 'available' THEN
    RAISE EXCEPTION 'Fresh handle % must report available', v_handle;
  END IF;

  v_res := public.provision_bio_workspace(v_handle, 'Phase 2 Studio', 'Photographer / Artist', 'tokyo-cyber');
  IF (v_res->>'ok')::boolean IS NOT TRUE OR v_res->>'status' <> 'provisioned' THEN
    RAISE EXCEPTION 'Confirmed creator onboarding failed: %', v_res;
  END IF;
  v_ws := (v_res->>'workspace_id')::uuid;
  PERFORM set_config('biolio.p2.ws', v_ws::text, true);

  v_res := public.provision_bio_workspace('different-' || v_handle, 'Phase 2 Studio', 'Photographer / Artist', 'sunday-studio');
  IF (v_res->>'ok')::boolean IS NOT TRUE OR v_res->>'status' <> 'existing' OR (v_res->>'workspace_id')::uuid <> v_ws THEN
    RAISE EXCEPTION 'Idempotent onboarding retry failed: %', v_res;
  END IF;

  IF NOT public.is_active_workspace_member(v_ws) OR NOT public.can_edit_workspace(v_ws) THEN
    RAISE EXCEPTION 'Active creator owner must pass RLS workspace membership helpers';
  END IF;
END $active_provision$;

-- 4. Second creator cannot hijack already claimed handle
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p2.user_other'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('biolio.p2.user_other'), 'role', 'authenticated')::text, true);

DO $duplicate_handle$
DECLARE
  v_handle text := current_setting('biolio.p2.handle');
  v_res jsonb;
BEGIN
  IF public.check_creator_handle(v_handle) <> 'taken' THEN
    RAISE EXCEPTION 'Claimed handle % must report taken', v_handle;
  END IF;
  v_res := public.provision_bio_workspace(v_handle, 'Hijack Attempt', 'Creator / Influencer', 'sunday-studio');
  IF (v_res->>'ok')::boolean IS NOT FALSE OR v_res->>'code' <> 'HANDLE_TAKEN' THEN
    RAISE EXCEPTION 'Duplicate handle hijack was not rejected cleanly: %', v_res;
  END IF;
END $duplicate_handle$;

-- 5. Admin user MUST exist in isolated fixture and cannot provision a creator workspace
DO $admin_isolation$
DECLARE
  v_admin text := current_setting('biolio.p2.existing_admin', true);
  v_handle text := current_setting('biolio.p2.handle');
  v_res jsonb;
BEGIN
  IF v_admin IS NULL OR v_admin = '' THEN
    RAISE EXCEPTION 'Expected synthetic or existing active admin row for isolation check';
  END IF;
  PERFORM set_config('request.jwt.claim.sub', v_admin, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_res := public.provision_bio_workspace('adm-' || v_handle, 'Admin Bad Test', 'Creator / Influencer', 'sunday-studio');
  IF (v_res->>'ok')::boolean IS NOT FALSE OR v_res->>'code' <> 'ADMIN_IDENTITY_CANNOT_BE_CREATOR' THEN
    RAISE EXCEPTION 'Admin identity unexpectedly allowed creator onboarding: %', v_res;
  END IF;
END $admin_isolation$;

-- 6. Suspending creator profile revokes RLS workspace helpers cleanly
RESET ROLE;
UPDATE public.user_profiles
   SET account_status = 'suspended', suspended_reason = 'Phase 2 test'
 WHERE id = current_setting('biolio.p2.user_active')::uuid;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p2.user_active'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('biolio.p2.user_active'), 'role', 'authenticated')::text, true);

DO $suspended_check$
DECLARE
  v_ws uuid := current_setting('biolio.p2.ws')::uuid;
BEGIN
  IF public.is_active_workspace_member(v_ws) OR public.can_edit_workspace(v_ws) THEN
    RAISE EXCEPTION 'Suspended creator must immediately fail RLS workspace helpers';
  END IF;
END $suspended_check$;

-- 7. Task 01: consume_rate_limit RPC + rate_limits RLS & privilege checks
RESET ROLE;
DO $rate_limit_check$
DECLARE
  v_bucket text := 'p2:sql:' || current_setting('biolio.p2.run_id');
  v_rejected boolean;
  v_hits integer;
BEGIN
  IF NOT public.consume_rate_limit(v_bucket, 60, 2) THEN
    RAISE EXCEPTION 'Expected first consume_rate_limit call to succeed';
  END IF;
  IF NOT public.consume_rate_limit(v_bucket, 60, 2) THEN
    RAISE EXCEPTION 'Expected second consume_rate_limit call within limit to succeed';
  END IF;
  IF public.consume_rate_limit(v_bucket, 60, 2) THEN
    RAISE EXCEPTION 'Expected third consume_rate_limit call exceeding max_hits=2 to return false';
  END IF;

  UPDATE public.rate_limits
     SET reset_at = now() - interval '2 seconds'
   WHERE bucket_key = v_bucket;

  IF NOT public.consume_rate_limit(v_bucket, 60, 2) THEN
    RAISE EXCEPTION 'Expected consume_rate_limit after expired window to succeed';
  END IF;
  SELECT hit_count INTO STRICT v_hits FROM public.rate_limits WHERE bucket_key = v_bucket;
  IF v_hits <> 1 THEN
    RAISE EXCEPTION 'Expected hit_count to reset to 1 after window expiry, got %', v_hits;
  END IF;

  v_rejected := false;
  BEGIN
    PERFORM public.consume_rate_limit('', 60, 2);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_rejected := true;
  END;
  IF NOT v_rejected THEN
    RAISE EXCEPTION 'Expected empty bucket_key to raise SQLSTATE 22023';
  END IF;

  IF pg_catalog.has_function_privilege('anon', 'public.consume_rate_limit(text, integer, integer)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.consume_rate_limit(text, integer, integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon/authenticated must not have EXECUTE privilege on consume_rate_limit';
  END IF;

  IF pg_catalog.has_table_privilege('anon', 'public.rate_limits', 'SELECT')
     OR pg_catalog.has_table_privilege('authenticated', 'public.rate_limits', 'SELECT') THEN
    RAISE EXCEPTION 'anon/authenticated must not have table privileges on rate_limits';
  END IF;
END $rate_limit_check$;

-- 8. Task 03: billing_plans & platform_settings RLS isolation (no 42501 for anon)
SET LOCAL ROLE anon;
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claims', '{"role":"anon"}'::text, true);

DO $catalog_anon_check$
DECLARE
  v_active_count integer;
  v_inactive_leaked integer;
  v_private_settings integer;
BEGIN
  IF pg_catalog.has_function_privilege('anon', 'public.has_admin_permission(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon must NOT have EXECUTE privilege on has_admin_permission';
  END IF;

  SELECT count(*) INTO v_active_count FROM public.billing_plans;
  SELECT count(*) INTO v_inactive_leaked FROM public.billing_plans WHERE is_active_for_sale IS DISTINCT FROM true;
  IF v_active_count < 1 OR v_inactive_leaked <> 0 THEN
    RAISE EXCEPTION 'Unexpected anon billing_plans visibility: active=%, inactive=%', v_active_count, v_inactive_leaked;
  END IF;

  SELECT count(*) INTO v_private_settings FROM public.platform_settings WHERE is_public_readable IS DISTINCT FROM true;
  IF v_private_settings <> 0 THEN
    RAISE EXCEPTION 'Unexpected anon private platform_settings visibility: %', v_private_settings;
  END IF;
END $catalog_anon_check$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p2.existing_admin'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', current_setting('biolio.p2.existing_admin'), 'role', 'authenticated')::text, true);

DO $catalog_admin_check$
DECLARE
  v_total_plans integer;
BEGIN
  SELECT count(*) INTO v_total_plans FROM public.billing_plans;
  IF v_total_plans < 7 THEN
    RAISE EXCEPTION 'Expected authenticated super_admin to see all seeded billing_plans (found %)', v_total_plans;
  END IF;
END $catalog_admin_check$;

-- 9. Task 06: atomic account deletion lease coordination & active partial unique index
RESET ROLE;
DO $deletion_lease_check$
DECLARE
  v_other uuid := current_setting('biolio.p2.user_other')::uuid;
  v_other_ws uuid := gen_random_uuid();
  v_claim1 jsonb;
  v_claim2 jsonb;
  v_claim3 jsonb;
  v_claim4 jsonb;
  v_prog jsonb;
  v_comp jsonb;
  v_req_id uuid;
  v_status text;
  v_summary text;
  v_dup_rejected boolean := false;
BEGIN
  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES (v_other_ws, 'Lease Test Workspace', v_other, 'p2lease-' || substr(current_setting('biolio.p2.run_id'), 1, 10), 'active');

  v_claim1 := public.claim_or_create_account_deletion(v_other, v_other_ws, 'other@biolio.invalid', 'worker-a', 60);
  IF v_claim1->>'outcome' IS DISTINCT FROM 'claimed' THEN
    RAISE EXCEPTION 'Expected initial deletion lease claim to succeed, got %', v_claim1;
  END IF;
  v_req_id := (v_claim1->>'requestId')::uuid;

  v_claim2 := public.claim_or_create_account_deletion(v_other, v_other_ws, 'other@biolio.invalid', 'worker-b', 60);
  IF v_claim2->>'outcome' IS DISTINCT FROM 'in_progress' OR (v_claim2->>'requestId')::uuid IS DISTINCT FROM v_req_id THEN
    RAISE EXCEPTION 'Expected second worker to observe in_progress lease conflict, got %', v_claim2;
  END IF;

  -- Wrong lease owner cannot release worker-a lease
  PERFORM public.release_account_deletion_lease(v_req_id, 'worker-b');
  IF (public.claim_or_create_account_deletion(v_other, v_other_ws, 'other@biolio.invalid', 'worker-c', 60))->>'outcome' IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'Wrong lease owner unexpectedly released foreign deletion lease';
  END IF;

  -- True owner releases lease, enabling takeover
  PERFORM public.release_account_deletion_lease(v_req_id, 'worker-a');
  v_claim3 := public.claim_or_create_account_deletion(v_other, v_other_ws, 'other@biolio.invalid', 'worker-b', 60);
  IF v_claim3->>'outcome' IS DISTINCT FROM 'claimed' OR (v_claim3->>'requestId')::uuid IS DISTINCT FROM v_req_id THEN
    RAISE EXCEPTION 'Expected takeover claim after lease release, got %', v_claim3;
  END IF;

  -- Active lease owner can save checkpoint and renew lease
  v_prog := public.update_account_deletion_progress(
    v_req_id,
    'worker-b',
    'biolio_erasure_state:{"version":1,"auditLogged":true,"igRevoked":false,"rulesDisabled":false,"bioUnpublished":false,"workspaceClosed":false,"profileAnonymized":false,"authDisabled":false}',
    60
  );
  IF (v_prog->>'ok')::boolean IS NOT TRUE OR NULLIF(v_prog->>'leaseExpiresAt', '') IS NULL THEN
    RAISE EXCEPTION 'Active lease owner failed progress checkpoint/renewal: %', v_prog;
  END IF;

  -- Expired / stolen worker-a CANNOT overwrite worker-b checkpoint or finalize request
  v_prog := public.update_account_deletion_progress(
    v_req_id,
    'worker-a',
    'biolio_erasure_state:{"version":1,"auditLogged":false,"igRevoked":false,"rulesDisabled":false,"bioUnpublished":false,"workspaceClosed":false,"profileAnonymized":false,"authDisabled":false}',
    60
  );
  IF (v_prog->>'ok')::boolean IS NOT FALSE OR v_prog->>'reason' IS DISTINCT FROM 'lease_stolen' THEN
    RAISE EXCEPTION 'Stolen worker-a unexpectedly wrote progress: %', v_prog;
  END IF;

  v_comp := public.complete_account_deletion(v_req_id, 'worker-a', 'deleted@biolio.invalid', 'stale-final', now());
  IF (v_comp->>'ok')::boolean IS NOT FALSE OR v_comp->>'reason' IS DISTINCT FROM 'lease_stolen' THEN
    RAISE EXCEPTION 'Stolen worker-a unexpectedly completed deletion: %', v_comp;
  END IF;

  -- Expired lease owner (even before another worker claims) MUST be fenced out
  UPDATE public.data_requests
     SET completion_summary = 'biolio_erasure_state:{"version":1,"auditLogged":true,"leaseOwner":"worker-b","leaseExpiresAt":"2020-01-01T00:00:00.000Z"}'
   WHERE id = v_req_id;

  v_prog := public.update_account_deletion_progress(
    v_req_id,
    'worker-b',
    'biolio_erasure_state:{"version":1,"auditLogged":true,"igRevoked":true}',
    60
  );
  IF (v_prog->>'ok')::boolean IS NOT FALSE OR v_prog->>'reason' IS DISTINCT FROM 'lease_expired' THEN
    RAISE EXCEPTION 'Expired worker-b unexpectedly updated checkpoint: %', v_prog;
  END IF;

  v_comp := public.complete_account_deletion(v_req_id, 'worker-b', 'deleted@biolio.invalid', 'expired-final', now());
  IF (v_comp->>'ok')::boolean IS NOT FALSE OR v_comp->>'reason' IS DISTINCT FROM 'lease_expired' THEN
    RAISE EXCEPTION 'Expired worker-b unexpectedly completed deletion: %', v_comp;
  END IF;

  -- New worker-d reclaims expired lease and finalizes cleanly; duplicate complete fails safely
  v_claim4 := public.claim_or_create_account_deletion(v_other, v_other_ws, 'other@biolio.invalid', 'worker-d', 60);
  IF v_claim4->>'outcome' IS DISTINCT FROM 'claimed' THEN
    RAISE EXCEPTION 'Expected worker-d to reclaim expired lease, got %', v_claim4;
  END IF;
  v_comp := public.complete_account_deletion(v_req_id, 'worker-d', 'deleted@biolio.invalid', 'worker-d-final', now());
  IF (v_comp->>'ok')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION 'Valid worker-d completion failed: %', v_comp;
  END IF;
  v_comp := public.complete_account_deletion(v_req_id, 'worker-d', 'deleted@biolio.invalid', 'overwrite-attempt', now());
  SELECT status, completion_summary INTO STRICT v_status, v_summary FROM public.data_requests WHERE id = v_req_id;
  IF (v_comp->>'ok')::boolean IS NOT FALSE OR v_comp->>'reason' IS DISTINCT FROM 'already_completed'
     OR v_status IS DISTINCT FROM 'completed' OR v_summary IS DISTINCT FROM 'worker-d-final' THEN
    RAISE EXCEPTION 'Completed deletion row overwritten or invalid state: comp=%, status=%, summary=%', v_comp, v_status, v_summary;
  END IF;

  -- Restore active processing deletion row momentarily to assert partial unique index blocks duplicates
  UPDATE public.data_requests SET status = 'processing' WHERE id = v_req_id;

  -- Partial unique index blocks duplicate active deletion rows for same workspace/user
  BEGIN
    INSERT INTO public.data_requests (user_id, workspace_id, requester_email, request_type, status)
    VALUES (v_other, v_other_ws, 'other@biolio.invalid', 'deletion', 'processing');
  EXCEPTION WHEN unique_violation THEN
    v_dup_rejected := true;
  END;
  IF NOT v_dup_rejected THEN
    RAISE EXCEPTION 'uidx_data_requests_one_active_deletion did not reject duplicate active deletion row';
  END IF;

  IF pg_catalog.has_function_privilege('anon', 'public.claim_or_create_account_deletion(uuid, uuid, text, text, integer)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.claim_or_create_account_deletion(uuid, uuid, text, text, integer)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.update_account_deletion_progress(uuid, text, text, integer)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.update_account_deletion_progress(uuid, text, text, integer)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('anon', 'public.complete_account_deletion(uuid, text, text, text, timestamptz)', 'EXECUTE')
     OR pg_catalog.has_function_privilege('authenticated', 'public.complete_account_deletion(uuid, text, text, text, timestamptz)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon/authenticated must not have EXECUTE privilege on deletion lease RPCs';
  END IF;
END $deletion_lease_check$;

SELECT 'phase02_auth_lifecycle_passed' AS result;

ROLLBACK;
