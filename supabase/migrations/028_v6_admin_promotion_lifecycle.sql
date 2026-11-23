BEGIN;

CREATE OR REPLACE FUNCTION public.admin_set_promotion_status(
  p_actor_user_id uuid,
  p_actor_role_id text,
  p_promotion_id uuid,
  p_is_active boolean,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_starts_at timestamptz;
  v_expires_at timestamptz;
  v_changed_codes integer;
BEGIN
  IF p_promotion_id IS NULL OR p_is_active IS NULL
     OR p_reason IS NULL OR char_length(trim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'Invalid promotion status change.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'promotions.manage') THEN
    RAISE EXCEPTION 'Promotion management permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
           'is_active', is_active,
           'reserved_or_redeemed_total', reserved_or_redeemed_total,
           'starts_at', starts_at,
           'expires_at', expires_at
         ), starts_at, expires_at
    INTO v_before, v_starts_at, v_expires_at
    FROM public.promotions WHERE id=p_promotion_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Promotion was not found.' USING ERRCODE = 'P0002';
  END IF;
  IF p_is_active AND (v_expires_at <= now() OR v_starts_at > now()) THEN
    RAISE EXCEPTION 'An expired or not-yet-started promotion cannot be enabled.' USING ERRCODE = '22023';
  END IF;

  UPDATE public.promotions
     SET is_active=p_is_active, updated_at=now()
   WHERE id=p_promotion_id;
  UPDATE public.coupon_codes
     SET is_active=p_is_active
   WHERE promotion_id=p_promotion_id;
  GET DIAGNOSTICS v_changed_codes = ROW_COUNT;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id,p_actor_role_id,'promotions.manage','PROMOTION_STATUS_CHANGED',
    'promotion',p_promotion_id::text,trim(p_reason),v_before,
    jsonb_build_object('is_active',p_is_active,'codes_updated',v_changed_codes),'success'
  );
  RETURN jsonb_build_object('ok',true,'promotion_id',p_promotion_id,'is_active',p_is_active,'codes_updated',v_changed_codes);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_promotion_status(uuid,text,uuid,boolean,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_promotion_status(uuid,text,uuid,boolean,text) TO service_role;

COMMIT;
