-- Phase 01 Database Reconciliation & Security Hardening Verification Fixture
-- Safe transactional test: wraps all mutations in BEGIN ... ROLLBACK.
-- Run via local psql or Supabase SQL Editor after applying 20261203153000_phase01_reconcile_and_hardening.sql.

BEGIN;

-- 1. Schema, Seed, Index, and Legacy Overload Checks
DO $checks$
DECLARE
  v_bad_count integer;
  v_proc_def text;
BEGIN
  -- S08: admin_sessions.last_seen_at & admin_user_roles.mfa_enforced
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'admin_sessions' AND column_name = 'last_seen_at'
  ) THEN
    RAISE EXCEPTION 'Missing column public.admin_sessions.last_seen_at';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'admin_user_roles' AND column_name = 'mfa_enforced'
  ) THEN
    RAISE EXCEPTION 'Missing column public.admin_user_roles.mfa_enforced';
  END IF;

  -- S16: billing_plans 'free' retired & 'free_default' aligned to Starter (Biolio Bio Free) in INR
  IF EXISTS (
    SELECT 1 FROM public.billing_plans WHERE id = 'free' AND is_active_for_sale IS DISTINCT FROM false
  ) THEN
    RAISE EXCEPTION 'billing_plans id=free must have is_active_for_sale = false';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.billing_plans
    WHERE id = 'free_default'
      AND name = 'Starter (Biolio Bio Free)'
      AND currency = 'INR'
  ) THEN
    RAISE EXCEPTION 'billing_plans id=free_default not aligned to Starter (Biolio Bio Free) in INR';
  END IF;

  -- S17: 6 baseline feature_flags & reserved handles
  SELECT count(*) INTO v_bad_count
  FROM (VALUES
    ('killswitch.instagram_webhooks'),
    ('killswitch.automation_dispatch'),
    ('killswitch.public_bio_writes'),
    ('killswitch.coupon_redemptions'),
    ('feature.new_creator_onboarding'),
    ('feature.public_contact_inquiries')
  ) AS req(k)
  WHERE NOT EXISTS (SELECT 1 FROM public.feature_flags ff WHERE ff.key = req.k);

  IF v_bad_count > 0 THEN
    RAISE EXCEPTION 'Missing % baseline feature_flags rows', v_bad_count;
  END IF;

  IF (SELECT count(*) FROM public.reserved_handles WHERE handle IN ('content', 'inquiries')) < 2 THEN
    RAISE EXCEPTION 'Missing reserved_handles entries for content and/or inquiries';
  END IF;

  -- S16: legacy duplicate RPC overloads removed
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND (
        (p.proname = 'process_razorpay_payment' AND p.pronargs = 5) OR
        (p.proname = 'process_razorpay_refund' AND p.pronargs = 3) OR
        (p.proname = 'reserve_coupon_for_checkout' AND p.pronargs = 10)
      )
  ) THEN
    RAISE EXCEPTION 'Legacy billing/coupon RPC overload still exists in public schema';
  END IF;

  -- S17: required RPCs exist
  FOR v_proc_def IN
    SELECT req_fn FROM (VALUES
      ('project_workspace_entitlements(uuid)'),
      ('is_module_unlocked(uuid,text)'),
      ('admin_bootstrap_super_admin(uuid)'),
      ('admin_get_health_snapshot(uuid,text)'),
      ('upsert_instagram_credentials(uuid,text,integer)'),
      ('get_instagram_credentials(uuid)'),
      ('delete_instagram_credentials(uuid)')
    ) AS req(req_fn)
    WHERE to_regprocedure('public.' || req_fn) IS NULL
  LOOP
    RAISE EXCEPTION 'Missing expected RPC: public.%', v_proc_def;
  END LOOP;

  -- S17: admin_get_health_snapshot includes dead_letter and paused
  v_proc_def := pg_get_functiondef(to_regprocedure('public.admin_get_health_snapshot(uuid,text)'));
  IF position('dead_letter' IN v_proc_def) = 0 OR position('paused' IN v_proc_def) = 0 THEN
    RAISE EXCEPTION 'admin_get_health_snapshot missing dead_letter or paused health telemetry states';
  END IF;

  -- S19: duplicate analytics index dropped
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'idx_analytics_events_workspace_time'
  ) THEN
    RAISE EXCEPTION 'Duplicate index public.idx_analytics_events_workspace_time should be dropped';
  END IF;
END
$checks$;

-- 2. Functional Transactional Checks (Entitlements, Single Admin, IG Credentials, Health)
SELECT set_config('biolio.p01.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.p01.creator_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.admin_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.stranger_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.workspace_id', gen_random_uuid()::text, true);

DO $functional$
DECLARE
  v_run_id text := current_setting('biolio.p01.run_id');
  v_creator_id uuid := current_setting('biolio.p01.creator_id')::uuid;
  v_admin_id uuid := current_setting('biolio.p01.admin_id')::uuid;
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
  v_ig_state text;
  v_rejected boolean;
  v_cred_matches integer;
  v_existing_super uuid;
  v_health jsonb;
BEGIN
  -- Seed synthetic creator and candidate super_admin users
  INSERT INTO auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at
  ) VALUES (
    v_creator_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'phase01-creator-' || v_run_id || '@biolio.invalid', 'unused', now(), now(), now()
  ), (
    v_admin_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'phase01-admin-' || v_run_id || '@biolio.invalid', 'unused', now(), now(), now()
  );

  INSERT INTO public.user_profiles (id, email, full_name)
  VALUES
    (v_creator_id, 'phase01-creator-' || v_run_id || '@biolio.invalid', 'Phase01 Creator'),
    (v_admin_id, 'phase01-admin-' || v_run_id || '@biolio.invalid', 'Phase01 Admin')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug)
  VALUES (v_workspace_id, 'Phase01 Test Workspace', v_creator_id, 'phase01-' || substr(v_run_id, 1, 16));

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_workspace_id, v_creator_id, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  -- S16: project_workspace_entitlements locks IG module by default when no IG sub exists
  PERFORM public.project_workspace_entitlements(v_workspace_id);
  SELECT ig_state INTO v_ig_state
  FROM public.workspace_entitlements
  WHERE workspace_id = v_workspace_id;

  IF v_ig_state IS DISTINCT FROM 'locked' THEN
    RAISE EXCEPTION 'Expected default ig_state = locked, got %', v_ig_state;
  END IF;

  -- S08: admin_bootstrap_super_admin rejects workspace members
  v_rejected := false;
  BEGIN
    PERFORM public.admin_bootstrap_super_admin(v_creator_id);
  EXCEPTION WHEN OTHERS THEN
    v_rejected := true;
  END;

  IF NOT v_rejected THEN
    RAISE EXCEPTION 'admin_bootstrap_super_admin must reject users with creator workspace membership';
  END IF;

  -- S08: single super_admin bootstrap & mfa_enforced = false
  SELECT user_id INTO v_existing_super
  FROM public.admin_user_roles
  WHERE role_id = 'super_admin' AND is_active = true
  LIMIT 1;

  IF v_existing_super IS NULL THEN
    PERFORM public.admin_bootstrap_super_admin(v_admin_id);
    IF NOT EXISTS (
      SELECT 1 FROM public.admin_user_roles
      WHERE user_id = v_admin_id AND role_id = 'super_admin' AND mfa_enforced = false
    ) THEN
      RAISE EXCEPTION 'Bootstrapped super_admin missing expected mfa_enforced = false';
    END IF;
    v_existing_super := v_admin_id;
  ELSE
    IF EXISTS (
      SELECT 1 FROM public.admin_user_roles
      WHERE role_id = 'super_admin' AND mfa_enforced IS DISTINCT FROM false
    ) THEN
      RAISE EXCEPTION 'Existing super_admin role still has mfa_enforced <> false';
    END IF;
  END IF;

  -- S17: Instagram token RPC lifecycle
  INSERT INTO public.instagram_accounts (
    user_id, ig_user_id, ig_username, access_token, token_expires_at, is_active
  ) VALUES (
    v_creator_id, 'ig-' || v_run_id, 'ig_' || substr(v_run_id, 1, 10),
    'placeholder', now() + interval '1 day', true
  );

  PERFORM public.upsert_instagram_credentials(v_creator_id, 'phase01-secret-token', 7200);
  SELECT count(*) INTO v_cred_matches
  FROM public.get_instagram_credentials(v_creator_id) g
  WHERE to_jsonb(g)::text LIKE '%phase01-secret-token%';

  IF v_cred_matches <> 1 THEN
    RAISE EXCEPTION 'Expected upsert/get_instagram_credentials to return stored token, got count %', v_cred_matches;
  END IF;

  PERFORM public.delete_instagram_credentials(v_creator_id);
  SELECT count(*) INTO v_cred_matches
  FROM public.get_instagram_credentials(v_creator_id) g
  WHERE to_jsonb(g)::text LIKE '%phase01-secret-token%';

  IF v_cred_matches <> 0 THEN
    RAISE EXCEPTION 'Expected delete_instagram_credentials to revoke stored token, got count %', v_cred_matches;
  END IF;

  -- S17: health snapshot executes cleanly for active super_admin
  v_health := public.admin_get_health_snapshot(v_existing_super, '24h');
  IF v_health IS NULL THEN
    RAISE EXCEPTION 'admin_get_health_snapshot returned NULL';
  END IF;
END
$functional$;

-- 3. Cross-Tenant RPC Authorization Check (is_module_unlocked)
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p01.stranger_id'), true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.p01.stranger_id'),
  'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $rls_rpc$
DECLARE
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
BEGIN
  IF public.is_module_unlocked(v_workspace_id, 'bio') IS NOT FALSE THEN
    RAISE EXCEPTION 'Non-member must receive false from public.is_module_unlocked';
  END IF;
  IF public.is_module_unlocked(v_workspace_id, 'instagram') IS NOT FALSE THEN
    RAISE EXCEPTION 'Non-member must receive false for instagram module';
  END IF;
END
$rls_rpc$;

RESET ROLE;

ROLLBACK;
