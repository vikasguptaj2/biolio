-- =============================================================================
-- BIOLIO PHASE 01 — FINAL SCHEMA, RLS, GRANT & FK INDEX HARDENING
-- File: supabase/migrations/20261204150000_phase01_final_hardening.sql
--
-- Purpose & Scope:
--   Closes remaining security, constraint, privilege, and indexing gaps surfaced
--   after 20261203153000_phase01_reconcile_and_hardening.sql:
--   - S08: Align admin_manage_role(assign) to mfa_enforced = false.
--   - S11: Align public.bio_links.bio_links_url_check with tel:/mailto:/https://.
--   - S16: Align workspace_entitlements column defaults (ig_state = 'locked', quota = 0).
--   - S18: Scope legacy v0 IG RLS policies strictly TO authenticated + add WITH CHECK
--          on all UPDATE policies; revoke unused anon column grants on bio_profiles &
--          bio_blog_posts; restrict authenticated INSERT columns on workflow tables
--          (data_requests, moderation_appeals, support_tickets); lock gen_opaque_token
--          from PUBLIC/anon.
--   - S19: Add covering B-tree indexes for all 39 remaining non-frozen FK constraints
--          (leaving only the 7 frozen Instagram automation / job_queue FKs deferred).
--
-- Expected Previous State:
--   20261203153000_phase01_reconcile_and_hardening.sql already applied (tables
--   admin_sessions.last_seen_at, feature_flags rows, and updated RPCs present).
--
-- Dependencies:
--   public schema tables, private_integrations.admin_actor_has_permission,
--   extensions.gen_random_bytes.
--
-- Data Preservation & Transaction Behavior:
--   Non-destructive forward-only migration wrapped in BEGIN ... COMMIT. Preserves all
--   existing rows; alters defaults and constraint expressions safely.
--
-- Locking / Downtime Impact:
--   Takes brief metadata locks on altered tables and index builds on small/empty tables.
--   At high table volume in later growth phases, execute additional indexes outside tx
--   with CREATE INDEX CONCURRENTLY.
--
-- Post-Migration Verification SQL:
--   1. SELECT column_default FROM information_schema.columns
--      WHERE table_schema='public' AND table_name='workspace_entitlements'
--        AND column_name IN ('ig_state','automation_monthly_action_quota');
--   2. SELECT tablename, policyname, cmd, roles, with_check FROM pg_policies
--      WHERE schemaname='public'
--        AND tablename IN ('instagram_accounts','legacy_automation_rules_v0','dm_logs');
--   3. SELECT count(*) FROM information_schema.role_column_grants
--      WHERE table_schema='public' AND grantee='anon'
--        AND table_name IN ('bio_profiles','bio_blog_posts'); -- Expect 0
--
-- Recovery / Compensating Strategy:
--   On pre-commit failure Postgres rolls back automatically. Post-commit reversal is
--   handled by documented compensating statements in 22_PRODUCTION_MIGRATION_RUNBOOK.md.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. STAGE S08 — ALIGN admin_manage_role WITH SINGLE-ADMIN NO-MFA POLICY
-- =============================================================================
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
      v_permissions integer;
    BEGIN
      IF p_action NOT IN ('assign', 'revoke')
         OR p_actor_user_id IS NULL OR p_actor_role_id IS NULL
         OR p_target_user_id IS NULL OR p_target_role_id IS NULL
         OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
        RAISE EXCEPTION 'Invalid administrator role change.' USING ERRCODE = '22023';
      END IF;
      IF p_actor_user_id = p_target_user_id THEN
        RAISE EXCEPTION 'Administrators cannot change their own role.' USING ERRCODE = '42501';
      END IF;
      IF NOT private_integrations.admin_actor_has_permission(
        p_actor_user_id, p_actor_role_id, 'admin_team.manage'
      ) THEN
        RAISE EXCEPTION 'Administrator role management is not permitted.' USING ERRCODE = '42501';
      END IF;

      SELECT email::text INTO v_target_email
        FROM public.user_profiles
       WHERE id = p_target_user_id AND account_status = 'active'
       FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Active target user was not found.' USING ERRCODE = 'P0002';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.workspaces w WHERE w.owner_id = p_target_user_id
        UNION ALL
        SELECT 1 FROM public.workspace_members wm
         WHERE wm.user_id = p_target_user_id AND wm.status = 'active'
      ) THEN
        RAISE EXCEPTION 'Creator accounts cannot also receive administrator roles.' USING ERRCODE = '23514';
      END IF;

      SELECT jsonb_build_object('role_id', role_id, 'is_active', is_active, 'revoked_at', revoked_at)
        INTO v_before
        FROM public.admin_user_roles
       WHERE user_id = p_target_user_id AND role_id = p_target_role_id
       FOR UPDATE;

      IF p_action = 'assign' THEN
        SELECT count(*) INTO v_permissions
          FROM public.admin_role_permissions
         WHERE role_id = p_target_role_id;
        IF NOT EXISTS (SELECT 1 FROM public.admin_role_definitions WHERE id = p_target_role_id)
           OR v_permissions = 0 THEN
          RAISE EXCEPTION 'Target administrator role has no configured permissions.' USING ERRCODE = '22023';
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.admin_role_permissions target_permission
           WHERE target_permission.role_id = p_target_role_id
             AND NOT EXISTS (
               SELECT 1 FROM public.admin_role_permissions actor_permission
                WHERE actor_permission.role_id = p_actor_role_id
                  AND actor_permission.permission_id = target_permission.permission_id
             )
        ) THEN
          RAISE EXCEPTION 'Cannot assign a role with permissions you do not hold.' USING ERRCODE = '42501';
        END IF;
        IF EXISTS (
          SELECT 1 FROM public.admin_user_roles
           WHERE user_id = p_target_user_id AND is_active = true AND revoked_at IS NULL
             AND role_id <> p_target_role_id
        ) THEN
          RAISE EXCEPTION 'Target user already has an active administrator role.' USING ERRCODE = '23505';
        END IF;
        INSERT INTO public.admin_user_roles (
          user_id, role_id, assigned_by, is_active, revoked_at, mfa_enforced, updated_at
        )
        VALUES (p_target_user_id, p_target_role_id, p_actor_user_id, true, NULL, false, now())
        ON CONFLICT (user_id, role_id) DO UPDATE
          SET assigned_by = EXCLUDED.assigned_by,
              is_active = true,
              revoked_at = NULL,
              mfa_enforced = false,
              updated_at = now();
      ELSE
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
      END IF;

      INSERT INTO public.admin_audit_logs (
        actor_user_id, actor_role, permission_used, action, target_type, target_id,
        reason, before_summary, after_summary, result_status
      ) VALUES (
        p_actor_user_id, p_actor_role_id, 'admin_team.manage',
        CASE WHEN p_action = 'assign' THEN 'ADMIN_ROLE_ASSIGNED' ELSE 'ADMIN_ROLE_REVOKED' END,
        'admin_identity', p_target_user_id::text, trim(p_reason), v_before,
        CASE WHEN p_action = 'assign'
          THEN jsonb_build_object('role_id', p_target_role_id, 'email', v_target_email, 'is_active', true)
          ELSE jsonb_build_object('role_id', p_target_role_id, 'email', v_target_email, 'is_active', false)
        END,
        'success'
      );
      RETURN jsonb_build_object('ok', true, 'action', p_action, 'user_id', p_target_user_id, 'role_id', p_target_role_id);
    END;
    $fn$;

    REVOKE ALL ON FUNCTION public.admin_manage_role(uuid,text,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.admin_manage_role(uuid,text,uuid,text,text,text) TO service_role;
  END IF;
END;
$$;

-- =============================================================================
-- 2. STAGE S16 — ALIGN workspace_entitlements DEFAULTS WITH FREE PILOT POSTURE
-- =============================================================================
ALTER TABLE public.workspace_entitlements
  ALTER COLUMN ig_state SET DEFAULT 'locked',
  ALTER COLUMN automation_monthly_action_quota SET DEFAULT 0;

-- =============================================================================
-- 3. STAGE S11 — ALIGN bio_links_url_check WITH STUDIO & /r/[token] (https/mailto/tel)
-- =============================================================================
ALTER TABLE public.bio_links
  DROP CONSTRAINT IF EXISTS bio_links_url_check,
  ADD CONSTRAINT bio_links_url_check CHECK (
    url !~ '[[:cntrl:]]' AND (
      url ~* '^https://' OR
      url ~* '^mailto:[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' OR
      url ~* '^tel:[+]?[0-9(). -]{5,32}$'
    )
  );

-- =============================================================================
-- 4. STAGE S18 — HARDEN LEGACY IG v0 RLS POLICIES (TO authenticated + WITH CHECK)
-- =============================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'instagram_accounts') THEN
    DROP POLICY IF EXISTS "Users can view their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can view their own instagram accounts"
      ON public.instagram_accounts FOR SELECT TO authenticated
      USING (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "Users can insert their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can insert their own instagram accounts"
      ON public.instagram_accounts FOR INSERT TO authenticated
      WITH CHECK (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "Users can update their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can update their own instagram accounts"
      ON public.instagram_accounts FOR UPDATE TO authenticated
      USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));

    DROP POLICY IF EXISTS "Users can delete their own instagram accounts" ON public.instagram_accounts;
    CREATE POLICY "Users can delete their own instagram accounts"
      ON public.instagram_accounts FOR DELETE TO authenticated
      USING (user_id = (SELECT auth.uid()));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'legacy_automation_rules_v0') THEN
    DROP POLICY IF EXISTS "Users can view their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can view their own automation rules"
      ON public.legacy_automation_rules_v0 FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can insert their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can insert their own automation rules"
      ON public.legacy_automation_rules_v0 FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can update their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can update their own automation rules"
      ON public.legacy_automation_rules_v0 FOR UPDATE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can delete their own automation rules" ON public.legacy_automation_rules_v0;
    CREATE POLICY "Users can delete their own automation rules"
      ON public.legacy_automation_rules_v0 FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = legacy_automation_rules_v0.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'dm_logs') THEN
    DROP POLICY IF EXISTS "Users can view their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can view their own dm logs"
      ON public.dm_logs FOR SELECT TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can insert their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can insert their own dm logs"
      ON public.dm_logs FOR INSERT TO authenticated
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can update their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can update their own dm logs"
      ON public.dm_logs FOR UPDATE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ))
      WITH CHECK (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));

    DROP POLICY IF EXISTS "Users can delete their own dm logs" ON public.dm_logs;
    CREATE POLICY "Users can delete their own dm logs"
      ON public.dm_logs FOR DELETE TO authenticated
      USING (EXISTS (
        SELECT 1 FROM public.instagram_accounts ia
         WHERE ia.id = dm_logs.ig_account_id
           AND ia.user_id = (SELECT auth.uid())
      ));
  END IF;
END;
$$;

-- =============================================================================
-- 5. STAGE S18 — TIGHTEN CLIENT COLUMN & FUNCTION GRANTS
-- =============================================================================
-- Public SSR uses public.public_get_bio(); anon has zero RLS policies on bio_profiles
-- or bio_blog_posts, so lingering column-level SELECT grants are unnecessary.
REVOKE SELECT ON public.bio_profiles, public.bio_blog_posts FROM anon;

-- Authenticated creators may submit user-facing request/appeal/ticket fields only,
-- never admin workflow resolution or assignment columns (`status`, `approved_by`, etc.).
REVOKE INSERT ON public.data_requests FROM authenticated;
GRANT INSERT (id, workspace_id, user_id, requester_email, request_type)
  ON public.data_requests TO authenticated;

REVOKE INSERT ON public.moderation_appeals FROM authenticated;
GRANT INSERT (id, case_id, workspace_id, submitted_by, appeal_statement)
  ON public.moderation_appeals TO authenticated;

REVOKE INSERT ON public.support_tickets FROM authenticated;
GRANT INSERT (
  id, ticket_number, workspace_id, requester_user_id,
  requester_email, requester_name, category, priority, subject
) ON public.support_tickets TO authenticated;

-- Keep default-value generator callable only by authenticated & service_role (never PUBLIC/anon)
REVOKE ALL ON FUNCTION public.gen_opaque_token(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gen_opaque_token(integer) TO authenticated, service_role;

-- =============================================================================
-- 6. STAGE S19 — COVERING FK INDEXES FOR ALL 39 ACTIVE NON-FROZEN FOREIGN KEYS
-- Leaves only the 7 frozen IG automation / job_queue FKs deferred until unfreeze.
-- =============================================================================
CREATE INDEX IF NOT EXISTS idx_fk_bio_links_profile_workspace
  ON public.bio_links (bio_profile_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_bio_gallery_profile_workspace
  ON public.bio_gallery_items (bio_profile_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_bio_blog_posts_profile_workspace
  ON public.bio_blog_posts (bio_profile_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_bio_collaborations_profile_workspace
  ON public.bio_collaborations (bio_profile_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_bio_contact_submissions_profile_workspace
  ON public.bio_contact_submissions (bio_profile_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_bio_published_versions_profile_workspace
  ON public.bio_published_versions (bio_profile_id, workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_bio_published_versions_published_by
  ON public.bio_published_versions (published_by);

CREATE INDEX IF NOT EXISTS idx_fk_analytics_daily_agg_bio_profile
  ON public.analytics_daily_aggregates (bio_profile_id);

CREATE INDEX IF NOT EXISTS idx_fk_analytics_events_automation_rule
  ON public.analytics_events (automation_rule_id);

CREATE INDEX IF NOT EXISTS idx_fk_handle_history_workspace
  ON public.handle_history (workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_media_upload_intents_actor
  ON public.media_upload_intents (actor_id);

CREATE INDEX IF NOT EXISTS idx_fk_admin_role_permissions_perm
  ON public.admin_role_permissions (permission_id);

CREATE INDEX IF NOT EXISTS idx_fk_admin_sessions_role
  ON public.admin_sessions (role_id);

CREATE INDEX IF NOT EXISTS idx_fk_admin_user_roles_assigned_by
  ON public.admin_user_roles (assigned_by);

CREATE INDEX IF NOT EXISTS idx_fk_admin_user_roles_role
  ON public.admin_user_roles (role_id);

CREATE INDEX IF NOT EXISTS idx_fk_data_requests_approved_by
  ON public.data_requests (approved_by);

CREATE INDEX IF NOT EXISTS idx_fk_data_requests_user_id
  ON public.data_requests (user_id);

CREATE INDEX IF NOT EXISTS idx_fk_data_requests_workspace_id
  ON public.data_requests (workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_moderation_appeals_resolved_by
  ON public.moderation_appeals (resolved_by);

CREATE INDEX IF NOT EXISTS idx_fk_moderation_appeals_submitted_by
  ON public.moderation_appeals (submitted_by);

CREATE INDEX IF NOT EXISTS idx_fk_moderation_appeals_workspace
  ON public.moderation_appeals (workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_moderation_cases_reviewed_by
  ON public.moderation_cases (reviewed_by);

CREATE INDEX IF NOT EXISTS idx_fk_support_messages_sender
  ON public.support_messages (sender_user_id);

CREATE INDEX IF NOT EXISTS idx_fk_support_tickets_assigned_admin
  ON public.support_tickets (assigned_admin_id);

CREATE INDEX IF NOT EXISTS idx_fk_support_tickets_requester
  ON public.support_tickets (requester_user_id);

CREATE INDEX IF NOT EXISTS idx_fk_security_events_actor_user
  ON public.security_events (actor_user_id);

CREATE INDEX IF NOT EXISTS idx_fk_feature_flags_updated_by
  ON public.feature_flags (updated_by);

CREATE INDEX IF NOT EXISTS idx_fk_platform_settings_updated_by
  ON public.platform_settings (updated_by);

CREATE INDEX IF NOT EXISTS idx_fk_promotions_created_by
  ON public.promotions (created_by);

CREATE INDEX IF NOT EXISTS idx_fk_provider_events_workspace
  ON public.provider_events (workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_refund_events_initiated_by
  ON public.refund_events (initiated_by);

CREATE INDEX IF NOT EXISTS idx_fk_subscriptions_plan
  ON public.subscriptions (plan_id, plan_version);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_code_batches_created_by
  ON public.coupon_code_batches (created_by);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_code_batches_last_exported_by
  ON public.coupon_code_batches (last_exported_by);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_code_batches_promotion
  ON public.coupon_code_batches (promotion_id);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_codes_assigned_workspace
  ON public.coupon_codes (assigned_workspace_id);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_codes_batch
  ON public.coupon_codes (batch_id);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_redemptions_plan
  ON public.coupon_redemptions (plan_id, plan_version);

CREATE INDEX IF NOT EXISTS idx_fk_coupon_redemptions_redeemed_by
  ON public.coupon_redemptions (redeemed_by_user_id);

COMMIT;
