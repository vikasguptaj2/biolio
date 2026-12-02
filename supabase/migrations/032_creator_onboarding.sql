BEGIN;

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
  v_existing_handle text;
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

  IF NOT EXISTS (SELECT FROM auth.users WHERE id=v_user_id AND email_confirmed_at IS NOT NULL)
     OR EXISTS (SELECT FROM public.user_profiles WHERE id=v_user_id AND account_status <> 'active') THEN
    RETURN jsonb_build_object('ok',false,'code','ACCOUNT_INACTIVE','message','Confirm your email and verify your creator access before continuing.');
  END IF;

  -- Serialize retries for this creator even if two tabs choose different handles.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user_id::text, 10834));
  SELECT w.id, b.id, b.handle INTO v_workspace_id, v_bio_profile_id, v_existing_handle
    FROM public.workspace_members m JOIN public.workspaces w ON w.id=m.workspace_id
    LEFT JOIN public.bio_profiles b ON b.workspace_id=w.id
    WHERE m.user_id=v_user_id AND m.status='active' ORDER BY m.created_at, m.workspace_id LIMIT 1;
  IF NOT FOUND THEN
    SELECT w.id, b.id, b.handle INTO v_workspace_id, v_bio_profile_id, v_existing_handle
    FROM public.workspaces w LEFT JOIN public.bio_profiles b ON b.workspace_id=w.id
    WHERE w.owner_id=v_user_id ORDER BY w.created_at,w.id LIMIT 1;
  END IF;
  IF v_workspace_id IS NOT NULL THEN
    IF v_bio_profile_id IS NULL OR NOT EXISTS (SELECT FROM public.workspaces WHERE id=v_workspace_id AND status IN ('active','past_due')) THEN
      RETURN jsonb_build_object('ok',false,'code','WORKSPACE_UNAVAILABLE','message','Your existing portfolio is unavailable. Contact support.');
    END IF;
    RETURN jsonb_build_object('ok',true,'status','existing','workspace_id',v_workspace_id,'bio_profile_id',v_bio_profile_id,'handle',v_existing_handle);
  END IF;
  IF p_display_name IS NULL OR length(trim(p_display_name)) NOT BETWEEN 1 AND 100 OR length(COALESCE(p_creator_role,'')) > 100 THEN
    RETURN jsonb_build_object('ok',false,'code','INVALID_PROFILE','message','Enter a display name of up to 100 characters.');
  END IF;

  SELECT COALESCE((value ->> 'enabled')::boolean, true)
    INTO v_signups_enabled
    FROM public.platform_settings
   WHERE key = 'new_workspace_signups_enabled';
  IF NOT COALESCE(v_signups_enabled, true) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'WORKSPACE_SIGNUPS_DISABLED', 'message', 'New workspace signup is temporarily unavailable.');
  END IF;

  IF v_clean_handle IS NULL OR v_clean_handle !~ '^[a-z0-9][a-z0-9_-]{2,29}$' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_HANDLE_FORMAT', 'message', 'Handle must be 3-30 lowercase alphanumeric characters, hyphens, or underscores.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.reserved_handles WHERE handle = v_clean_handle) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HANDLE_RESERVED', 'message', 'This handle is reserved by Biolio.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.workspaces WHERE slug = v_clean_handle)
     OR EXISTS (SELECT 1 FROM public.bio_profiles WHERE handle = v_clean_handle)
     OR EXISTS (SELECT 1 FROM public.handle_history WHERE lower(old_handle) = v_clean_handle AND redirect_until > now()) THEN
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

CREATE OR REPLACE FUNCTION public.provision_bio_workspace(p_handle text, p_display_name text, p_creator_role text, p_template_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.bio_templates WHERE id = p_template_id AND is_active) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'INVALID_TEMPLATE', 'message', 'Choose a supported website template.');
  END IF;

  v_result := public.provision_workspace_and_claim_handle(p_handle, p_display_name, p_creator_role, ARRAY['bio']::text[]);
  IF (v_result->>'ok')::boolean IS DISTINCT FROM true OR v_result->>'status'='existing' THEN RETURN v_result; END IF;

  UPDATE public.bio_profiles SET template_id = p_template_id
  WHERE id = (v_result->>'bio_profile_id')::uuid AND workspace_id = (v_result->>'workspace_id')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Could not assign the selected template to the new profile.'; END IF;
  RETURN v_result;
END
$function$;

REVOKE ALL ON FUNCTION public.provision_bio_workspace(text,text,text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_bio_workspace(text,text,text,text) TO authenticated, service_role;

-- Return only availability. Private draft ownership and history stay hidden.
CREATE OR REPLACE FUNCTION public.check_creator_handle(p_handle text)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT CASE WHEN p_handle IS NULL OR p_handle !~ '^[a-z0-9][a-z0-9_-]{2,29}$' THEN 'invalid'
  WHEN EXISTS (SELECT FROM public.reserved_handles WHERE handle OPERATOR(public.=) p_handle::public.citext) THEN 'reserved'
  WHEN EXISTS (SELECT FROM public.workspaces WHERE slug OPERATOR(public.=) p_handle::public.citext)
    OR EXISTS (SELECT FROM public.bio_profiles WHERE handle OPERATOR(public.=) p_handle::public.citext)
    OR EXISTS (SELECT FROM public.handle_history WHERE lower(old_handle)=p_handle AND redirect_until>now()) THEN 'taken'
  ELSE 'available' END
$$;
REVOKE ALL ON FUNCTION public.check_creator_handle(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_creator_handle(text) TO anon,authenticated,service_role;

COMMIT;
