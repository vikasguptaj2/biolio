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
  IF v_existing_admin IS NOT NULL THEN
    PERFORM set_config('biolio.p2.existing_admin', v_existing_admin::text, true);
  END IF;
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

-- 5. Admin user (if present) cannot provision a creator workspace
DO $admin_isolation$
DECLARE
  v_admin text := current_setting('biolio.p2.existing_admin', true);
  v_handle text := current_setting('biolio.p2.handle');
  v_res jsonb;
BEGIN
  IF v_admin IS NOT NULL AND v_admin <> '' THEN
    PERFORM set_config('request.jwt.claim.sub', v_admin, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    v_res := public.provision_bio_workspace('adm-' || v_handle, 'Admin Bad Test', 'Creator / Influencer', 'sunday-studio');
    IF (v_res->>'ok')::boolean IS NOT FALSE OR v_res->>'code' <> 'ADMIN_IDENTITY_CANNOT_BE_CREATOR' THEN
      RAISE EXCEPTION 'Admin identity unexpectedly allowed creator onboarding: %', v_res;
    END IF;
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

ROLLBACK;
