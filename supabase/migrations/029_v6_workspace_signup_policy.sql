BEGIN;

-- Honor the live signup control, preserve suspended account state, and provision
-- Biolio Bio only while Instagram automation remains frozen.
CREATE OR REPLACE FUNCTION public.provision_workspace_and_claim_handle(
  p_handle text,
  p_display_name text,
  p_creator_role text DEFAULT 'Creator / Influencer'::text,
  p_intended_modules text[] DEFAULT ARRAY['bio'::text]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := (SELECT auth.uid());
  v_clean_handle text := lower(trim(p_handle));
  v_workspace_id uuid;
  v_bio_profile_id uuid;
  v_user_email text;
  v_signups_enabled boolean := true;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Must be signed in to provision a workspace.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id = v_user_id AND is_active = true AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ADMIN_IDENTITY_CANNOT_BE_CREATOR', 'message', 'Administrator identities cannot create creator workspaces.');
  END IF;

  SELECT COALESCE((value ->> 'enabled')::boolean, true)
    INTO v_signups_enabled
    FROM public.platform_settings
   WHERE key = 'new_workspace_signups_enabled';
  IF NOT COALESCE(v_signups_enabled, true) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'WORKSPACE_SIGNUPS_DISABLED', 'message', 'New workspace signup is temporarily unavailable.');
  END IF;

  IF v_clean_handle !~ '^[a-z0-9][a-z0-9_-]{2,29}$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_HANDLE_FORMAT', 'message', 'Handle must be 3-30 lowercase alphanumeric characters, hyphens, or underscores.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.reserved_handles WHERE handle = v_clean_handle) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HANDLE_RESERVED', 'message', 'This handle is reserved by Biolio.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_clean_handle)
     OR EXISTS (SELECT 1 FROM public.bio_profiles WHERE handle = v_clean_handle) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HANDLE_TAKEN', 'message', 'This username is already claimed.');
  END IF;

  SELECT email INTO v_user_email FROM auth.users WHERE id = v_user_id;
  IF v_user_email IS NULL THEN v_user_email := v_clean_handle || '@biolio.site'; END IF;

  INSERT INTO public.user_profiles (id, email, full_name, account_status)
  VALUES (
    v_user_id,
    v_user_email,
    COALESCE(NULLIF(trim(p_display_name), ''), v_clean_handle),
    'active'
  )
  ON CONFLICT (id) DO UPDATE
    SET full_name = COALESCE(NULLIF(trim(p_display_name), ''), public.user_profiles.full_name),
        updated_at = now()
    WHERE public.user_profiles.account_status = 'active';
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'ACCOUNT_INACTIVE', 'message', 'This account cannot provision a creator workspace.');
  END IF;

  BEGIN
    INSERT INTO public.workspaces (owner_id, name, slug, creator_role, intended_modules)
    VALUES (
      v_user_id,
      COALESCE(NULLIF(trim(p_display_name), ''), v_clean_handle),
      v_clean_handle,
      COALESCE(NULLIF(trim(p_creator_role), ''), 'Creator / Influencer'),
      ARRAY['bio']::text[]
    )
    RETURNING id INTO v_workspace_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HANDLE_TAKEN', 'message', 'This username is already claimed.');
  END;

  INSERT INTO public.workspace_members (workspace_id, user_id, role, status)
  VALUES (v_workspace_id, v_user_id, 'owner', 'active')
  ON CONFLICT DO NOTHING;

  INSERT INTO public.workspace_entitlements (
    workspace_id, bio_tier, ig_tier, bio_max_links, bio_max_gallery_items,
    bio_max_blog_posts, automation_max_active_rules,
    automation_monthly_action_quota, bio_state, ig_state
  ) VALUES (
    v_workspace_id, 'free', 'free', 5, 6, 1, 0, 0, 'starter', 'locked'
  ) ON CONFLICT (workspace_id) DO NOTHING;

  INSERT INTO public.bio_profiles (workspace_id, handle, display_name)
  VALUES (v_workspace_id, v_clean_handle, COALESCE(NULLIF(trim(p_display_name), ''), v_clean_handle))
  RETURNING id INTO v_bio_profile_id;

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

COMMIT;
