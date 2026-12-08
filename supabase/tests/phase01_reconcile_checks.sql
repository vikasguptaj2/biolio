-- Phase 01 Database Reconciliation & Closure Security Verification Fixture
-- Safe transactional test: wraps all mutations in BEGIN ... ROLLBACK.
-- Run via local psql or Supabase SQL Editor after applying 20261203153000,
-- 20261204150000, and 20261204180000.

BEGIN;

-- 1. Schema, Seed, Index, Legacy Overload, Single-Admin & Pilot Checks
DO $checks$
DECLARE
  v_bad_count integer;
  v_proc_def text;
  v_is_secdef boolean;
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

  -- Task 03: single active administrator unique index & super_admin constraint
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'uidx_admin_user_roles_single_active'
  ) THEN
    RAISE EXCEPTION 'Missing partial unique index public.uidx_admin_user_roles_single_active';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.admin_user_roles'::regclass
      AND conname = 'admin_user_roles_single_super_admin_only'
  ) THEN
    RAISE EXCEPTION 'Missing single super_admin check constraint on public.admin_user_roles';
  END IF;

  -- S16 / Task 07: free retired, free_default aligned, paid IG/bundle plans off sale
  IF EXISTS (
    SELECT 1 FROM public.billing_plans WHERE id = 'free' AND is_active_for_sale IS DISTINCT FROM false
  ) THEN
    RAISE EXCEPTION 'billing_plans id=free must have is_active_for_sale = false';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.billing_plans
    WHERE module IN ('instagram_automation', 'bundle') AND is_active_for_sale IS DISTINCT FROM false
  ) THEN
    RAISE EXCEPTION 'Paused IG automation / bundle billing_plans must have is_active_for_sale = false';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.billing_plans
    WHERE id = 'free_default'
      AND name = 'Starter (Biolio Bio Free)'
      AND currency = 'INR'
      AND module = 'bio'
      AND is_active_for_sale = true
  ) THEN
    RAISE EXCEPTION 'billing_plans id=free_default not aligned to active Starter (Biolio Bio Free) in INR (module=bio)';
  END IF;

  IF to_regprocedure('public.apply_workspace_plan_entitlements(uuid,text,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy helper public.apply_workspace_plan_entitlements should be removed';
  END IF;

  -- S17 / Task 07: 6 baseline flags + feature.instagram_automation_enabled + reserved handles
  SELECT count(*) INTO v_bad_count
  FROM (VALUES
    ('killswitch.instagram_webhooks'),
    ('killswitch.automation_dispatch'),
    ('killswitch.public_bio_writes'),
    ('killswitch.coupon_redemptions'),
    ('feature.new_creator_onboarding'),
    ('feature.public_contact_inquiries'),
    ('feature.instagram_automation_enabled')
  ) AS req(k)
  WHERE NOT EXISTS (SELECT 1 FROM public.feature_flags ff WHERE ff.key = req.k);

  IF v_bad_count > 0 THEN
    RAISE EXCEPTION 'Missing % baseline feature_flags rows', v_bad_count;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.feature_flags
    WHERE key = 'feature.instagram_automation_enabled' AND is_enabled = false
  ) THEN
    RAISE EXCEPTION 'feature.instagram_automation_enabled must default to false during pilot';
  END IF;

  IF (SELECT count(*) FROM public.reserved_handles WHERE handle IN ('content', 'inquiries')) < 2 THEN
    RAISE EXCEPTION 'Missing reserved_handles entries for content and/or inquiries';
  END IF;

  -- S16: legacy duplicate RPC overloads removed (and canonical overloads uniquely present)
  IF to_regprocedure('public.reserve_coupon_for_checkout(text,text,uuid,uuid,text,text,integer,public.billing_interval,text,integer)') IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND (
           (p.proname = 'process_razorpay_payment' AND p.pronargs = 5) OR
           (p.proname = 'process_razorpay_refund' AND p.pronargs = 3)
         )
     ) THEN
    RAISE EXCEPTION 'Legacy billing/coupon RPC overload still exists in public schema';
  END IF;

  IF to_regprocedure('public.reserve_coupon_for_checkout(text,text,uuid,uuid,text,text,integer,public.billing_interval,integer,text)') IS NULL
     OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'process_razorpay_payment') <> 1
     OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'process_razorpay_refund') <> 1
     OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = 'reserve_coupon_for_checkout') <> 1 THEN
    RAISE EXCEPTION 'Ambiguous or missing canonical billing/coupon RPC overload in public schema';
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

  -- Task 02: is_module_unlocked must be SECURITY INVOKER (no SECURITY DEFINER owner bypass)
  SELECT prosecdef INTO v_is_secdef
  FROM pg_proc
  WHERE oid = to_regprocedure('public.is_module_unlocked(uuid,text)');

  IF v_is_secdef IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'public.is_module_unlocked must be SECURITY INVOKER (prosecdef=false)';
  END IF;

  -- Task 03: legacy private_integrations bootstrap helper must not be executable by API roles
  IF to_regprocedure('private_integrations.bootstrap_first_super_admin(uuid,text)') IS NOT NULL THEN
    IF has_function_privilege('anon', 'private_integrations.bootstrap_first_super_admin(uuid,text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'private_integrations.bootstrap_first_super_admin(uuid,text)', 'EXECUTE')
       OR has_function_privilege('service_role', 'private_integrations.bootstrap_first_super_admin(uuid,text)', 'EXECUTE') THEN
      RAISE EXCEPTION 'Legacy private_integrations.bootstrap_first_super_admin must not grant EXECUTE to API roles';
    END IF;
  END IF;

  -- S17: admin_get_health_snapshot includes dead_letter and paused
  v_proc_def := pg_get_functiondef(to_regprocedure('public.admin_get_health_snapshot(uuid,text)'));
  IF position('dead_letter' IN v_proc_def) = 0 OR position('paused' IN v_proc_def) = 0 THEN
    RAISE EXCEPTION 'admin_get_health_snapshot missing dead_letter or paused health telemetry states';
  END IF;

  -- S19: duplicate analytics index dropped & active Bio FK covering indexes present
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'idx_analytics_events_workspace_time'
  ) THEN
    RAISE EXCEPTION 'Duplicate index public.idx_analytics_events_workspace_time should be dropped';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'idx_fk_bio_links_profile_workspace'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'idx_fk_subscriptions_plan'
  ) THEN
    RAISE EXCEPTION 'Expected 20261204150000 active FK indexes are missing';
  END IF;

  -- S16 / S11: column defaults and bio_links_url_check parity
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'workspace_entitlements'
      AND column_name = 'ig_state' AND column_default LIKE '%locked%'
  ) THEN
    RAISE EXCEPTION 'workspace_entitlements.ig_state default must be locked';
  END IF;

  IF pg_get_constraintdef(
    (SELECT oid FROM pg_constraint WHERE conrelid = 'public.bio_links'::regclass AND conname = 'bio_links_url_check')
  ) NOT LIKE '%tel:%' THEN
    RAISE EXCEPTION 'bio_links_url_check must permit tel: links matching Bio Studio';
  END IF;

  -- S18: legacy v0 IG policies scoped TO authenticated + WITH CHECK on UPDATE
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('instagram_accounts', 'legacy_automation_rules_v0', 'dm_logs')
      AND (
        'public' = ANY (roles::text[])
        OR (cmd = 'UPDATE' AND with_check IS NULL)
      )
  ) THEN
    RAISE EXCEPTION 'Legacy IG RLS policy still permits public role or misses UPDATE WITH CHECK';
  END IF;

  -- S18: no unused anon column grants on bio_profiles / bio_blog_posts
  IF EXISTS (
    SELECT 1 FROM information_schema.role_column_grants
    WHERE table_schema = 'public' AND grantee = 'anon'
      AND table_name IN ('bio_profiles', 'bio_blog_posts')
  ) THEN
    RAISE EXCEPTION 'Unexpected anon column grants remain on bio_profiles or bio_blog_posts';
  END IF;

  -- S18: authenticated INSERT restricted away from privileged workflow columns
  IF EXISTS (
    SELECT 1 FROM information_schema.role_column_grants
    WHERE table_schema = 'public' AND grantee = 'authenticated' AND privilege_type = 'INSERT'
      AND (
        (table_name = 'data_requests' AND column_name IN ('status', 'approved_by', 'completed_at', 'completion_summary', 'legal_hold_reason')) OR
        (table_name = 'moderation_appeals' AND column_name IN ('status', 'resolved_by', 'resolved_at', 'resolution_notes')) OR
        (table_name = 'support_tickets' AND column_name IN ('status', 'assigned_admin_id', 'sla_due_at'))
      )
  ) THEN
    RAISE EXCEPTION 'authenticated role still has INSERT grant on privileged workflow columns';
  END IF;
END
$checks$;

-- 2. Functional Transactional Checks (Entitlements, Single Admin, IG Credentials, Health)
SELECT set_config('biolio.p01.run_id', replace(gen_random_uuid()::text, '-', ''), true);
SELECT set_config('biolio.p01.creator_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.admin_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.second_admin_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.stranger_id', gen_random_uuid()::text, true);
SELECT set_config('biolio.p01.workspace_id', gen_random_uuid()::text, true);

DO $functional$
DECLARE
  v_run_id text := current_setting('biolio.p01.run_id');
  v_creator_id uuid := current_setting('biolio.p01.creator_id')::uuid;
  v_admin_id uuid := current_setting('biolio.p01.admin_id')::uuid;
  v_second_admin_id uuid := current_setting('biolio.p01.second_admin_id')::uuid;
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
  v_ig_state text;
  v_ig_quota integer;
  v_rejected boolean;
  v_ig_connection_id uuid;
  v_cred_encoded text;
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
  ), (
    v_second_admin_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
    'phase01-admin2-' || v_run_id || '@biolio.invalid', 'unused', now(), now(), now()
  );

  INSERT INTO public.user_profiles (id, email, full_name)
  VALUES
    (v_creator_id, 'phase01-creator-' || v_run_id || '@biolio.invalid', 'Phase01 Creator'),
    (v_admin_id, 'phase01-admin-' || v_run_id || '@biolio.invalid', 'Phase01 Admin'),
    (v_second_admin_id, 'phase01-admin2-' || v_run_id || '@biolio.invalid', 'Phase01 Second Admin')
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.workspaces (id, name, owner_id, slug, status)
  VALUES (v_workspace_id, 'Phase01 Test Workspace', v_creator_id, 'phase01-' || substr(v_run_id, 1, 16), 'active');

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_workspace_id, v_creator_id, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  -- S16 / Task 07: project_workspace_entitlements locks IG module by default and even under active bundle subscription while paused
  PERFORM public.project_workspace_entitlements(v_workspace_id);
  SELECT ig_state, automation_monthly_action_quota
    INTO v_ig_state, v_ig_quota
    FROM public.workspace_entitlements
   WHERE workspace_id = v_workspace_id;

  IF v_ig_state IS DISTINCT FROM 'locked' OR v_ig_quota IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Expected default ig_state = locked & quota = 0, got % / %', v_ig_state, v_ig_quota;
  END IF;

  INSERT INTO public.subscriptions (
    workspace_id, plan_id, plan_version, module, billing_interval, currency,
    base_amount_minor, discount_amount_minor, final_amount_minor,
    status, provider, current_period_start, current_period_end
  ) VALUES (
    v_workspace_id, 'bundle_pro', 1, 'bundle', 'monthly', 'INR',
    119900, 0, 119900,
    'active', 'manual_grant', now() - interval '1 hour', now() + interval '1 day'
  );

  PERFORM public.project_workspace_entitlements(v_workspace_id);
  SELECT ig_state, automation_monthly_action_quota
    INTO v_ig_state, v_ig_quota
    FROM public.workspace_entitlements
   WHERE workspace_id = v_workspace_id;

  IF v_ig_state IS DISTINCT FROM 'locked' OR v_ig_quota IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Bundle subscription must NOT unlock IG while feature.instagram_automation_enabled=false (got % / %)', v_ig_state, v_ig_quota;
  END IF;

  -- S08 / Task 03: admin_bootstrap_super_admin rejects workspace members
  v_rejected := false;
  BEGIN
    PERFORM public.admin_bootstrap_super_admin(v_creator_id);
  EXCEPTION WHEN OTHERS THEN
    v_rejected := true;
  END;

  IF NOT v_rejected THEN
    RAISE EXCEPTION 'admin_bootstrap_super_admin must reject users with creator workspace membership';
  END IF;

  -- S08 / Task 03: single super_admin bootstrap, idempotency, and second-admin rejection
  SELECT user_id INTO v_existing_super
  FROM public.admin_user_roles
  WHERE role_id = 'super_admin' AND is_active = true AND revoked_at IS NULL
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

  -- Same admin re-bootstrap succeeds idempotently
  PERFORM public.admin_bootstrap_super_admin(v_existing_super);

  -- Second distinct user must be rejected by admin_bootstrap_super_admin
  v_rejected := false;
  BEGIN
    PERFORM public.admin_bootstrap_super_admin(v_second_admin_id);
  EXCEPTION WHEN OTHERS THEN
    v_rejected := true;
  END;

  IF NOT v_rejected THEN
    RAISE EXCEPTION 'admin_bootstrap_super_admin must reject a second active super_admin user';
  END IF;

  -- Direct table INSERT of a second active admin must fail unique index
  v_rejected := false;
  BEGIN
    INSERT INTO public.admin_user_roles (user_id, role_id, is_active, revoked_at, mfa_enforced)
    VALUES (v_second_admin_id, 'super_admin', true, NULL, false);
  EXCEPTION WHEN unique_violation THEN
    v_rejected := true;
  END;

  IF NOT v_rejected THEN
    RAISE EXCEPTION 'uidx_admin_user_roles_single_active must reject inserting a second active admin row';
  END IF;

  -- admin_manage_role('assign') must fail in single-admin mode
  v_rejected := false;
  BEGIN
    PERFORM public.admin_manage_role(
      v_existing_super, 'super_admin', v_second_admin_id, 'ops_admin', 'assign',
      'Testing single admin assign prohibition'
    );
  EXCEPTION WHEN OTHERS THEN
    v_rejected := true;
  END;

  IF NOT v_rejected THEN
    RAISE EXCEPTION 'admin_manage_role(assign) must reject assigning extra admins';
  END IF;

  -- S17 / Task 01: Instagram token RPC lifecycle against instagram_connections + revoked status check
  INSERT INTO public.instagram_connections (
    workspace_id, login_product, ig_user_id, ig_username, account_type, status
  ) VALUES (
    v_workspace_id, 'instagram_login', 'ig-' || v_run_id, 'ig_' || substr(v_run_id, 1, 10),
    'CREATOR', 'connected'
  ) RETURNING id INTO v_ig_connection_id;

  PERFORM public.upsert_instagram_credentials(v_ig_connection_id, 'phase01-secret-token', 7200);
  v_cred_encoded := public.get_instagram_credentials(v_ig_connection_id);
  IF v_cred_encoded IS DISTINCT FROM encode('phase01-secret-token'::bytea, 'base64') THEN
    RAISE EXCEPTION 'Expected upsert/get_instagram_credentials to return base64 stored token, got %', v_cred_encoded;
  END IF;

  PERFORM public.delete_instagram_credentials(v_ig_connection_id);
  v_cred_encoded := public.get_instagram_credentials(v_ig_connection_id);
  IF v_cred_encoded IS NOT NULL THEN
    RAISE EXCEPTION 'Expected delete_instagram_credentials to revoke stored token, got %', v_cred_encoded;
  END IF;

  UPDATE public.instagram_connections
     SET status = 'revoked',
         webhook_subscribed = false,
         is_paused = true,
         ig_username = 'deleted'
   WHERE id = v_ig_connection_id;

  -- S17: health snapshot executes cleanly for active super_admin role
  v_health := public.admin_get_health_snapshot(v_existing_super, 'super_admin');
  IF v_health IS NULL THEN
    RAISE EXCEPTION 'admin_get_health_snapshot returned NULL';
  END IF;

  -- Admin permissions: active super_admin must hold all console & RPC permissions
  PERFORM 1
    FROM (
      VALUES
        ('admin.dashboard.read'),
        ('workspaces.read'),
        ('workspaces.suspend'),
        ('users.read'),
        ('users.suspend'),
        ('users.reactivate'),
        ('bio.moderate'),
        ('flags.manage'),
        ('settings.manage'),
        ('system.health.read'),
        ('queues.read'),
        ('webhooks.read'),
        ('audit.read'),
        ('billing.read'),
        ('billing.refund'),
        ('promotions.manage'),
        ('admin_team.manage')
    ) AS req(perm_id)
   WHERE NOT EXISTS (
     SELECT 1
       FROM public.admin_role_permissions arp
      WHERE arp.role_id = 'super_admin'
        AND arp.permission_id = req.perm_id
   );
  IF FOUND THEN
    RAISE EXCEPTION 'super_admin role is missing one or more required Admin Console permissions';
  END IF;
END
$functional$;

-- 3. Task 02 Full Caller-Matrix Verification for is_module_unlocked(uuid, text)

-- 3a. anon must NOT have execute privilege on is_module_unlocked
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'anon', true);
SELECT set_config('request.jwt.claims', '{"role":"anon"}'::text, true);
SET LOCAL ROLE anon;

DO $anon_check$
DECLARE
  v_denied boolean := false;
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
BEGIN
  BEGIN
    PERFORM public.is_module_unlocked(v_workspace_id, 'bio');
  EXCEPTION WHEN insufficient_privilege THEN
    v_denied := true;
  END;
  IF NOT v_denied THEN
    RAISE EXCEPTION 'anon must not be permitted to execute public.is_module_unlocked';
  END IF;
END
$anon_check$;

RESET ROLE;

-- 3b. authenticated non-member (even with spoofed user_metadata role) must get FALSE
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p01.stranger_id'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.p01.stranger_id'),
  'role', 'authenticated',
  'user_metadata', jsonb_build_object('role', 'service_role')
)::text, true);
SET LOCAL ROLE authenticated;

DO $non_member_check$
DECLARE
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
BEGIN
  IF public.is_module_unlocked(v_workspace_id, 'bio') IS NOT FALSE THEN
    RAISE EXCEPTION 'Non-member (incl. spoofed user_metadata) must receive false from public.is_module_unlocked';
  END IF;
  IF public.is_module_unlocked(v_workspace_id, 'instagram_automation') IS NOT FALSE THEN
    RAISE EXCEPTION 'Non-member must receive false for instagram_automation module';
  END IF;
END
$non_member_check$;

RESET ROLE;

-- 3c. authenticated active workspace member gets TRUE for bio and FALSE for locked instagram_automation
SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p01.creator_id'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.p01.creator_id'),
  'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $member_check$
DECLARE
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
BEGIN
  IF public.is_module_unlocked(v_workspace_id, 'bio') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active workspace member must receive true from public.is_module_unlocked(bio)';
  END IF;
  IF public.is_module_unlocked(v_workspace_id, 'instagram_automation') IS NOT FALSE THEN
    RAISE EXCEPTION 'Paused instagram_automation module must return false for workspace member';
  END IF;
END
$member_check$;

RESET ROLE;

-- 3d. authenticated suspended user must get FALSE even if workspace membership row exists
UPDATE public.user_profiles
   SET account_status = 'suspended'
 WHERE id = current_setting('biolio.p01.creator_id')::uuid;

SELECT set_config('request.jwt.claim.sub', current_setting('biolio.p01.creator_id'), true);
SELECT set_config('request.jwt.claim.role', 'authenticated', true);
SELECT set_config('request.jwt.claims', jsonb_build_object(
  'sub', current_setting('biolio.p01.creator_id'),
  'role', 'authenticated'
)::text, true);
SET LOCAL ROLE authenticated;

DO $suspended_user_check$
DECLARE
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
BEGIN
  IF public.is_module_unlocked(v_workspace_id, 'bio') IS NOT FALSE THEN
    RAISE EXCEPTION 'Suspended user must receive false from public.is_module_unlocked';
  END IF;
END
$suspended_user_check$;

RESET ROLE;

UPDATE public.user_profiles
   SET account_status = 'active'
 WHERE id = current_setting('biolio.p01.creator_id')::uuid;

-- 3e. service_role preserves server access to module state without user auth.uid()
SELECT set_config('request.jwt.claim.sub', '', true);
SELECT set_config('request.jwt.claim.role', 'service_role', true);
SELECT set_config('request.jwt.claims', '{"role":"service_role"}'::text, true);
SET LOCAL ROLE service_role;

DO $service_role_check$
DECLARE
  v_workspace_id uuid := current_setting('biolio.p01.workspace_id')::uuid;
BEGIN
  IF public.is_module_unlocked(v_workspace_id, 'bio') IS NOT TRUE THEN
    RAISE EXCEPTION 'service_role must observe true for unlocked bio module';
  END IF;
  IF public.is_module_unlocked(v_workspace_id, 'instagram_automation') IS NOT FALSE THEN
    RAISE EXCEPTION 'service_role must observe false for paused instagram_automation module';
  END IF;
END
$service_role_check$;

RESET ROLE;

SELECT 'phase01_reconcile_checks_passed' AS result;

ROLLBACK;
