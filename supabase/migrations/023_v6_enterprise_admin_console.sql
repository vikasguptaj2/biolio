BEGIN;

-- Bind opaque admin sessions to a revocable Supabase identity and one current
-- role. Existing password-only sessions cannot prove an identity and are
-- revoked as part of this forward-only transition.
ALTER TABLE public.admin_sessions
  ADD COLUMN IF NOT EXISTS admin_user_id uuid REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS role_id text REFERENCES public.admin_role_definitions(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS mfa_verified_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_admin_sessions_identity
  ON public.admin_sessions (admin_user_id, role_id, expires_at)
  WHERE revoked_at IS NULL;

UPDATE public.admin_sessions
   SET revoked_at = COALESCE(revoked_at, now())
 WHERE revoked_at IS NULL
   AND (admin_user_id IS NULL OR role_id IS NULL);

CREATE TABLE IF NOT EXISTS public.admin_mfa_factors (
  user_id uuid PRIMARY KEY REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  secret_ciphertext text NOT NULL,
  secret_iv text NOT NULL,
  secret_tag text NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.admin_mfa_factors ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_mfa_factors FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_mfa_factors TO service_role;

INSERT INTO public.admin_permission_definitions (id, category, description, is_high_risk)
VALUES
  ('flags.manage', 'operations', 'Change feature flag rollout and platform kill switches', true),
  ('system.health.read', 'operations', 'View live queue, provider, and database health signals', false)
ON CONFLICT (id) DO UPDATE
  SET category = EXCLUDED.category,
      description = EXCLUDED.description,
      is_high_risk = EXCLUDED.is_high_risk;

INSERT INTO public.admin_role_permissions (role_id, permission_id)
SELECT role_id, permission_id
  FROM (VALUES
    ('super_admin', 'flags.manage'),
    ('super_admin', 'system.health.read'),
    ('ops_engineer', 'flags.manage'),
    ('ops_engineer', 'system.health.read')
  ) AS grants(role_id, permission_id)
  JOIN public.admin_role_definitions r ON r.id = grants.role_id
  JOIN public.admin_permission_definitions p ON p.id = grants.permission_id
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Shared check used by service-role-only admin operations. Service-role
-- operations still require an active, assigned role with the named capability.
CREATE OR REPLACE FUNCTION private_integrations.admin_actor_has_permission(
  p_actor_user_id uuid,
  p_actor_role_id text,
  p_permission_id text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.admin_user_roles aur
      JOIN public.admin_role_permissions arp ON arp.role_id = aur.role_id
      JOIN public.user_profiles up ON up.id = aur.user_id
     WHERE aur.user_id = p_actor_user_id
       AND aur.role_id = p_actor_role_id
       AND aur.is_active = true
       AND aur.revoked_at IS NULL
       AND up.account_status = 'active'
       AND arp.permission_id = p_permission_id
  );
$$;
REVOKE ALL ON FUNCTION private_integrations.admin_actor_has_permission(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- Keep existing RLS predicates aligned with the new revocation and account
-- suspension rules. Admin Console reads remain service-role scoped.
CREATE OR REPLACE FUNCTION public.is_active_workspace_member(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.workspace_members wm
      JOIN public.user_profiles up ON up.id = wm.user_id
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = (SELECT auth.uid())
       AND wm.status = 'active'
       AND up.account_status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.can_edit_workspace(p_workspace_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.workspace_members wm
      JOIN public.user_profiles up ON up.id = wm.user_id
     WHERE wm.workspace_id = p_workspace_id
       AND wm.user_id = (SELECT auth.uid())
       AND wm.status = 'active'
       AND wm.role IN ('owner', 'admin', 'editor')
       AND up.account_status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.has_admin_permission(p_permission_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.admin_user_roles aur
      JOIN public.admin_role_permissions arp ON arp.role_id = aur.role_id
      JOIN public.user_profiles up ON up.id = aur.user_id
     WHERE aur.user_id = (SELECT auth.uid())
       AND aur.is_active = true
       AND aur.revoked_at IS NULL
       AND up.account_status = 'active'
       AND (arp.permission_id = p_permission_id OR aur.role_id = 'super_admin')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.is_active_workspace_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_workspace_member(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.can_edit_workspace(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_edit_workspace(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_admin_permission(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_admin_permission(text) TO authenticated, service_role;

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
AS $$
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
    INSERT INTO public.admin_user_roles (user_id, role_id, assigned_by, is_active, revoked_at, mfa_enforced, updated_at)
    VALUES (p_target_user_id, p_target_role_id, p_actor_user_id, true, NULL, true, now())
    ON CONFLICT (user_id, role_id) DO UPDATE
      SET assigned_by = EXCLUDED.assigned_by,
          is_active = true,
          revoked_at = NULL,
          mfa_enforced = true,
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
$$;

CREATE OR REPLACE FUNCTION public.admin_set_workspace_status(
  p_actor_user_id uuid, p_actor_role_id text, p_workspace_id uuid,
  p_status text, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_before jsonb; v_owner_id uuid;
BEGIN
  IF p_workspace_id IS NULL OR p_status NOT IN ('active', 'suspended')
     OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid workspace status change.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'workspaces.suspend') THEN
    RAISE EXCEPTION 'Workspace suspension permission is required.' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('status', status, 'suspended_reason', suspended_reason), owner_id
    INTO v_before, v_owner_id FROM public.workspaces WHERE id=p_workspace_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Workspace not found.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.workspaces
     SET status=p_status,
         suspended_reason=CASE WHEN p_status='suspended' THEN trim(p_reason) ELSE NULL END,
         updated_at=now()
   WHERE id=p_workspace_id;
  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'workspaces.suspend', 'WORKSPACE_STATUS_CHANGED',
    'workspace', p_workspace_id::text, trim(p_reason), v_before,
    jsonb_build_object('status',p_status,'owner_id',v_owner_id), 'success'
  );
  RETURN jsonb_build_object('ok', true, 'workspace_id', p_workspace_id, 'status', p_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_moderate_bio_profile(
  p_actor_user_id uuid, p_actor_role_id text, p_profile_id uuid,
  p_moderation_state text, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_before jsonb; v_workspace_id uuid; v_handle text;
BEGIN
  IF p_profile_id IS NULL OR p_moderation_state NOT IN ('normal','soft_hidden','restricted')
     OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid content moderation change.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'bio.moderate') THEN
    RAISE EXCEPTION 'Content moderation permission is required.' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('moderation_state', moderation_state, 'is_published', is_published), workspace_id, handle::text
    INTO v_before, v_workspace_id, v_handle
    FROM public.bio_profiles WHERE id=p_profile_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Creator website not found.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.bio_profiles SET moderation_state=p_moderation_state, updated_at=now() WHERE id=p_profile_id;
  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'bio.moderate', 'BIO_MODERATION_CHANGED',
    'bio_profile', p_profile_id::text, trim(p_reason), v_before,
    jsonb_build_object('moderation_state',p_moderation_state,'handle',v_handle,'workspace_id',v_workspace_id), 'success'
  );
  RETURN jsonb_build_object('ok', true, 'profile_id', p_profile_id, 'moderation_state', p_moderation_state);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_feature_flag(
  p_actor_user_id uuid, p_actor_role_id text, p_flag_key text,
  p_is_enabled boolean, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_before jsonb;
BEGIN
  IF p_flag_key IS NULL OR p_is_enabled IS NULL OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid feature flag update.' USING ERRCODE = '22023';
  END IF;
  IF p_flag_key LIKE 'killswitch.instagram%' OR p_flag_key LIKE 'killswitch.automation%' THEN
    RAISE EXCEPTION 'Instagram automation remains frozen and cannot be changed here.' USING ERRCODE = '42501';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'flags.manage') THEN
    RAISE EXCEPTION 'Feature flag management permission is required.' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('is_enabled',is_enabled,'rollout_percentage',rollout_percentage,'version',version)
    INTO v_before FROM public.feature_flags WHERE key=p_flag_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Feature flag not found.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.feature_flags
     SET is_enabled=p_is_enabled, version=version+1,
         updated_by=p_actor_user_id, updated_at=now()
   WHERE key=p_flag_key;
  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'flags.manage', 'FEATURE_FLAG_CHANGED',
    'feature_flag', p_flag_key, trim(p_reason), v_before,
    jsonb_build_object('is_enabled',p_is_enabled,'version',(v_before->>'version')::integer+1), 'success'
  );
  RETURN jsonb_build_object('ok', true, 'key', p_flag_key, 'is_enabled', p_is_enabled);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_platform_setting(
  p_actor_user_id uuid, p_actor_role_id text, p_key text,
  p_value jsonb, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_before jsonb;
BEGIN
  IF p_key IS NULL OR p_key !~ '^[a-z][a-z0-9_.-]{2,80}$'
     OR p_value IS NULL OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid platform setting.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'settings.manage') THEN
    RAISE EXCEPTION 'Platform settings permission is required.' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object('value',value,'is_public_readable',is_public_readable,'version',version)
    INTO v_before FROM public.platform_settings WHERE key=p_key FOR UPDATE;
  INSERT INTO public.platform_settings (key,value,is_public_readable,version,updated_by,updated_at)
  VALUES (p_key,p_value,false,1,p_actor_user_id,now())
  ON CONFLICT (key) DO UPDATE
    SET value=EXCLUDED.value, is_public_readable=false,
        version=public.platform_settings.version+1,
        updated_by=EXCLUDED.updated_by, updated_at=now();
  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'settings.manage', 'PLATFORM_SETTING_CHANGED',
    'platform_setting', p_key, trim(p_reason), v_before,
    jsonb_build_object('value',p_value), 'success'
  );
  RETURN jsonb_build_object('ok', true, 'key', p_key);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_user_status(
  p_actor_user_id uuid, p_actor_role_id text, p_target_user_id uuid,
  p_account_status text, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_before jsonb;
BEGIN
  IF p_target_user_id IS NULL OR p_target_user_id=p_actor_user_id
     OR p_account_status NOT IN ('active','suspended')
     OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid user status change.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(
    p_actor_user_id, p_actor_role_id,
    CASE WHEN p_account_status='active' THEN 'users.reactivate' ELSE 'users.suspend' END
  ) THEN
    RAISE EXCEPTION 'User status permission is required.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_user_roles WHERE user_id=p_target_user_id AND is_active=true AND revoked_at IS NULL) THEN
    RAISE EXCEPTION 'Administrator identities must be managed through role revocation.' USING ERRCODE = '23514';
  END IF;
  SELECT jsonb_build_object('account_status',account_status,'suspended_reason',suspended_reason)
    INTO v_before FROM public.user_profiles WHERE id=p_target_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'User not found.' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.user_profiles
     SET account_status=p_account_status,
         suspended_reason=CASE WHEN p_account_status='suspended' THEN trim(p_reason) ELSE NULL END,
         updated_at=now()
   WHERE id=p_target_user_id;
  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id,
    CASE WHEN p_account_status='active' THEN 'users.reactivate' ELSE 'users.suspend' END,
    'USER_STATUS_CHANGED', 'user', p_target_user_id::text, trim(p_reason), v_before,
    jsonb_build_object('account_status',p_account_status), 'success'
  );
  RETURN jsonb_build_object('ok', true, 'user_id', p_target_user_id, 'account_status', p_account_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reserve_refund(
  p_actor_user_id uuid, p_actor_role_id text, p_payment_id uuid,
  p_amount_minor integer, p_idempotency_key text, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_payment public.payments%ROWTYPE; v_refund_id uuid; v_reserved integer;
BEGIN
  IF p_payment_id IS NULL OR p_amount_minor IS NULL OR p_amount_minor < 1
     OR p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9:_-]{16,128}$'
     OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid refund reservation.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'billing.refund') THEN
    RAISE EXCEPTION 'Refund permission is required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_payment FROM public.payments WHERE id=p_payment_id FOR UPDATE;
  IF NOT FOUND OR v_payment.status NOT IN ('captured','partially_refunded') THEN
    RAISE EXCEPTION 'Captured payment was not found.' USING ERRCODE = 'P0002';
  END IF;
  SELECT COALESCE(sum(amount_minor),0)::integer INTO v_reserved
    FROM public.refund_events WHERE payment_id=v_payment.id AND status IN ('confirmed','provider_pending');
  IF v_reserved + p_amount_minor > v_payment.amount_minor THEN
    RAISE EXCEPTION 'Requested refund exceeds the remaining captured amount.' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.refund_events (
    payment_id, workspace_id, provider, idempotency_key, amount_minor,
    reason, initiated_by, status
  ) VALUES (
    v_payment.id, v_payment.workspace_id, v_payment.provider, p_idempotency_key,
    p_amount_minor, trim(p_reason), p_actor_user_id, 'provider_pending'
  ) RETURNING id INTO v_refund_id;
  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    provider_reference, reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id,p_actor_role_id,'billing.refund','ADMIN_REFUND_INITIATED','payment',v_payment.id::text,
    v_payment.provider_payment_id,trim(p_reason),
    jsonb_build_object('status',v_payment.status,'refunded_amount_minor',v_payment.refunded_amount_minor),
    jsonb_build_object('refund_id',v_refund_id,'amount_minor',p_amount_minor), 'provider_pending'
  );
  RETURN jsonb_build_object('ok',true,'refund_event_id',v_refund_id,'provider_payment_id',v_payment.provider_payment_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_bind_refund_provider_id(
  p_actor_user_id uuid, p_actor_role_id text, p_refund_event_id uuid, p_provider_refund_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_refund public.refund_events%ROWTYPE;
BEGIN
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'billing.refund') THEN
    RAISE EXCEPTION 'Refund permission is required.' USING ERRCODE = '42501';
  END IF;
  IF p_provider_refund_id IS NULL OR length(p_provider_refund_id)>128 THEN
    RAISE EXCEPTION 'Invalid provider refund reference.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_refund FROM public.refund_events WHERE id=p_refund_event_id FOR UPDATE;
  IF NOT FOUND OR v_refund.initiated_by IS DISTINCT FROM p_actor_user_id OR v_refund.status<>'provider_pending' THEN
    RAISE EXCEPTION 'Refund reservation is unavailable.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.refund_events SET provider_refund_id=p_provider_refund_id
   WHERE id=v_refund.id;
  INSERT INTO public.admin_audit_logs (
    actor_user_id,actor_role,permission_used,action,target_type,target_id,
    provider_reference,reason,after_summary,result_status
  ) VALUES (
    p_actor_user_id,p_actor_role_id,'billing.refund','ADMIN_REFUND_SENT_TO_PROVIDER','refund',v_refund.id::text,
    p_provider_refund_id,'Razorpay accepted the refund request.',
    jsonb_build_object('status','provider_pending'), 'provider_pending'
  );
  RETURN jsonb_build_object('ok',true,'refund_event_id',v_refund.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_fail_refund_reservation(
  p_actor_user_id uuid, p_actor_role_id text, p_refund_event_id uuid, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE v_refund public.refund_events%ROWTYPE;
BEGIN
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'billing.refund') THEN
    RAISE EXCEPTION 'Refund permission is required.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_refund FROM public.refund_events WHERE id=p_refund_event_id FOR UPDATE;
  IF NOT FOUND OR v_refund.initiated_by IS DISTINCT FROM p_actor_user_id
     OR v_refund.provider_refund_id IS NOT NULL OR v_refund.status<>'provider_pending' THEN
    RAISE EXCEPTION 'Refund reservation cannot be marked failed.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.refund_events SET status='failed' WHERE id=v_refund.id;
  INSERT INTO public.admin_audit_logs (
    actor_user_id,actor_role,permission_used,action,target_type,target_id,
    reason,before_summary,after_summary,result_status
  ) VALUES (
    p_actor_user_id,p_actor_role_id,'billing.refund','ADMIN_REFUND_REQUEST_FAILED','refund',v_refund.id::text,
    left(trim(COALESCE(p_reason,'Provider rejected refund request.')),500),
    jsonb_build_object('status','provider_pending'),jsonb_build_object('status','failed'),'failed'
  );
  RETURN jsonb_build_object('ok',true,'refund_event_id',v_refund.id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_manage_role(uuid,text,uuid,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_workspace_status(uuid,text,uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_moderate_bio_profile(uuid,text,uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_feature_flag(uuid,text,text,boolean,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_platform_setting(uuid,text,text,jsonb,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_set_user_status(uuid,text,uuid,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_reserve_refund(uuid,text,uuid,integer,text,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_bind_refund_provider_id(uuid,text,uuid,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_fail_refund_reservation(uuid,text,uuid,text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.admin_manage_role(uuid,text,uuid,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_workspace_status(uuid,text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_moderate_bio_profile(uuid,text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_feature_flag(uuid,text,text,boolean,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_platform_setting(uuid,text,text,jsonb,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_user_status(uuid,text,uuid,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_reserve_refund(uuid,text,uuid,integer,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_bind_refund_provider_id(uuid,text,uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_fail_refund_reservation(uuid,text,uuid,text) TO service_role;

COMMIT;
