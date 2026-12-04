-- =============================================================================
-- BIOLIO PHASE 01 CLOSURE — MODULE ACCESS, SINGLE-ADMIN & PILOT HARDENING
-- File: supabase/migrations/20261204180000_phase01_closure_hardening.sql
--
-- Purpose & Scope:
--   Resolves remaining security and invariant gaps identified during Phase 01
--   closure audit without destructive data loss:
--   - Task 02: Fixes public.is_module_unlocked(uuid, text) where SECURITY DEFINER
--              evaluated current_user = 'postgres' and bypassed workspace
--              membership checks for authenticated callers. Switches function to
--              SECURITY INVOKER with caller-role / JWT top-level role verification.
--   - Task 03: Enforces the Single Super Admin invariant structurally in Postgres
--              via partial unique index uidx_admin_user_roles_single_active and
--              CHECK constraint admin_user_roles_single_super_admin_only, serializes
--              admin_bootstrap_super_admin(uuid) with pg_advisory_xact_lock, blocks
--              second-admin bootstrapping, disables multi-admin assignment in
--              admin_manage_role, and revokes service_role access on legacy
--              private_integrations.bootstrap_first_super_admin(uuid, text).
--   - Task 07: Enforces paused Instagram Auto DM pilot lock across projection and
--              reconciliation (feature.instagram_automation_enabled flag, clamped
--              project_workspace_entitlements, drops unrevoked legacy 008 helper
--              apply_workspace_plan_entitlements, marks IG/bundle catalog rows
--              not active for sale while preserving billing history, and expires
--              all overdue subscriptions cleanly in expire_due_bio_subscriptions).
--
-- Expected Previous State:
--   20261203153000_phase01_reconcile_and_hardening.sql and
--   20261204150000_phase01_final_hardening.sql already applied (or repaired in
--   remote schema_migrations).
--
-- Dependencies:
--   public.workspaces, public.workspace_entitlements, public.is_active_workspace_member,
--   public.admin_user_roles, public.admin_audit_logs, public.billing_plans,
--   public.subscriptions, public.feature_flags.
--
-- Data Preservation & Transaction Behavior:
--   Non-destructive forward-only migration wrapped in BEGIN ... COMMIT. Preserves
--   all historical billing_plans, subscriptions, payments, admin_mfa_factors, and
--   admin_audit_logs rows. Fails closed if >1 active admin row already exists.
--
-- Locking / Downtime Impact:
--   Metadata locks only on touched functions and small config tables (<1s on pilot).
--
-- Post-Migration Verification SQL:
--   1. SELECT prosecdef FROM pg_proc
--      WHERE oid = to_regprocedure('public.is_module_unlocked(uuid,text)'); -- expect false
--   2. SELECT indexname FROM pg_indexes
--      WHERE schemaname = 'public' AND indexname = 'uidx_admin_user_roles_single_active';
--   3. SELECT key, is_enabled FROM public.feature_flags
--      WHERE key = 'feature.instagram_automation_enabled'; -- expect false
--   4. SELECT workspace_id, bio_state, ig_state, automation_monthly_action_quota
--      FROM public.workspace_entitlements; -- expect ig_state = 'locked', quota = 0
--
-- Recovery / Compensating Strategy:
--   Rollback on pre-commit failure is automatic. Post-commit reversal: drop
--   uidx_admin_user_roles_single_active & admin_user_roles_single_super_admin_only,
--   toggle feature.instagram_automation_enabled via admin_set_feature_flag, and
--   restore prior function bodies from pre-cutover pg_dump.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. TASK 02 — FIX public.is_module_unlocked(uuid, text) BYPASS VULNERABILITY
-- =============================================================================
-- Converting to SECURITY INVOKER ensures current_user reflects the true caller
-- ('authenticated', 'anon', 'service_role', or 'postgres') instead of function owner
-- 'postgres', and leverages existing SELECT RLS on workspaces/workspace_entitlements.
CREATE OR REPLACE FUNCTION public.is_module_unlocked(
  p_workspace_id uuid,
  p_module text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT (
    current_user = 'service_role'
    OR (
      current_user NOT IN ('anon', 'authenticated')
      AND COALESCE(
        NULLIF(current_setting('request.jwt.claim.role', true), ''),
        (SELECT auth.jwt() ->> 'role'),
        ''
      ) NOT IN ('anon', 'authenticated')
    )
    OR public.is_active_workspace_member(p_workspace_id)
  )
  AND p_module IN ('bio', 'instagram_automation')
  AND EXISTS (
    SELECT 1
      FROM public.workspaces w
      JOIN public.workspace_entitlements we ON we.workspace_id = w.id
     WHERE w.id = p_workspace_id
       AND w.status IN ('active', 'past_due')
       AND (
         (p_module = 'bio' AND we.bio_state <> 'locked')
         OR
         (p_module = 'instagram_automation' AND we.ig_state <> 'locked')
       )
  );
$$;

REVOKE ALL ON FUNCTION public.is_module_unlocked(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_module_unlocked(uuid, text) TO authenticated, service_role;

-- =============================================================================
-- 2. TASK 03 — ENFORCE SINGLE SUPER ADMIN DATABASE INVARIANT
-- =============================================================================
-- Enforce at most ONE active non-revoked row in admin_user_roles and require it
-- to hold role_id = 'super_admin' while preserving all historical/revoked audit rows.
CREATE UNIQUE INDEX IF NOT EXISTS uidx_admin_user_roles_single_active
  ON public.admin_user_roles ((1))
  WHERE is_active = true AND revoked_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'public.admin_user_roles'::regclass
       AND conname = 'admin_user_roles_single_super_admin_only'
  ) THEN
    ALTER TABLE public.admin_user_roles
      ADD CONSTRAINT admin_user_roles_single_super_admin_only
      CHECK (NOT (is_active = true AND revoked_at IS NULL) OR role_id = 'super_admin');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_bootstrap_super_admin(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email text;
  v_existing_admin_id uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Admin identity is required.' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent bootstrap attempts across workers.
  PERFORM pg_advisory_xact_lock(hashtextextended('biolio_single_super_admin', 0));

  SELECT email::text INTO v_email
    FROM public.user_profiles
   WHERE id = p_user_id
     AND account_status = 'active'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active root admin identity was not found.' USING ERRCODE = 'P0002';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.workspaces WHERE owner_id = p_user_id
    UNION ALL
    SELECT 1 FROM public.workspace_members WHERE user_id = p_user_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'The root administrator must use a dedicated admin-only account.' USING ERRCODE = '23514';
  END IF;

  SELECT user_id INTO v_existing_admin_id
    FROM public.admin_user_roles
   WHERE is_active = true
     AND revoked_at IS NULL
   FOR UPDATE
   LIMIT 1;

  IF v_existing_admin_id IS NOT NULL AND v_existing_admin_id <> p_user_id THEN
    RAISE EXCEPTION 'Single super administrator mode: another active administrator is already provisioned.' USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id = p_user_id
       AND role_id = 'super_admin'
       AND is_active = true
       AND revoked_at IS NULL
  ) THEN
    UPDATE public.admin_user_roles
       SET mfa_enforced = false,
           updated_at = now()
     WHERE user_id = p_user_id
       AND role_id = 'super_admin'
       AND mfa_enforced = true;
    RETURN jsonb_build_object('ok', true, 'already_bootstrapped', true, 'user_id', p_user_id);
  END IF;

  INSERT INTO public.admin_user_roles (
    user_id, role_id, assigned_by, mfa_enforced, is_active, revoked_at, updated_at
  ) VALUES (
    p_user_id, 'super_admin', NULL, false, true, NULL, now()
  )
  ON CONFLICT (user_id, role_id) DO UPDATE
    SET is_active = true,
        revoked_at = NULL,
        mfa_enforced = false,
        updated_at = now();

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, after_summary, result_status
  ) VALUES (
    p_user_id, 'super_admin', 'admin_team.manage', 'ADMIN_ROOT_BOOTSTRAPPED',
    'admin_identity', p_user_id::text,
    'Root access established by the configured single-admin bootstrap credential.',
    jsonb_build_object('email', v_email, 'role_id', 'super_admin', 'single_admin_mode', true),
    'success'
  );

  RETURN jsonb_build_object('ok', true, 'already_bootstrapped', false, 'user_id', p_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bootstrap_super_admin(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bootstrap_super_admin(uuid) TO service_role;

DO $$
BEGIN
  IF to_regprocedure('public.admin_manage_role(uuid,text,uuid,text,text,text)') IS NOT NULL THEN
    CREATE OR REPLACE FUNCTION public.admin_manage_role(
      p_actor_user_id uuid,
      p_actor_role_id text,
      p_target_user_id uuid,
      p_target_role_id text,
      p_action text,
      p_reason text
    )
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = public, private_integrations, pg_temp
    AS $fn$
    DECLARE
      v_target_email text;
      v_before jsonb;
    BEGIN
      IF p_action NOT IN ('assign', 'revoke')
         OR p_actor_user_id IS NULL OR p_actor_role_id IS NULL
         OR p_target_user_id IS NULL OR p_target_role_id IS NULL
         OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
        RAISE EXCEPTION 'Invalid administrator role change.' USING ERRCODE = '22023';
      END IF;
      IF NOT private_integrations.admin_actor_has_permission(
        p_actor_user_id, p_actor_role_id, 'admin_team.manage'
      ) THEN
        RAISE EXCEPTION 'Administrator role management is not permitted.' USING ERRCODE = '42501';
      END IF;

      -- Single-admin policy prohibits assigning additional administrator roles.
      IF p_action = 'assign' THEN
        RAISE EXCEPTION 'Single administrator mode disables assigning additional administrator roles.' USING ERRCODE = '0A000';
      END IF;

      IF p_actor_user_id = p_target_user_id THEN
        RAISE EXCEPTION 'Administrators cannot change their own role.' USING ERRCODE = '42501';
      END IF;

      SELECT email::text INTO v_target_email
        FROM public.user_profiles
       WHERE id = p_target_user_id AND account_status = 'active'
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Active target user was not found.' USING ERRCODE = 'P0002';
      END IF;

      SELECT jsonb_build_object('role_id', role_id, 'is_active', is_active, 'revoked_at', revoked_at)
        INTO v_before
        FROM public.admin_user_roles
       WHERE user_id = p_target_user_id AND role_id = p_target_role_id
       FOR UPDATE;

      IF v_before IS NULL OR (v_before->>'is_active')::boolean IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Active administrator role assignment was not found.' USING ERRCODE = 'P0002';
      END IF;

      IF p_target_role_id = 'super_admin'
         AND (SELECT count(*) FROM public.admin_user_roles
               WHERE role_id = 'super_admin' AND is_active = true AND revoked_at IS NULL) <= 1 THEN
        RAISE EXCEPTION 'The final active Super Admin cannot be removed.' USING ERRCODE = '23514';
      END IF;

      UPDATE public.admin_user_roles
         SET is_active = false, revoked_at = now(), updated_at = now()
       WHERE user_id = p_target_user_id AND role_id = p_target_role_id;

      INSERT INTO public.admin_audit_logs (
        actor_user_id, actor_role, permission_used, action, target_type, target_id,
        reason, before_summary, after_summary, result_status
      ) VALUES (
        p_actor_user_id, p_actor_role_id, 'admin_team.manage',
        'ADMIN_ROLE_REVOKED',
        'admin_identity', p_target_user_id::text, trim(p_reason), v_before,
        jsonb_build_object('role_id', p_target_role_id, 'email', v_target_email, 'is_active', false),
        'success'
      );

      RETURN jsonb_build_object('ok', true, 'action', p_action, 'user_id', p_target_user_id, 'role_id', p_target_role_id);
    END;
    $fn$;

    REVOKE ALL ON FUNCTION public.admin_manage_role(uuid,text,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.admin_manage_role(uuid,text,uuid,text,text,text) TO service_role;
  END IF;

  IF to_regprocedure('private_integrations.bootstrap_first_super_admin(uuid,text)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION private_integrations.bootstrap_first_super_admin(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
  END IF;
END;
$$;

-- =============================================================================
-- 3. TASK 07 — PILOT ENTITLEMENT ENFORCEMENT & LEGACY UNLOCK REMOVAL
-- =============================================================================
-- Remove unsafe legacy 008 helper if present on fresh/local schema resets.
DROP FUNCTION IF EXISTS public.apply_workspace_plan_entitlements(uuid, text, text, text);

-- Canonical global gate keeping Instagram Automation strictly locked during pilot.
INSERT INTO public.feature_flags (key, is_enabled, description)
VALUES (
  'feature.instagram_automation_enabled',
  false,
  'Global pilot gate: when FALSE, Instagram Automation remains locked (ig_state = ''locked'', quota = 0) across entitlement projections.'
)
ON CONFLICT (key) DO NOTHING;

-- Keep canonical free_default Starter plan aligned to Bio Free (never swept into paused bundle SKUs),
-- and do not advertise paused IG automation / bundle SKUs as actively on sale while paused.
UPDATE public.billing_plans
   SET module = 'bio',
       is_active_for_sale = true
 WHERE id = 'free_default'
   AND version = 1
   AND (module IS DISTINCT FROM 'bio' OR is_active_for_sale IS DISTINCT FROM true);

UPDATE public.billing_plans
   SET is_active_for_sale = false
 WHERE module IN ('instagram_automation', 'bundle')
   AND id <> 'free_default'
   AND is_active_for_sale = true;

CREATE OR REPLACE FUNCTION public.project_workspace_entitlements(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub record;
  v_plan record;
  v_ig_enabled boolean := false;
  v_bio_state text := 'starter';
  v_ig_state text := 'locked';
  v_bio_tier public.plan_tier := 'free';
  v_ig_tier public.plan_tier := 'free';
  v_ent jsonb := '{}'::jsonb;
BEGIN
  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'Workspace is required.' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(bool_or(is_enabled), false)
    INTO v_ig_enabled
    FROM public.feature_flags
   WHERE key = 'feature.instagram_automation_enabled';

  SELECT * INTO v_sub
    FROM public.subscriptions
   WHERE workspace_id = p_workspace_id
     AND status IN ('active', 'trialing')
     AND current_period_start <= now()
     AND current_period_end > now()
   ORDER BY current_period_start DESC, created_at DESC
   LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_plan
      FROM public.billing_plans
     WHERE id = v_sub.plan_id AND version = v_sub.plan_version
     LIMIT 1;

    IF FOUND THEN
      v_ent := COALESCE(v_plan.entitlements, '{}'::jsonb);
      IF v_plan.module = 'bio' THEN
        v_bio_state := 'active';
        v_bio_tier := v_plan.tier;
        v_ig_state := 'locked';
        v_ig_tier := 'free';
      ELSIF v_plan.module = 'instagram_automation' THEN
        IF v_ig_enabled THEN
          v_ig_state := 'active';
          v_ig_tier := v_plan.tier;
          v_bio_state := 'locked';
          v_bio_tier := 'free';
        ELSE
          SELECT * INTO v_plan
            FROM public.billing_plans
           WHERE id = 'free_default'
           ORDER BY version DESC
           LIMIT 1;
          v_ent := COALESCE(v_plan.entitlements, '{}'::jsonb);
          v_bio_state := 'starter';
          v_bio_tier := 'free';
          v_ig_state := 'locked';
          v_ig_tier := 'free';
        END IF;
      ELSIF v_plan.module = 'bundle' THEN
        v_bio_state := 'active';
        v_bio_tier := v_plan.tier;
        IF v_ig_enabled THEN
          v_ig_state := 'active';
          v_ig_tier := v_plan.tier;
        ELSE
          v_ig_state := 'locked';
          v_ig_tier := 'free';
        END IF;
      END IF;
    END IF;
  ELSE
    SELECT * INTO v_plan
      FROM public.billing_plans
     WHERE id = 'free_default'
     ORDER BY version DESC
     LIMIT 1;
    v_ent := COALESCE(v_plan.entitlements, '{}'::jsonb);
    v_bio_state := 'starter';
    v_ig_state := 'locked';
    v_bio_tier := 'free';
    v_ig_tier := 'free';
  END IF;

  INSERT INTO public.workspace_entitlements (
    workspace_id, bio_tier, ig_tier,
    bio_max_links, bio_max_gallery_items, bio_max_blog_posts,
    bio_custom_themes, bio_remove_branding, bio_export_analytics,
    bio_analytics_retention_days, automation_max_active_rules,
    automation_monthly_action_quota, automation_public_replies_enabled,
    automation_attribution_enabled, automation_log_retention_days,
    bio_state, ig_state, projection_version, updated_at
  ) VALUES (
    p_workspace_id,
    v_bio_tier,
    CASE WHEN v_ig_enabled THEN v_ig_tier ELSE 'free'::public.plan_tier END,
    COALESCE((v_ent->>'bio.max_links')::integer, (v_ent->>'bio_max_links')::integer),
    COALESCE((v_ent->>'bio.max_gallery_items')::integer, (v_ent->>'bio_max_gallery_items')::integer),
    COALESCE((v_ent->>'bio.max_blog_posts')::integer, (v_ent->>'bio_max_blog_posts')::integer),
    COALESCE((v_ent->>'bio.custom_themes')::boolean, (v_ent->>'bio_custom_themes')::boolean, false),
    COALESCE((v_ent->>'bio.remove_branding')::boolean, (v_ent->>'bio_remove_branding')::boolean, false),
    COALESCE((v_ent->>'bio.export_analytics')::boolean, (v_ent->>'bio_export_analytics')::boolean, false),
    COALESCE((v_ent->>'bio.analytics_retention_days')::integer, (v_ent->>'bio_analytics_retention_days')::integer, 7),
    CASE WHEN v_ig_enabled THEN COALESCE((v_ent->>'ig.max_active_rules')::integer, (v_ent->>'automation_max_active_rules')::integer, 0) ELSE 0 END,
    CASE WHEN v_ig_enabled THEN COALESCE((v_ent->>'ig.monthly_action_quota')::integer, (v_ent->>'automation_monthly_action_quota')::integer, 0) ELSE 0 END,
    CASE WHEN v_ig_enabled THEN COALESCE((v_ent->>'ig.public_replies')::boolean, (v_ent->>'automation_public_replies_enabled')::boolean, false) ELSE false END,
    CASE WHEN v_ig_enabled THEN COALESCE((v_ent->>'ig.attribution')::boolean, (v_ent->>'automation_attribution_enabled')::boolean, false) ELSE false END,
    COALESCE((v_ent->>'ig.log_retention_days')::integer, (v_ent->>'automation_log_retention_days')::integer, 7),
    v_bio_state,
    CASE WHEN v_ig_enabled THEN v_ig_state ELSE 'locked' END,
    1,
    now()
  )
  ON CONFLICT (workspace_id) DO UPDATE SET
    bio_tier = EXCLUDED.bio_tier,
    ig_tier = EXCLUDED.ig_tier,
    bio_max_links = EXCLUDED.bio_max_links,
    bio_max_gallery_items = EXCLUDED.bio_max_gallery_items,
    bio_max_blog_posts = EXCLUDED.bio_max_blog_posts,
    bio_custom_themes = EXCLUDED.bio_custom_themes,
    bio_remove_branding = EXCLUDED.bio_remove_branding,
    bio_export_analytics = EXCLUDED.bio_export_analytics,
    bio_analytics_retention_days = EXCLUDED.bio_analytics_retention_days,
    automation_max_active_rules = EXCLUDED.automation_max_active_rules,
    automation_monthly_action_quota = EXCLUDED.automation_monthly_action_quota,
    automation_public_replies_enabled = EXCLUDED.automation_public_replies_enabled,
    automation_attribution_enabled = EXCLUDED.automation_attribution_enabled,
    automation_log_retention_days = EXCLUDED.automation_log_retention_days,
    bio_state = EXCLUDED.bio_state,
    ig_state = EXCLUDED.ig_state,
    projection_version = public.workspace_entitlements.projection_version + 1,
    updated_at = now();

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'bio_state', v_bio_state,
    'ig_state', CASE WHEN v_ig_enabled THEN v_ig_state ELSE 'locked' END,
    'bio_tier', v_bio_tier,
    'ig_tier', CASE WHEN v_ig_enabled THEN v_ig_tier ELSE 'free'::public.plan_tier END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.project_workspace_entitlements(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.project_workspace_entitlements(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.expire_due_bio_subscriptions()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_workspace_id uuid;
  v_subscriptions_expired integer := 0;
  v_workspaces uuid[] := ARRAY[]::uuid[];
BEGIN
  WITH expired AS (
    UPDATE public.subscriptions
       SET status = 'expired', updated_at = now()
     WHERE module IN ('bio', 'instagram_automation', 'bundle')
       AND status IN ('active', 'trialing', 'past_due')
       AND current_period_end <= now()
     RETURNING workspace_id
  )
  SELECT count(*)::integer, COALESCE(array_agg(DISTINCT workspace_id) FILTER (WHERE workspace_id IS NOT NULL), ARRAY[]::uuid[])
    INTO v_subscriptions_expired, v_workspaces FROM expired;

  FOREACH v_workspace_id IN ARRAY v_workspaces LOOP
    PERFORM public.project_workspace_entitlements(v_workspace_id);
  END LOOP;
  RETURN jsonb_build_object('expired_subscriptions', v_subscriptions_expired, 'workspaces_reprojected', cardinality(v_workspaces));
END;
$$;

REVOKE ALL ON FUNCTION public.expire_due_bio_subscriptions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_due_bio_subscriptions() TO service_role;

-- Re-project all existing workspaces so every row respects the paused pilot gate.
DO $$
DECLARE
  v_ws record;
BEGIN
  FOR v_ws IN SELECT id FROM public.workspaces LOOP
    PERFORM public.project_workspace_entitlements(v_ws.id);
  END LOOP;
END;
$$;

COMMIT;
