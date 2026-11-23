BEGIN;

-- The configured root credential is only a bootstrap path. It may elevate a
-- dedicated, active identity that has no creator workspace membership.
CREATE OR REPLACE FUNCTION public.admin_bootstrap_super_admin(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_email text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Admin identity is required.' USING ERRCODE = '22023';
  END IF;
  SELECT email::text INTO v_email FROM public.user_profiles
   WHERE id=p_user_id AND account_status='active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Active root admin identity was not found.' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.workspaces WHERE owner_id=p_user_id
    UNION ALL
    SELECT 1 FROM public.workspace_members WHERE user_id=p_user_id AND status='active'
  ) THEN
    RAISE EXCEPTION 'The root administrator must use a dedicated admin-only account.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.admin_user_roles
     WHERE user_id=p_user_id AND role_id='super_admin' AND is_active=true AND revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok',true,'already_bootstrapped',true,'user_id',p_user_id);
  END IF;

  UPDATE public.admin_user_roles
     SET is_active=false, revoked_at=now(), updated_at=now()
   WHERE user_id=p_user_id AND is_active=true AND revoked_at IS NULL;
  INSERT INTO public.admin_user_roles (user_id,role_id,assigned_by,mfa_enforced,is_active,revoked_at,updated_at)
  VALUES (p_user_id,'super_admin',NULL,true,true,NULL,now())
  ON CONFLICT (user_id,role_id) DO UPDATE
    SET is_active=true, revoked_at=NULL, mfa_enforced=true, updated_at=now();

  INSERT INTO public.admin_audit_logs (
    actor_user_id,actor_role,permission_used,action,target_type,target_id,
    reason,after_summary,result_status
  ) VALUES (
    p_user_id,'super_admin','admin_team.manage','ADMIN_ROOT_BOOTSTRAPPED',
    'admin_identity',p_user_id::text,
    'Root access established by the configured bootstrap credential.',
    jsonb_build_object('email',v_email,'role_id','super_admin'),'success'
  );
  RETURN jsonb_build_object('ok',true,'already_bootstrapped',false,'user_id',p_user_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_bootstrap_super_admin(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_bootstrap_super_admin(uuid) TO service_role;

COMMIT;
