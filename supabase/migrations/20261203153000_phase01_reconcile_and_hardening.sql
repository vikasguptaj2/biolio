-- =============================================================================
-- BIOLIO PHASE 01 — PRODUCTION DATABASE RECONCILIATION & HARDENING
-- File: supabase/migrations/20261203153000_phase01_reconcile_and_hardening.sql
--
-- Covered Stages:
--   - S08: Single-Admin policy alignment (no mandatory MFA; preserve audit & RBAC tables)
--   - S16: Canonical free plan alignment, ig_state = 'locked' fallback, duplicate RPC drop
--   - S17: is_module_unlocked membership guard, health queue 'dead_letter' fix,
--          remove creator actions from admin_audit_logs, private_integrations RPCs,
--          canonical feature_flags & reserved_handles seeds
--   - S18/S19: RLS initplan caching, remove duplicate permissive policies, explicit deny
--              policies on internal service-role tables, drop duplicate analytics index,
--              add targeted FK covering indexes
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. STAGE S08 — SINGLE-ADMIN ALIGNMENT (NO MANDATORY MFA, NON-DESTRUCTIVE)
-- Keep admin_role_definitions, admin_role_permissions, admin_user_roles,
-- admin_mfa_factors, admin_sessions, and admin_audit_logs intact.
-- Reconcile admin_sessions.last_seen_at expected by lib/admin-auth.ts.
-- =============================================================================
ALTER TABLE public.admin_sessions
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz NOT NULL DEFAULT now();

UPDATE public.admin_role_definitions
   SET requires_mfa = false
 WHERE requires_mfa = true;

ALTER TABLE public.admin_role_definitions
  ALTER COLUMN requires_mfa SET DEFAULT false;

UPDATE public.admin_user_roles
   SET mfa_enforced = false,
       updated_at = now()
 WHERE mfa_enforced = true;

ALTER TABLE public.admin_user_roles
  ALTER COLUMN mfa_enforced SET DEFAULT false;

CREATE OR REPLACE FUNCTION public.admin_bootstrap_super_admin(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_email text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Admin identity is required.' USING ERRCODE = '22023';
  END IF;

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

  UPDATE public.admin_user_roles
     SET is_active = false,
         revoked_at = COALESCE(revoked_at, now()),
         updated_at = now()
   WHERE user_id = p_user_id
     AND is_active = true
     AND revoked_at IS NULL;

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

-- =============================================================================
-- 2. STAGE S16 — FREE PLAN ALIGNMENT, IG LOCKED FALLBACK & DUPLICATE RPC CLEANUP
-- =============================================================================
UPDATE public.billing_plans
   SET is_active_for_sale = false,
       currency = 'INR',
       entitlements = jsonb_build_object(
         'bio.max_links', 5,
         'bio.max_gallery_items', 6,
         'bio.max_blog_posts', 1,
         'bio.custom_themes', false,
         'bio.remove_branding', false,
         'bio.export_analytics', false,
         'bio.analytics_retention_days', 7,
         'ig.max_active_rules', 0,
         'ig.monthly_action_quota', 0,
         'ig.public_replies', false,
         'ig.attribution', false,
         'ig.log_retention_days', 7
       )
 WHERE id = 'free' AND version = 1;

UPDATE public.billing_plans
   SET name = 'Starter (Biolio Bio Free)',
       currency = 'INR',
       price_monthly_minor = 0,
       price_annual_minor = 0,
       is_active_for_sale = true,
       entitlements = jsonb_build_object(
         'bio.max_links', 5,
         'bio.max_gallery_items', 6,
         'bio.max_blog_posts', 1,
         'bio.custom_themes', false,
         'bio.remove_branding', false,
         'bio.export_analytics', false,
         'bio.analytics_retention_days', 7,
         'ig.max_active_rules', 0,
         'ig.monthly_action_quota', 0,
         'ig.public_replies', false,
         'ig.attribution', false,
         'ig.log_retention_days', 7
       )
 WHERE id = 'free_default' AND version = 1;

CREATE OR REPLACE FUNCTION public.project_workspace_entitlements(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub record;
  v_plan record;
  v_bio_state text := 'starter';
  v_ig_state text := 'locked';
  v_bio_tier public.plan_tier := 'free';
  v_ig_tier public.plan_tier := 'free';
  v_ent jsonb := '{}'::jsonb;
BEGIN
  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'Workspace is required.' USING ERRCODE = '22023';
  END IF;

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
        v_ig_state := 'active';
        v_ig_tier := v_plan.tier;
        v_bio_state := 'locked';
        v_bio_tier := 'free';
      ELSIF v_plan.module = 'bundle' THEN
        v_bio_state := 'active';
        v_ig_state := 'active';
        v_bio_tier := v_plan.tier;
        v_ig_tier := v_plan.tier;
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
    p_workspace_id, v_bio_tier, v_ig_tier,
    COALESCE((v_ent->>'bio.max_links')::integer, (v_ent->>'bio_max_links')::integer),
    COALESCE((v_ent->>'bio.max_gallery_items')::integer, (v_ent->>'bio_max_gallery_items')::integer),
    COALESCE((v_ent->>'bio.max_blog_posts')::integer, (v_ent->>'bio_max_blog_posts')::integer),
    COALESCE((v_ent->>'bio.custom_themes')::boolean, (v_ent->>'bio_custom_themes')::boolean, false),
    COALESCE((v_ent->>'bio.remove_branding')::boolean, (v_ent->>'bio_remove_branding')::boolean, false),
    COALESCE((v_ent->>'bio.export_analytics')::boolean, (v_ent->>'bio_export_analytics')::boolean, false),
    COALESCE((v_ent->>'bio.analytics_retention_days')::integer, (v_ent->>'bio_analytics_retention_days')::integer, 7),
    COALESCE((v_ent->>'ig.max_active_rules')::integer, (v_ent->>'automation_max_active_rules')::integer, 0),
    COALESCE((v_ent->>'ig.monthly_action_quota')::integer, (v_ent->>'automation_monthly_action_quota')::integer, 0),
    COALESCE((v_ent->>'ig.public_replies')::boolean, (v_ent->>'automation_public_replies_enabled')::boolean, false),
    COALESCE((v_ent->>'ig.attribution')::boolean, (v_ent->>'automation_attribution_enabled')::boolean, false),
    COALESCE((v_ent->>'ig.log_retention_days')::integer, (v_ent->>'automation_log_retention_days')::integer, 7),
    v_bio_state, v_ig_state, 1, now()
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
    'bio_state', v_bio_state, 'ig_state', v_ig_state,
    'bio_tier', v_bio_tier, 'ig_tier', v_ig_tier
  );
END;
$$;

REVOKE ALL ON FUNCTION public.project_workspace_entitlements(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.project_workspace_entitlements(uuid) TO service_role;

-- Re-project all existing workspaces cleanly so stale ig_state='starter' rows become 'locked'
DO $$
DECLARE
  v_ws record;
BEGIN
  FOR v_ws IN SELECT id FROM public.workspaces LOOP
    PERFORM public.project_workspace_entitlements(v_ws.id);
  END LOOP;
END;
$$;

-- Drop redundant legacy RPC overloads so PostgREST & typegen resolve unambiguously
DROP FUNCTION IF EXISTS public.reserve_coupon_for_checkout(
  text, text, uuid, uuid, text, text, integer, public.billing_interval, text, integer
);
DROP FUNCTION IF EXISTS public.process_razorpay_payment(uuid, text, integer, text, uuid);
DROP FUNCTION IF EXISTS public.process_razorpay_refund(uuid, text, integer);

REVOKE ALL ON FUNCTION public.reserve_coupon_for_checkout(
  text, text, uuid, uuid, text, text, integer, public.billing_interval, integer, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_coupon_for_checkout(
  text, text, uuid, uuid, text, text, integer, public.billing_interval, integer, text
) TO service_role;

REVOKE ALL ON FUNCTION public.process_razorpay_payment(
  uuid, text, integer, text, uuid, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_razorpay_payment(
  uuid, text, integer, text, uuid, text
) TO service_role;

REVOKE ALL ON FUNCTION public.process_razorpay_refund(
  uuid, text, text, integer, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_razorpay_refund(
  uuid, text, text, integer, text
) TO service_role;

-- =============================================================================
-- 3. STAGE S17 — SECURITY, HEALTH SNAPSHOT, AUDIT ISOLATION & PRIVATE SCHEMA RPCs
-- =============================================================================

-- Fix cross-tenant oracle in is_module_unlocked(uuid, text)
CREATE OR REPLACE FUNCTION public.is_module_unlocked(
  p_workspace_id uuid,
  p_module text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT (
    COALESCE((SELECT auth.jwt() ->> 'role'), '') = 'service_role'
    OR current_user IN ('service_role', 'postgres', 'supabase_admin')
    OR public.is_active_workspace_member(p_workspace_id)
  )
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

-- Fix job_queue status check ('dead_letter' instead of non-existent 'failed')
CREATE OR REPLACE FUNCTION public.admin_get_health_snapshot(
  p_actor_user_id uuid,
  p_actor_role_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE
  v_result jsonb;
  v_queues jsonb := '[]'::jsonb;
  v_provider_events jsonb := '[]'::jsonb;
  v_payments jsonb := '[]'::jsonb;
  v_refunds jsonb := '[]'::jsonb;
  v_security jsonb := NULL;
  v_can_read_queues boolean := private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'queues.read');
  v_can_read_webhooks boolean := private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'webhooks.read');
  v_can_read_billing boolean := private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'billing.read');
  v_can_read_audit boolean := private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'audit.read');
BEGIN
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'system.health.read') THEN
    RAISE EXCEPTION 'System health permission is required.' USING ERRCODE = '42501';
  END IF;

  IF v_can_read_queues THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'queue_name', q.queue_name,
      'total', q.total,
      'pending', q.pending,
      'failed', q.failed,
      'paused', q.paused,
      'expired_leases', q.expired_leases,
      'oldest_unfinished_at', q.oldest_unfinished_at
    ) ORDER BY q.queue_name), '[]'::jsonb)
      INTO v_queues
      FROM (
        SELECT queue_name,
               count(*)::integer AS total,
               count(*) FILTER (WHERE status IN ('ready', 'delayed', 'leased'))::integer AS pending,
               count(*) FILTER (WHERE status = 'dead_letter')::integer AS failed,
               count(*) FILTER (WHERE status = 'paused')::integer AS paused,
               count(*) FILTER (WHERE lease_expires_at < now() AND status = 'leased')::integer AS expired_leases,
               min(created_at) FILTER (WHERE status IN ('ready', 'delayed', 'leased')) AS oldest_unfinished_at
          FROM private_integrations.job_queue
         GROUP BY queue_name
      ) q;
  END IF;

  IF v_can_read_webhooks THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('processing_status', e.processing_status, 'count', e.count) ORDER BY e.processing_status), '[]'::jsonb)
      INTO v_provider_events
      FROM (SELECT processing_status, count(*)::integer AS count FROM public.provider_events GROUP BY processing_status) e;
  END IF;

  IF v_can_read_billing THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('status', p.status, 'count', p.count) ORDER BY p.status), '[]'::jsonb)
      INTO v_payments
      FROM (SELECT status, count(*)::integer AS count FROM public.payments GROUP BY status) p;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('status', r.status, 'count', r.count) ORDER BY r.status), '[]'::jsonb)
      INTO v_refunds
      FROM (SELECT status, count(*)::integer AS count FROM public.refund_events GROUP BY status) r;
  END IF;

  IF v_can_read_audit THEN
    SELECT jsonb_build_object(
      'event_count', count(*)::integer,
      'high_severity_count', count(*) FILTER (WHERE severity IN ('high', 'critical'))::integer
    ) INTO v_security
      FROM public.security_events
     WHERE created_at >= now() - interval '24 hours';
  END IF;

  v_result := jsonb_build_object(
    'observed_at', now(),
    'queue_readable', v_can_read_queues,
    'webhooks_readable', v_can_read_webhooks,
    'billing_readable', v_can_read_billing,
    'audit_readable', v_can_read_audit,
    'queues', v_queues,
    'provider_events', v_provider_events,
    'payments', v_payments,
    'refunds', v_refunds,
    'security_last_24h', v_security
  );
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_health_snapshot(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_health_snapshot(uuid, text) TO service_role;

-- Keep creator subscription opt-outs out of admin_audit_logs
CREATE OR REPLACE FUNCTION public.cancel_bio_prepaid_period(
  p_workspace_id uuid,
  p_subscription_id uuid,
  p_actor_user_id uuid,
  p_actor_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub public.subscriptions%ROWTYPE;
BEGIN
  IF p_workspace_id IS NULL OR p_subscription_id IS NULL OR p_actor_user_id IS NULL
     OR p_actor_role IS NULL OR p_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Invalid cancellation request.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.workspace_members
     WHERE workspace_id = p_workspace_id
       AND user_id = p_actor_user_id
       AND role = p_actor_role
       AND role IN ('owner', 'admin')
       AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'Workspace administrator membership is not active.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_sub
    FROM public.subscriptions
   WHERE id = p_subscription_id
     AND workspace_id = p_workspace_id
     AND module = 'bio'
     AND status IN ('active', 'trialing', 'past_due')
     AND current_period_start <= now()
     AND current_period_end > now()
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current prepaid Bio period not found.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_sub.cancel_at_period_end THEN
    UPDATE public.subscriptions
       SET cancel_at_period_end = true,
           updated_at = now()
     WHERE id = v_sub.id;

    INSERT INTO public.security_events (
      event_type, actor_user_id, endpoint, severity, details
    ) VALUES (
      'billing.subscription_cancel_scheduled',
      p_actor_user_id,
      '/api/billing/cancel',
      'low',
      jsonb_build_object(
        'workspace_id', p_workspace_id,
        'subscription_id', v_sub.id,
        'actor_role', p_actor_role,
        'current_period_end', v_sub.current_period_end
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'subscription_id', v_sub.id,
    'current_period_end', v_sub.current_period_end,
    'cancel_at_period_end', true
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_bio_prepaid_period(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_bio_prepaid_period(uuid, uuid, uuid, text) TO service_role;

-- Encapsulated service_role RPCs for private_integrations.instagram_credentials
-- Keeps private_integrations unexposed via PostgREST while removing invalid dot notation.
CREATE OR REPLACE FUNCTION public.upsert_instagram_credentials(
  p_connection_id uuid,
  p_encrypted_access_token text,
  p_key_version integer DEFAULT 1
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_connection_id IS NULL OR p_encrypted_access_token IS NULL OR length(p_encrypted_access_token) = 0 THEN
    RAISE EXCEPTION 'Instagram credential payload is required.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private_integrations.instagram_credentials (
    connection_id, encrypted_access_token, key_version, updated_at
  ) VALUES (
    p_connection_id, convert_to(p_encrypted_access_token, 'UTF8'), COALESCE(p_key_version, 1), now()
  )
  ON CONFLICT (connection_id) DO UPDATE
    SET encrypted_access_token = EXCLUDED.encrypted_access_token,
        key_version = EXCLUDED.key_version,
        updated_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_instagram_credentials(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_instagram_credentials(uuid, text, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.get_instagram_credentials(
  p_connection_id uuid
)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT encode(encrypted_access_token, 'base64')
    FROM private_integrations.instagram_credentials
   WHERE connection_id = p_connection_id
     AND encrypted_access_token IS NOT NULL
   LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_instagram_credentials(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_instagram_credentials(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.delete_instagram_credentials(
  p_connection_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM private_integrations.instagram_credentials
   WHERE connection_id = p_connection_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_instagram_credentials(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_instagram_credentials(uuid) TO service_role;

-- Seed canonical feature_flags & reserve static route handles
INSERT INTO public.feature_flags (key, is_enabled, description)
VALUES
  ('killswitch.instagram_webhooks',   false, 'When TRUE, drops or defers incoming Meta webhook processing immediately.'),
  ('killswitch.automation_dispatch',  false, 'When TRUE, pauses all outbound Instagram Graph API DM/comment dispatches.'),
  ('killswitch.public_bio_writes',    false, 'When TRUE, places Bio Studio publishing into read-only maintenance mode.'),
  ('killswitch.coupon_redemptions',   false, 'When TRUE, temporarily disables promotional coupon redemptions at checkout.'),
  ('feature.new_creator_onboarding',  true,  'Enables self-serve workspace provisioning and handle claiming.'),
  ('feature.public_contact_inquiries',true,  'Allows visitors to submit contact inquiries on published Bio pages.')
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.reserved_handles (handle, reason)
VALUES
  ('content', 'system_route_content'),
  ('inquiries', 'system_route_inbox')
ON CONFLICT (handle) DO NOTHING;

-- =============================================================================
-- 4. STAGES S18 & S19 — RLS ADVISORS, POLICY CONSOLIDATION & INDEX HYGIENE
-- =============================================================================

-- Consolidate user_profiles permissive policies and eliminate uncached auth.uid()
DROP POLICY IF EXISTS "Users can read own profile" ON public.user_profiles;
DROP POLICY IF EXISTS "Users can update own non-privileged profile" ON public.user_profiles;

DROP POLICY IF EXISTS "users_read_own_or_admin_profile" ON public.user_profiles;
CREATE POLICY "users_read_own_or_admin_profile"
  ON public.user_profiles FOR SELECT TO authenticated
  USING (id = (SELECT auth.uid()) OR public.has_admin_permission('users.read'));

DROP POLICY IF EXISTS "users_update_own_profile" ON public.user_profiles;
CREATE POLICY "users_update_own_profile"
  ON public.user_profiles FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()) AND account_status = 'active')
  WITH CHECK (id = (SELECT auth.uid()) AND account_status = 'active');

-- Split reserved_handles admin management so SELECT has only one permissive policy
DROP POLICY IF EXISTS "admin_manage_reserved_handles" ON public.reserved_handles;

DROP POLICY IF EXISTS "admin_insert_reserved_handles" ON public.reserved_handles;
CREATE POLICY "admin_insert_reserved_handles"
  ON public.reserved_handles FOR INSERT TO authenticated
  WITH CHECK (public.has_admin_permission('settings.manage'));

DROP POLICY IF EXISTS "admin_update_reserved_handles" ON public.reserved_handles;
CREATE POLICY "admin_update_reserved_handles"
  ON public.reserved_handles FOR UPDATE TO authenticated
  USING (public.has_admin_permission('settings.manage'))
  WITH CHECK (public.has_admin_permission('settings.manage'));

DROP POLICY IF EXISTS "admin_delete_reserved_handles" ON public.reserved_handles;
CREATE POLICY "admin_delete_reserved_handles"
  ON public.reserved_handles FOR DELETE TO authenticated
  USING (public.has_admin_permission('settings.manage'));

-- Wrap auth.uid() with (SELECT auth.uid()) on legacy v0 IG tables if present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'instagram_accounts') THEN
    DROP POLICY IF EXISTS "Users can view their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can view their own instagram accounts"
      ON public.instagram_accounts FOR SELECT TO public
      USING (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "Users can insert their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can insert their own instagram accounts"
      ON public.instagram_accounts FOR INSERT TO public
      WITH CHECK (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "Users can update their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can update their own instagram accounts"
      ON public.instagram_accounts FOR UPDATE TO public
      USING (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "Users can delete their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can delete their own instagram accounts"
      ON public.instagram_accounts FOR DELETE TO public
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'legacy_automation_rules_v0') THEN
    DROP POLICY IF EXISTS "Users can view their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can view their own automation rules"
      ON public.legacy_automation_rules_v0 FOR SELECT TO public
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can insert their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can insert their own automation rules"
      ON public.legacy_automation_rules_v0 FOR INSERT TO public
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can update their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can update their own automation rules"
      ON public.legacy_automation_rules_v0 FOR UPDATE TO public
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can delete their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can delete their own automation rules"
      ON public.legacy_automation_rules_v0 FOR DELETE TO public
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'dm_logs') THEN
    DROP POLICY IF EXISTS "Users can view their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can view their own dm logs"
      ON public.dm_logs FOR SELECT TO public
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can insert their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can insert their own dm logs"
      ON public.dm_logs FOR INSERT TO public
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can update their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can update their own dm logs"
      ON public.dm_logs FOR UPDATE TO public
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can delete their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can delete their own dm logs"
      ON public.dm_logs FOR DELETE TO public
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));
  END IF;
END;
$$;

-- Explicit deny-by-default client policies for service-role-only tables
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'admin_login_attempts',
    'admin_mfa_factors',
    'admin_sessions',
    'bio_publication_requests',
    'handle_history',
    'media_upload_intents'
  ] LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = v_table) THEN
      EXECUTE format('DROP POLICY IF EXISTS deny_all_client_access ON public.%I;', v_table);
      EXECUTE format(
        'CREATE POLICY deny_all_client_access ON public.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);',
        v_table
      );
    END IF;
  END LOOP;

  FOREACH v_table IN ARRAY ARRAY['instagram_credentials', 'job_queue'] LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'private_integrations' AND tablename = v_table) THEN
      EXECUTE format('DROP POLICY IF EXISTS deny_all_client_access ON private_integrations.%I;', v_table);
      EXECUTE format(
        'CREATE POLICY deny_all_client_access ON private_integrations.%I FOR ALL TO anon, authenticated USING (false) WITH CHECK (false);',
        v_table
      );
    END IF;
  END LOOP;
END;
$$;

-- Drop redundant duplicate index on analytics_events (keep idx_analytics_events_workspace_created)
DROP INDEX IF EXISTS public.idx_analytics_events_workspace_time;

-- Add targeted covering indexes for active Bio, billing, media, and moderation FK paths
CREATE INDEX IF NOT EXISTS idx_bio_profiles_avatar_media
  ON public.bio_profiles (avatar_media_id, workspace_id)
  WHERE avatar_media_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bio_profiles_cover_media
  ON public.bio_profiles (cover_media_id, workspace_id)
  WHERE cover_media_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bio_profiles_template
  ON public.bio_profiles (template_id);

CREATE INDEX IF NOT EXISTS idx_bio_profiles_published_version
  ON public.bio_profiles (current_published_version_id, id)
  WHERE current_published_version_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bio_gallery_media_asset
  ON public.bio_gallery_items (media_asset_id, workspace_id)
  WHERE media_asset_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bio_blog_cover_media
  ON public.bio_blog_posts (cover_media_id, workspace_id)
  WHERE cover_media_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bio_collaborations_logo_media
  ON public.bio_collaborations (logo_media_id, workspace_id)
  WHERE logo_media_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_analytics_events_bio_profile
  ON public.analytics_events (bio_profile_id)
  WHERE bio_profile_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_subscription_id
  ON public.payments (subscription_id)
  WHERE subscription_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_refund_events_workspace_id
  ON public.refund_events (workspace_id)
  WHERE workspace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_checkout_sessions_user_id
  ON public.checkout_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_checkout_sessions_coupon_redemption
  ON public.checkout_sessions (coupon_redemption_id)
  WHERE coupon_redemption_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_code_id
  ON public.coupon_redemptions (coupon_code_id);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_promotion_id
  ON public.coupon_redemptions (promotion_id);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_subscription_id
  ON public.coupon_redemptions (subscription_id)
  WHERE subscription_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_media_assets_uploaded_by
  ON public.media_assets (uploaded_by)
  WHERE uploaded_by IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_support_messages_ticket_id
  ON public.support_messages (ticket_id, created_at);

CREATE INDEX IF NOT EXISTS idx_moderation_cases_workspace_id
  ON public.moderation_cases (workspace_id);

CREATE INDEX IF NOT EXISTS idx_moderation_appeals_case_id
  ON public.moderation_appeals (case_id);

CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_actor_user
  ON public.admin_audit_logs (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

COMMIT;
