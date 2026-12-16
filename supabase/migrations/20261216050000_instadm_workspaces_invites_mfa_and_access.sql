-- =============================================================================
-- BIOLIO INSTADM PHASE 3 — WORKSPACES, RBAC, INVITATIONS, CREATOR MFA & ACCESS
-- File: supabase/migrations/20261216050000_instadm_workspaces_invites_mfa_and_access.sql
--
-- Purpose & Scope (Forward-only on top of Phase 2):
--   1. Add workspace-level InstaDM operational pause controls (`instadm_paused`)
--      preserving BioLink availability when InstaDM is paused on a workspace.
--   2. Seed canonical Phase 3 operating-mode & global kill-switch feature flags
--      (`feature.instadm_sandbox_enabled`, `killswitch.instadm_global`) while
--      keeping live Instagram automation disabled (`feature.instagram_automation_enabled = false`).
--   3. Enforce partial unique open-invitation constraint per (workspace_id, email)
--      and track creator MFA enablement timestamp (`mfa_enabled_at`).
--   4. Update `provision_workspace_and_claim_handle` forward-only so InstaDM-only
--      team members can still claim their single personal BioLink workspace and
--      set `user_profiles.primary_bio_workspace_id`.
--   5. Provide atomic, advisory/row-locked, `service_role`-only Postgres RPCs
--      (`SET search_path = ''`, native `NULLIF`) for workspace creation, updates,
--      team-workspace closure, membership role changes, last-owner protection,
--      ownership transfer, invitations (create/resend/revoke/accept), admin
--      workspace InstaDM pause control, and creator MFA recovery codes.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. SCHEMA ADDITIONS & INVITATION UNIQUENESS
-- =============================================================================
ALTER TABLE public.workspaces
  ADD COLUMN IF NOT EXISTS instadm_paused BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS instadm_paused_reason TEXT;

ALTER TABLE private_integrations.creator_security
  ADD COLUMN IF NOT EXISTS mfa_enabled_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS uidx_instadm_invitations_open_ws_email
  ON public.instadm_workspace_invitations (workspace_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

INSERT INTO public.feature_flags (key, is_enabled, description)
VALUES
  (
    'feature.instadm_sandbox_enabled',
    true,
    'Enables simulated InstaDM sandbox mode when operating mode allows sandbox workflows.'
  ),
  (
    'killswitch.instadm_global',
    false,
    'When TRUE, immediately disables all Biolio InstaDM workspaces and endpoints globally (sandbox and live).'
  )
ON CONFLICT (key) DO NOTHING;

-- =============================================================================
-- 2. MULTI-WORKSPACE SAFE PERSONAL BIO ONBOARDING
-- =============================================================================
CREATE OR REPLACE FUNCTION public.provision_workspace_and_claim_handle(
  p_handle text,
  p_display_name text,
  p_creator_role text DEFAULT 'Creator / Influencer'::text,
  p_intended_modules text[] DEFAULT ARRAY['bio'::text]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_clean_handle text := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_handle, '')));
  v_workspace_id uuid;
  v_bio_profile_id uuid;
  v_user_email text;
  v_signups_enabled boolean := true;
  v_existing_handle text;
  v_ws_status text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Must be signed in to provision a workspace.' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id = v_user_id AND is_active = true AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ADMIN_IDENTITY_CANNOT_BE_CREATOR',
      'message', 'Administrator identities cannot create creator workspaces.'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = v_user_id AND email_confirmed_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.user_profiles WHERE id = v_user_id AND account_status <> 'active') THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ACCOUNT_INACTIVE',
      'message', 'Confirm your email and verify your creator access before continuing.'
    );
  END IF;

  -- Serialize retries per creator without blocking legitimate team InstaDM workspaces.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user_id::text, 10834));

  SELECT w.id, b.id, b.handle::text, w.status
    INTO v_workspace_id, v_bio_profile_id, v_existing_handle, v_ws_status
    FROM public.workspaces w
    LEFT JOIN public.bio_profiles b ON b.workspace_id = w.id
    LEFT JOIN public.workspace_members m
      ON m.workspace_id = w.id AND m.user_id = v_user_id AND m.status = 'active'
   WHERE (w.workspace_kind = 'personal' OR b.id IS NOT NULL OR 'bio' = ANY(w.intended_modules))
     AND (w.owner_id = v_user_id OR m.user_id IS NOT NULL)
   ORDER BY (b.id IS NOT NULL) DESC, w.created_at ASC, w.id ASC
   LIMIT 1;

  IF v_workspace_id IS NOT NULL THEN
    IF v_bio_profile_id IS NULL OR v_ws_status NOT IN ('active', 'past_due') THEN
      RETURN jsonb_build_object(
        'ok', false,
        'code', 'WORKSPACE_UNAVAILABLE',
        'message', 'Your existing portfolio is unavailable. Contact support.'
      );
    END IF;
    UPDATE public.user_profiles
       SET primary_bio_workspace_id = COALESCE(primary_bio_workspace_id, v_workspace_id),
           updated_at = pg_catalog.clock_timestamp()
     WHERE id = v_user_id AND primary_bio_workspace_id IS NULL;
    RETURN jsonb_build_object(
      'ok', true,
      'status', 'existing',
      'workspace_id', v_workspace_id,
      'bio_profile_id', v_bio_profile_id,
      'handle', v_existing_handle
    );
  END IF;

  IF p_display_name IS NULL
     OR pg_catalog.char_length(pg_catalog.btrim(p_display_name)) NOT BETWEEN 1 AND 80
     OR pg_catalog.char_length(COALESCE(p_creator_role, '')) > 100 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_PROFILE',
      'message', 'Enter a display name of up to 80 characters.'
    );
  END IF;

  SELECT COALESCE((value ->> 'enabled')::boolean, true)
    INTO v_signups_enabled
    FROM public.platform_settings
   WHERE key = 'new_workspace_signups_enabled';
  IF NOT COALESCE(v_signups_enabled, true) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'WORKSPACE_SIGNUPS_DISABLED',
      'message', 'New workspace signup is temporarily unavailable.'
    );
  END IF;

  IF v_clean_handle IS NULL OR v_clean_handle !~ '^[a-z0-9][a-z0-9_-]{2,29}$' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'INVALID_HANDLE_FORMAT',
      'message', 'Handle must be 3-30 lowercase alphanumeric characters, hyphens, or underscores.'
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.reserved_handles WHERE handle OPERATOR(public.=) v_clean_handle::public.citext) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'HANDLE_RESERVED',
      'message', 'This handle is reserved by Biolio.'
    );
  END IF;

  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug OPERATOR(public.=) v_clean_handle::public.citext)
     OR EXISTS (SELECT 1 FROM public.bio_profiles WHERE handle OPERATOR(public.=) v_clean_handle::public.citext)
     OR EXISTS (
       SELECT 1 FROM public.handle_history
        WHERE pg_catalog.lower(old_handle) = v_clean_handle
          AND redirect_until > pg_catalog.clock_timestamp()
     ) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'HANDLE_TAKEN',
      'message', 'This username is already claimed.'
    );
  END IF;

  SELECT email INTO v_user_email FROM auth.users WHERE id = v_user_id;
  IF v_user_email IS NULL THEN
    v_user_email := v_clean_handle || '@biolio.site';
  END IF;

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES (
    v_user_id,
    v_user_email::public.citext,
    COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), v_clean_handle),
    'active'
  )
  ON CONFLICT (id) DO UPDATE
    SET full_name = COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), public.user_profiles.full_name),
        updated_at = pg_catalog.clock_timestamp()
    WHERE public.user_profiles.account_status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'ACCOUNT_INACTIVE',
      'message', 'This account cannot provision a creator workspace.'
    );
  END IF;

  BEGIN
    INSERT INTO public.workspaces (
      owner_id, name, slug, creator_role, intended_modules, workspace_kind
    ) VALUES (
      v_user_id,
      COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), v_clean_handle),
      v_clean_handle::public.citext,
      COALESCE(NULLIF(pg_catalog.btrim(p_creator_role), ''), 'Creator / Influencer'),
      ARRAY['bio']::text[],
      'personal'
    )
    RETURNING id INTO v_workspace_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'HANDLE_TAKEN',
      'message', 'This username is already claimed.'
    );
  END;

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_workspace_id, v_user_id, 'owner', 'active')
  ON CONFLICT (workspace_id, user_id) DO UPDATE
    SET role = 'owner', status = 'active', updated_at = pg_catalog.clock_timestamp();

  INSERT INTO public.workspace_entitlements (
    workspace_id, bio_tier, ig_tier, bio_max_links, bio_max_gallery_items,
    bio_max_blog_posts, automation_max_active_rules,
    automation_monthly_action_quota, bio_state, ig_state
  ) VALUES (
    v_workspace_id, 'free', 'free', 5, 6, 1, 0, 0, 'starter', 'locked'
  ) ON CONFLICT (workspace_id) DO NOTHING;

  INSERT INTO public.bio_profiles (workspace_id, handle, display_name)
  VALUES (
    v_workspace_id,
    v_clean_handle::public.citext,
    COALESCE(NULLIF(pg_catalog.btrim(p_display_name), ''), v_clean_handle)
  )
  RETURNING id INTO v_bio_profile_id;

  UPDATE public.user_profiles
     SET primary_bio_workspace_id = v_workspace_id,
         updated_at = pg_catalog.clock_timestamp()
   WHERE id = v_user_id
     AND primary_bio_workspace_id IS NULL;

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', v_workspace_id,
    'bio_profile_id', v_bio_profile_id,
    'handle', v_clean_handle,
    'status', 'provisioned'
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_workspace_and_claim_handle(text,text,text,text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_workspace_and_claim_handle(text,text,text,text[]) TO authenticated, service_role;

-- =============================================================================
-- 3. WORKSPACE & TEAM MANAGEMENT RPCs (service_role only)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.instadm_create_workspace(
  p_user_id UUID,
  p_name TEXT,
  p_creator_role TEXT DEFAULT 'Creator / Influencer'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_name TEXT := pg_catalog.btrim(COALESCE(p_name, ''));
  v_profile public.user_profiles%ROWTYPE;
  v_signups_enabled BOOLEAN := TRUE;
  v_slug TEXT;
  v_ws_id UUID;
  v_attempt INTEGER := 0;
  v_owned_team_count INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 401, 'code', 'UNAUTHENTICATED', 'message', 'Creator authentication required.');
  END IF;

  IF pg_catalog.char_length(v_clean_name) < 1 OR pg_catalog.char_length(v_clean_name) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'VALIDATION_ERROR', 'message', 'Workspace name must be between 1 and 80 characters.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id = p_user_id AND is_active = TRUE AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ADMIN_IDENTITY_CANNOT_BE_CREATOR', 'message', 'Administrator identities cannot create creator workspaces.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id AND email_confirmed_at IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'EMAIL_UNVERIFIED', 'message', 'Confirm your account email first.');
  END IF;

  SELECT * INTO v_profile
    FROM public.user_profiles
   WHERE id = p_user_id
   FOR UPDATE;
  IF NOT FOUND OR v_profile.account_status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Creator account is not active.');
  END IF;

  SELECT COALESCE((value ->> 'enabled')::boolean, true)
    INTO v_signups_enabled
    FROM public.platform_settings
   WHERE key = 'new_workspace_signups_enabled';
  IF NOT COALESCE(v_signups_enabled, true) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'WORKSPACE_SIGNUPS_DISABLED', 'message', 'Workspace creation is temporarily paused.');
  END IF;

  SELECT pg_catalog.count(*)::INTEGER
    INTO v_owned_team_count
    FROM public.workspaces w
   WHERE w.owner_id = p_user_id
     AND w.workspace_kind = 'team'
     AND w.status <> 'closed_anonymized';

  IF v_owned_team_count >= 25 THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'WORKSPACE_LIMIT_REACHED', 'message', 'Maximum team workspaces limit reached.');
  END IF;

  LOOP
    v_attempt := v_attempt + 1;
    v_slug := 'dm_' || pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 16);
    BEGIN
      INSERT INTO public.workspaces (
        owner_id, name, slug, creator_role, intended_modules, workspace_kind, status
      ) VALUES (
        p_user_id,
        v_clean_name,
        v_slug::public.citext,
        COALESCE(NULLIF(pg_catalog.btrim(p_creator_role), ''), 'Creator / Influencer'),
        ARRAY['instagram_automation']::text[],
        'team',
        'active'
      )
      RETURNING id INTO v_ws_id;
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt >= 5 THEN
        RAISE EXCEPTION 'Could not allocate unique workspace slug.' USING ERRCODE = '23505';
      END IF;
    END;
  END LOOP;

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_ws_id, p_user_id, 'owner', 'active')
  ON CONFLICT (workspace_id, user_id) DO UPDATE
    SET role = 'owner', status = 'active', updated_at = v_now;

  INSERT INTO public.workspace_entitlements (
    workspace_id, bio_tier, ig_tier, bio_max_links, bio_max_gallery_items,
    bio_max_blog_posts, automation_max_active_rules,
    automation_monthly_action_quota, bio_state, ig_state
  ) VALUES (
    v_ws_id, 'free', 'free', 0, 0, 0, 0, 0, 'locked', 'locked'
  ) ON CONFLICT (workspace_id) DO NOTHING;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    v_ws_id, p_user_id, 'workspace.created', 'workspace', v_ws_id::text,
    jsonb_build_object('name', v_clean_name, 'workspace_kind', 'team'),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'workspace', jsonb_build_object(
      'id', v_ws_id,
      'name', v_clean_name,
      'slug', v_slug,
      'workspace_kind', 'team',
      'role', 'owner',
      'status', 'active',
      'created_at', v_now
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_create_workspace(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_create_workspace(UUID, TEXT, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_update_workspace(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_name TEXT := pg_catalog.btrim(COALESCE(p_name, ''));
  v_ws public.workspaces%ROWTYPE;
  v_member public.workspace_members%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.char_length(v_clean_name) < 1 OR pg_catalog.char_length(v_clean_name) > 80 THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'VALIDATION_ERROR', 'message', 'Workspace name must be between 1 and 80 characters.');
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  SELECT * INTO v_member
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id AND status = 'active'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor_user_id AND account_status = 'active')
     OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or user account is inactive.');
  END IF;

  IF v_member.role NOT IN ('owner', 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admin or owner permissions required to rename workspace.');
  END IF;

  UPDATE public.workspaces
     SET name = v_clean_name,
         updated_at = v_now
   WHERE id = p_workspace_id
   RETURNING * INTO v_ws;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'workspace.updated', 'workspace', p_workspace_id::text,
    jsonb_build_object('name', v_clean_name),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'workspace', jsonb_build_object(
      'id', v_ws.id,
      'name', v_ws.name,
      'slug', v_ws.slug,
      'workspace_kind', v_ws.workspace_kind,
      'role', v_member.role,
      'status', v_ws.status,
      'updated_at', v_ws.updated_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_update_workspace(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_update_workspace(UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_close_team_workspace(
  p_workspace_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ws public.workspaces%ROWTYPE;
  v_member public.workspace_members%ROWTYPE;
  v_conn_ids UUID[];
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  SELECT * INTO v_member
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id AND status = 'active'
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor_user_id AND account_status = 'active')
     OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or account is not active.');
  END IF;

  IF v_member.role <> 'owner' THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Only the workspace owner can close this workspace.');
  END IF;

  IF v_ws.workspace_kind = 'personal'
     OR EXISTS (SELECT 1 FROM public.bio_profiles bp WHERE bp.workspace_id = p_workspace_id)
     OR EXISTS (SELECT 1 FROM public.user_profiles up WHERE up.primary_bio_workspace_id = p_workspace_id) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 409,
      'code', 'BIO_WORKSPACE_CLOSURE_REQUIRED',
      'message', 'Personal BioLink workspaces must be closed from Account Settings DPDP closure.'
    );
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(ic.id), ARRAY[]::UUID[])
    INTO v_conn_ids
    FROM public.instagram_connections ic
   WHERE ic.workspace_id = p_workspace_id;

  IF pg_catalog.cardinality(v_conn_ids) > 0 THEN
    DELETE FROM private_integrations.instagram_credentials
     WHERE connection_id = ANY(v_conn_ids);

    UPDATE public.instagram_connections
       SET status = 'revoked',
           webhook_subscribed = FALSE,
           is_paused = TRUE,
           disconnected_at = COALESCE(disconnected_at, v_now),
           updated_at = v_now
     WHERE workspace_id = p_workspace_id;
  END IF;

  UPDATE public.automation_rules
     SET is_enabled = FALSE,
         status = 'PAUSED',
         updated_at = v_now
   WHERE workspace_id = p_workspace_id;

  UPDATE public.instadm_workspace_invitations
     SET revoked_at = v_now
   WHERE workspace_id = p_workspace_id
     AND accepted_at IS NULL
     AND revoked_at IS NULL;

  UPDATE public.workspace_members
     SET status = 'removed',
         updated_at = v_now
   WHERE workspace_id = p_workspace_id
     AND status <> 'removed';

  UPDATE public.workspaces
     SET status = 'closed_anonymized',
         name = '[Closed Workspace]',
         instadm_paused = TRUE,
         updated_at = v_now
   WHERE id = p_workspace_id;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'workspace.closed', 'workspace', p_workspace_id::text,
    jsonb_build_object('workspace_kind', v_ws.workspace_kind),
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'workspace_id', p_workspace_id, 'status', 'closed_anonymized');
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_close_team_workspace(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_close_team_workspace(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_change_member_role(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_target_user_id UUID,
  p_new_role TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ws public.workspaces%ROWTYPE;
  v_actor public.workspace_members%ROWTYPE;
  v_target public.workspace_members%ROWTYPE;
  v_owner_count INTEGER := 0;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_new_role NOT IN ('owner', 'admin', 'editor') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'INVALID_ROLE', 'message', 'Unsupported workspace role.');
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  PERFORM 1 FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND status = 'active'
   ORDER BY user_id ASC
   FOR UPDATE;

  SELECT * INTO v_actor
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor_user_id AND account_status = 'active')
     OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or account is inactive.');
  END IF;

  IF v_actor.role NOT IN ('owner', 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admin or owner permissions are required to change roles.');
  END IF;

  SELECT * INTO v_target
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_target_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'MEMBER_NOT_FOUND', 'message', 'Workspace member not found.');
  END IF;

  IF (v_target.role = 'owner' OR p_new_role = 'owner') AND v_actor.role <> 'owner' THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Only workspace owners can modify owner assignments.');
  END IF;

  IF v_target.role = p_new_role THEN
    RETURN jsonb_build_object('ok', true, 'user_id', p_target_user_id, 'role', p_new_role, 'changed', false);
  END IF;

  IF v_target.role = 'owner' THEN
    SELECT pg_catalog.count(*)::INTEGER
      INTO v_owner_count
      FROM public.workspace_members
     WHERE workspace_id = p_workspace_id AND status = 'active' AND role = 'owner';
    IF v_owner_count <= 1 THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'LAST_OWNER', 'message', 'A workspace must always retain at least one active owner.');
    END IF;
  END IF;

  UPDATE public.workspace_members
     SET role = p_new_role,
         updated_at = v_now
   WHERE workspace_id = p_workspace_id AND user_id = p_target_user_id;

  IF v_ws.owner_id = p_target_user_id AND p_new_role <> 'owner' THEN
    UPDATE public.workspaces
       SET owner_id = (
         SELECT wm.user_id
           FROM public.workspace_members wm
          WHERE wm.workspace_id = p_workspace_id AND wm.status = 'active' AND wm.role = 'owner'
          ORDER BY wm.created_at ASC, wm.user_id ASC
          LIMIT 1
       ),
       updated_at = v_now
     WHERE id = p_workspace_id;
  END IF;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'member.role_changed', 'user', p_target_user_id::text,
    jsonb_build_object('from', v_target.role, 'to', p_new_role),
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'user_id', p_target_user_id, 'role', p_new_role, 'changed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_change_member_role(UUID, UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_change_member_role(UUID, UUID, UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_remove_workspace_member(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_target_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ws public.workspaces%ROWTYPE;
  v_actor public.workspace_members%ROWTYPE;
  v_target public.workspace_members%ROWTYPE;
  v_leaving BOOLEAN := (p_actor_user_id = p_target_user_id);
  v_owner_count INTEGER := 0;
  v_replacement_owner UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  PERFORM 1 FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND status = 'active'
   ORDER BY user_id ASC
   FOR UPDATE;

  SELECT * INTO v_actor
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor_user_id AND account_status = 'active')
     OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or account is inactive.');
  END IF;

  SELECT * INTO v_target
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_target_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'MEMBER_NOT_FOUND', 'message', 'Workspace member not found.');
  END IF;

  IF NOT v_leaving THEN
    IF v_actor.role NOT IN ('owner', 'admin') THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admin or owner permissions required to remove members.');
    END IF;
    IF v_target.role = 'owner' AND v_actor.role <> 'owner' THEN
      RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admins cannot remove workspace owners.');
    END IF;
  END IF;

  IF v_target.role = 'owner' THEN
    SELECT pg_catalog.count(*)::INTEGER
      INTO v_owner_count
      FROM public.workspace_members
     WHERE workspace_id = p_workspace_id AND status = 'active' AND role = 'owner';
    IF v_owner_count <= 1 THEN
      RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'LAST_OWNER', 'message', 'Transfer ownership before leaving or removing the final workspace owner.');
    END IF;
  END IF;

  UPDATE public.workspace_members
     SET status = 'removed',
         updated_at = v_now
   WHERE workspace_id = p_workspace_id AND user_id = p_target_user_id;

  UPDATE public.user_profiles
     SET primary_bio_workspace_id = NULL,
         updated_at = v_now
   WHERE id = p_target_user_id
     AND primary_bio_workspace_id = p_workspace_id;

  IF v_ws.owner_id = p_target_user_id THEN
    SELECT wm.user_id INTO v_replacement_owner
      FROM public.workspace_members wm
     WHERE wm.workspace_id = p_workspace_id AND wm.status = 'active' AND wm.role = 'owner'
     ORDER BY wm.created_at ASC, wm.user_id ASC
     LIMIT 1;
    IF v_replacement_owner IS NOT NULL THEN
      UPDATE public.workspaces
         SET owner_id = v_replacement_owner,
             updated_at = v_now
       WHERE id = p_workspace_id;
    END IF;
  END IF;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_actor_user_id,
    CASE WHEN v_leaving THEN 'member.left' ELSE 'member.removed' END,
    'user', p_target_user_id::text,
    jsonb_build_object('previous_role', v_target.role),
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'removed_user_id', p_target_user_id, 'left', v_leaving);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_remove_workspace_member(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_remove_workspace_member(UUID, UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_transfer_workspace_ownership(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_target_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ws public.workspaces%ROWTYPE;
  v_actor public.workspace_members%ROWTYPE;
  v_target public.workspace_members%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL OR p_actor_user_id = p_target_user_id THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'VALIDATION_ERROR', 'message', 'Select another active workspace member to transfer ownership to.');
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  PERFORM 1 FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND status = 'active'
   ORDER BY user_id ASC
   FOR UPDATE;

  SELECT * INTO v_actor
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor_user_id AND account_status = 'active')
     OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or owner account is inactive.');
  END IF;

  IF v_actor.role <> 'owner' THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Only a workspace owner can transfer ownership.');
  END IF;

  SELECT * INTO v_target
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_target_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'MEMBER_NOT_FOUND', 'message', 'Target user must already be an active workspace member.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_target_user_id AND account_status = 'active') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'TARGET_ACCOUNT_INACTIVE', 'message', 'Target member account is not active.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id = p_target_user_id AND is_active = TRUE AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ADMIN_IDENTITY_CANNOT_BE_CREATOR', 'message', 'Administrator identities cannot own creator workspaces.');
  END IF;

  UPDATE public.workspace_members
     SET role = 'owner', updated_at = v_now
   WHERE workspace_id = p_workspace_id AND user_id = p_target_user_id;

  UPDATE public.workspace_members
     SET role = 'admin', updated_at = v_now
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id;

  UPDATE public.workspaces
     SET owner_id = p_target_user_id,
         updated_at = v_now
   WHERE id = p_workspace_id;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'workspace.ownership_transferred', 'user', p_target_user_id::text,
    jsonb_build_object('from_owner', p_actor_user_id, 'to_owner', p_target_user_id),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'workspace_id', p_workspace_id,
    'new_owner_user_id', p_target_user_id,
    'previous_owner_role', 'admin'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_transfer_workspace_ownership(UUID, UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_transfer_workspace_ownership(UUID, UUID, UUID) TO service_role;

-- =============================================================================
-- 4. TEAM INVITATION RPCs (Hashed Tokens, Email Validation, Atomic Accept)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.instadm_create_workspace_invitation(
  p_workspace_id UUID,
  p_actor_user_id UUID,
  p_email TEXT,
  p_role TEXT,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_email TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_email, '')));
  v_ws public.workspaces%ROWTYPE;
  v_actor public.workspace_members%ROWTYPE;
  v_inv public.instadm_workspace_invitations%ROWTYPE;
  v_inviter_name TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_role NOT IN ('admin', 'editor') THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'INVALID_ROLE', 'message', 'Invitations may only assign admin or member roles.');
  END IF;

  IF v_clean_email = '' OR pg_catalog.char_length(v_clean_email) > 320 OR v_clean_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RETURN jsonb_build_object('ok', false, 'status', 422, 'code', 'INVALID_EMAIL', 'message', 'Enter a valid invitee email address.');
  END IF;

  IF p_token_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_token_hash)) < 32 OR p_expires_at IS NULL OR p_expires_at <= v_now THEN
    RAISE EXCEPTION 'Invalid invitation token metadata.' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('instadm_invite:' || p_workspace_id::text || ':' || v_clean_email, 0)
  );

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  SELECT * INTO v_actor
    FROM public.workspace_members
   WHERE workspace_id = p_workspace_id AND user_id = p_actor_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'WORKSPACE_NOT_FOUND', 'message', 'Workspace not found.');
  END IF;

  SELECT full_name INTO v_inviter_name
    FROM public.user_profiles
   WHERE id = p_actor_user_id AND account_status = 'active';
  IF NOT FOUND OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or account is inactive.');
  END IF;

  IF v_actor.role NOT IN ('owner', 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admin or owner permissions required to invite members.');
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.workspace_members wm
      JOIN public.user_profiles up ON up.id = wm.user_id
     WHERE wm.workspace_id = p_workspace_id
       AND wm.status = 'active'
       AND pg_catalog.lower(up.email::text) = v_clean_email
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_MEMBER', 'message', 'This user is already an active member of the workspace.');
  END IF;

  -- Expire stale unaccepted invitations so duplicate active protection stays accurate.
  UPDATE public.instadm_workspace_invitations
     SET revoked_at = v_now
   WHERE workspace_id = p_workspace_id
     AND email OPERATOR(public.=) v_clean_email::public.citext
     AND accepted_at IS NULL
     AND revoked_at IS NULL
     AND expires_at <= v_now;

  IF EXISTS (
    SELECT 1
      FROM public.instadm_workspace_invitations
     WHERE workspace_id = p_workspace_id
       AND email OPERATOR(public.=) v_clean_email::public.citext
       AND accepted_at IS NULL
       AND revoked_at IS NULL
       AND expires_at > v_now
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'INVITATION_ALREADY_PENDING', 'message', 'A pending invitation already exists for this email.');
  END IF;

  INSERT INTO public.instadm_workspace_invitations (
    workspace_id, email, role, token_hash, invited_by, expires_at
  ) VALUES (
    p_workspace_id,
    v_clean_email::public.citext,
    p_role,
    pg_catalog.btrim(p_token_hash),
    p_actor_user_id,
    p_expires_at
  )
  RETURNING * INTO v_inv;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    p_workspace_id, p_actor_user_id, 'member.invited', 'invitation', v_inv.id::text,
    jsonb_build_object('role', p_role),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'invitation', jsonb_build_object(
      'id', v_inv.id,
      'workspace_id', v_inv.workspace_id,
      'workspace_name', v_ws.name,
      'email', v_inv.email::text,
      'role', v_inv.role,
      'invited_by_name', v_inviter_name,
      'expires_at', v_inv.expires_at,
      'created_at', v_inv.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_create_workspace_invitation(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_create_workspace_invitation(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_resend_workspace_invitation(
  p_invitation_id UUID,
  p_actor_user_id UUID,
  p_token_hash TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_inv public.instadm_workspace_invitations%ROWTYPE;
  v_ws public.workspaces%ROWTYPE;
  v_actor public.workspace_members%ROWTYPE;
  v_inviter_name TEXT;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
    FROM public.instadm_workspace_invitations
   WHERE id = p_invitation_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'INVITATION_NOT_FOUND', 'message', 'Invitation not found.');
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = v_inv.workspace_id FOR UPDATE;
  SELECT * INTO v_actor
    FROM public.workspace_members
   WHERE workspace_id = v_inv.workspace_id AND user_id = p_actor_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'INVITATION_NOT_FOUND', 'message', 'Invitation not found.');
  END IF;

  SELECT full_name INTO v_inviter_name
    FROM public.user_profiles
   WHERE id = p_actor_user_id AND account_status = 'active';
  IF NOT FOUND OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or account is inactive.');
  END IF;

  IF v_actor.role NOT IN ('owner', 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admin or owner permissions required to resend invitations.');
  END IF;

  IF v_inv.accepted_at IS NOT NULL OR v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'INVITATION_CLOSED', 'message', 'Only pending invitations can be resent.');
  END IF;

  UPDATE public.instadm_workspace_invitations
     SET token_hash = pg_catalog.btrim(p_token_hash),
         expires_at = p_expires_at,
         invited_by = p_actor_user_id
   WHERE id = v_inv.id
   RETURNING * INTO v_inv;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    v_inv.workspace_id, p_actor_user_id, 'member.invitation_resent', 'invitation', v_inv.id::text,
    jsonb_build_object('role', v_inv.role),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'invitation', jsonb_build_object(
      'id', v_inv.id,
      'workspace_id', v_inv.workspace_id,
      'workspace_name', v_ws.name,
      'email', v_inv.email::text,
      'role', v_inv.role,
      'invited_by_name', v_inviter_name,
      'expires_at', v_inv.expires_at,
      'created_at', v_inv.created_at
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_resend_workspace_invitation(UUID, UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_resend_workspace_invitation(UUID, UUID, TEXT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_revoke_workspace_invitation(
  p_invitation_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_inv public.instadm_workspace_invitations%ROWTYPE;
  v_ws public.workspaces%ROWTYPE;
  v_actor public.workspace_members%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
    FROM public.instadm_workspace_invitations
   WHERE id = p_invitation_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'INVITATION_NOT_FOUND', 'message', 'Invitation not found.');
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = v_inv.workspace_id FOR UPDATE;
  SELECT * INTO v_actor
    FROM public.workspace_members
   WHERE workspace_id = v_inv.workspace_id AND user_id = p_actor_user_id AND status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'INVITATION_NOT_FOUND', 'message', 'Invitation not found.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_actor_user_id AND account_status = 'active')
     OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_SUSPENDED', 'message', 'Workspace or account is inactive.');
  END IF;

  IF v_actor.role NOT IN ('owner', 'admin') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'FORBIDDEN', 'message', 'Admin or owner permissions required to revoke invitations.');
  END IF;

  IF v_inv.accepted_at IS NOT NULL OR v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'INVITATION_CLOSED', 'message', 'Invitation has already been accepted or revoked.');
  END IF;

  UPDATE public.instadm_workspace_invitations
     SET revoked_at = v_now
   WHERE id = v_inv.id;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    v_inv.workspace_id, p_actor_user_id, 'member.invitation_revoked', 'invitation', v_inv.id::text,
    '{}'::jsonb,
    v_now
  );

  RETURN jsonb_build_object('ok', true, 'invitation_id', v_inv.id, 'workspace_id', v_inv.workspace_id);
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_revoke_workspace_invitation(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_revoke_workspace_invitation(UUID, UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_accept_workspace_invitation(
  p_token_hash TEXT,
  p_user_id UUID,
  p_user_email TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_clean_email TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_user_email, '')));
  v_inv public.instadm_workspace_invitations%ROWTYPE;
  v_ws public.workspaces%ROWTYPE;
  v_existing public.workspace_members%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR v_clean_email = '' THEN
    RETURN jsonb_build_object('ok', false, 'status', 401, 'code', 'UNAUTHENTICATED', 'message', 'Verified user session is required.');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id = p_user_id AND is_active = TRUE AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ADMIN_IDENTITY_CANNOT_BE_CREATOR', 'message', 'Administrator identities cannot accept creator workspace invitations.');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id AND email_confirmed_at IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM public.user_profiles WHERE id = p_user_id AND account_status = 'active') THEN
    RETURN jsonb_build_object('ok', false, 'status', 403, 'code', 'ACCOUNT_INACTIVE', 'message', 'Confirm your email and ensure your account is active before joining a workspace.');
  END IF;

  SELECT * INTO v_inv
    FROM public.instadm_workspace_invitations
   WHERE token_hash = pg_catalog.btrim(COALESCE(p_token_hash, ''))
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 404, 'code', 'TOKEN_INVALID', 'message', 'This workspace invitation is invalid.');
  END IF;

  IF v_inv.accepted_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'INVITATION_ALREADY_ACCEPTED', 'message', 'This workspace invitation has already been used.');
  END IF;

  IF v_inv.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'INVITATION_REVOKED', 'message', 'This workspace invitation has been revoked.');
  END IF;

  IF v_inv.expires_at <= v_now THEN
    RETURN jsonb_build_object('ok', false, 'status', 410, 'code', 'INVITATION_EXPIRED', 'message', 'This workspace invitation has expired.');
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = v_inv.workspace_id FOR UPDATE;
  IF NOT FOUND OR v_ws.status NOT IN ('active', 'past_due') THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'WORKSPACE_UNAVAILABLE', 'message', 'Target workspace is unavailable.');
  END IF;

  IF pg_catalog.lower(pg_catalog.btrim(v_inv.email::text)) <> v_clean_email THEN
    RETURN jsonb_build_object(
      'ok', false,
      'status', 403,
      'code', 'INVITATION_EMAIL_MISMATCH',
      'message', 'Sign in with the invited email address to accept this invitation.'
    );
  END IF;

  SELECT * INTO v_existing
    FROM public.workspace_members
   WHERE workspace_id = v_inv.workspace_id AND user_id = p_user_id
   FOR UPDATE;

  IF FOUND AND v_existing.status = 'active' THEN
    UPDATE public.instadm_workspace_invitations
       SET revoked_at = v_now
     WHERE id = v_inv.id;
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'ALREADY_MEMBER', 'message', 'You are already an active member of this workspace.');
  END IF;

  UPDATE public.instadm_workspace_invitations
     SET accepted_at = v_now,
         accepted_by = p_user_id
   WHERE id = v_inv.id
     AND accepted_at IS NULL
     AND revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'status', 409, 'code', 'INVITATION_ALREADY_ACCEPTED', 'message', 'This workspace invitation has already been claimed.');
  END IF;

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_inv.workspace_id, p_user_id, v_inv.role, 'active')
  ON CONFLICT (workspace_id, user_id) DO UPDATE
    SET role = EXCLUDED.role,
        status = 'active',
        updated_at = v_now;

  INSERT INTO public.instadm_audit_logs (
    workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at
  ) VALUES (
    v_inv.workspace_id, p_user_id, 'member.joined', 'invitation', v_inv.id::text,
    jsonb_build_object('role', v_inv.role),
    v_now
  );

  RETURN jsonb_build_object(
    'ok', true,
    'workspace', jsonb_build_object(
      'id', v_ws.id,
      'name', v_ws.name,
      'slug', v_ws.slug,
      'role', v_inv.role
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_accept_workspace_invitation(TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_accept_workspace_invitation(TEXT, UUID, TEXT) TO service_role;

-- =============================================================================
-- 5. CREATOR SECURITY & MFA RECOVERY CODE RPCs (service_role only)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.instadm_get_creator_security(
  p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row private_integrations.creator_security%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row
    FROM private_integrations.creator_security
   WHERE user_id = p_user_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'mfa_enabled', false,
      'mfa_enabled_at', NULL,
      'remaining_recovery_codes', 0
    );
  END IF;

  RETURN jsonb_build_object(
    'mfa_enabled', v_row.mfa_enabled,
    'mfa_enabled_at', v_row.mfa_enabled_at,
    'remaining_recovery_codes', COALESCE(pg_catalog.cardinality(v_row.recovery_code_hashes), 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_get_creator_security(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_get_creator_security(UUID) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_activate_mfa(
  p_user_id UUID,
  p_recovery_code_hashes TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_recovery_code_hashes IS NULL OR pg_catalog.cardinality(p_recovery_code_hashes) < 1 THEN
    RAISE EXCEPTION 'Hashed recovery codes are required.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO private_integrations.creator_security (
    user_id, mfa_enabled, mfa_enabled_at, recovery_code_hashes, updated_at
  ) VALUES (
    p_user_id, TRUE, v_now, p_recovery_code_hashes, v_now
  )
  ON CONFLICT (user_id) DO UPDATE
    SET mfa_enabled = TRUE,
        mfa_enabled_at = COALESCE(private_integrations.creator_security.mfa_enabled_at, v_now),
        recovery_code_hashes = EXCLUDED.recovery_code_hashes,
        updated_at = v_now;

  RETURN jsonb_build_object(
    'ok', true,
    'mfa_enabled_at', v_now,
    'remaining_recovery_codes', pg_catalog.cardinality(p_recovery_code_hashes)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_activate_mfa(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_activate_mfa(UUID, TEXT[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_consume_recovery_code(
  p_user_id UUID,
  p_code_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL OR p_code_hash IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_code_hash)) < 32 THEN
    RETURN FALSE;
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_code_hashes = pg_catalog.array_remove(recovery_code_hashes, p_code_hash),
         updated_at = pg_catalog.clock_timestamp()
   WHERE user_id = p_user_id
     AND mfa_enabled = TRUE
     AND p_code_hash = ANY(recovery_code_hashes)
  RETURNING user_id INTO v_uid;

  RETURN v_uid IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_consume_recovery_code(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_consume_recovery_code(UUID, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_regenerate_recovery_codes(
  p_user_id UUID,
  p_recovery_code_hashes TEXT[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF p_recovery_code_hashes IS NULL OR pg_catalog.cardinality(p_recovery_code_hashes) < 1 THEN
    RAISE EXCEPTION 'Hashed recovery codes are required.' USING ERRCODE = '22023';
  END IF;

  UPDATE private_integrations.creator_security
     SET recovery_code_hashes = p_recovery_code_hashes,
         updated_at = v_now
   WHERE user_id = p_user_id
     AND mfa_enabled = TRUE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MFA_NOT_ENABLED');
  END IF;

  RETURN jsonb_build_object('ok', true, 'remaining_recovery_codes', pg_catalog.cardinality(p_recovery_code_hashes));
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_regenerate_recovery_codes(UUID, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_regenerate_recovery_codes(UUID, TEXT[]) TO service_role;

CREATE OR REPLACE FUNCTION public.instadm_disable_mfa(
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  UPDATE private_integrations.creator_security
     SET mfa_enabled = FALSE,
         mfa_enabled_at = NULL,
         encrypted_mfa_secret = NULL,
         recovery_code_hashes = ARRAY[]::TEXT[],
         updated_at = pg_catalog.clock_timestamp()
   WHERE user_id = p_user_id;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.instadm_disable_mfa(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.instadm_disable_mfa(UUID) TO service_role;

-- =============================================================================
-- 6. SINGLE-FOUNDER ADMIN INSTADM OPERATIONAL PAUSE RPC
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_set_workspace_instadm_pause(
  p_actor_user_id UUID,
  p_actor_role_id TEXT,
  p_workspace_id UUID,
  p_paused BOOLEAN,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_ws public.workspaces%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin')
     AND COALESCE(NULLIF(pg_catalog.current_setting('request.jwt.claim.role', true), ''), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Forbidden: service_role required.' USING ERRCODE = '42501';
  END IF;

  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'workspaces.suspend') THEN
    RAISE EXCEPTION 'Workspace operational pause permission is required.' USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'An operational reason of at least five characters is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_ws FROM public.workspaces WHERE id = p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace not found.' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.workspaces
     SET instadm_paused = COALESCE(p_paused, FALSE),
         instadm_paused_reason = CASE WHEN p_paused THEN pg_catalog.btrim(p_reason) ELSE NULL END,
         updated_at = v_now
   WHERE id = p_workspace_id;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'workspaces.suspend',
    CASE WHEN p_paused THEN 'WORKSPACE_INSTADM_PAUSED' ELSE 'WORKSPACE_INSTADM_RESUMED' END,
    'workspace', p_workspace_id::text, pg_catalog.btrim(p_reason),
    jsonb_build_object('instadm_paused', v_ws.instadm_paused),
    jsonb_build_object('instadm_paused', COALESCE(p_paused, FALSE)),
    'success'
  );

  RETURN jsonb_build_object('ok', true, 'workspace_id', p_workspace_id, 'instadm_paused', COALESCE(p_paused, FALSE));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_workspace_instadm_pause(UUID, TEXT, UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_workspace_instadm_pause(UUID, TEXT, UUID, BOOLEAN, TEXT) TO service_role;

COMMIT;
