BEGIN;

-- Create a promotion, one hashed coupon code and the audit row atomically.
CREATE OR REPLACE FUNCTION public.admin_create_coupon_campaign(
  p_actor_user_id uuid,
  p_actor_role_id text,
  p_name text,
  p_description text,
  p_discount_type text,
  p_discount_value integer,
  p_scope_type text,
  p_max_redemptions integer,
  p_expires_at timestamptz,
  p_code_hash text,
  p_code_preview text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE
  v_promotion_id uuid;
  v_batch_id uuid;
  v_code_id uuid;
BEGIN
  IF NOT private_integrations.admin_actor_has_permission(
    p_actor_user_id, p_actor_role_id, 'promotions.manage'
  ) THEN
    RAISE EXCEPTION 'Promotion management permission is required.' USING ERRCODE = '42501';
  END IF;
  IF p_name IS NULL OR char_length(trim(p_name)) NOT BETWEEN 1 AND 120
     OR p_discount_type NOT IN ('percentage', 'fixed_amount')
     OR p_discount_value IS NULL OR p_discount_value < 1
     OR (p_discount_type = 'percentage' AND p_discount_value > 10000)
     OR p_scope_type NOT IN ('any', 'bio_only', 'bundle_only')
     OR p_max_redemptions IS NULL OR p_max_redemptions NOT BETWEEN 1 AND 100000
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '10 years'
     OR p_code_hash IS NULL OR p_code_hash !~ '^[a-f0-9]{64}$'
     OR p_code_preview IS NULL OR char_length(p_code_preview) > 32
     OR p_reason IS NULL OR char_length(trim(p_reason)) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'Invalid promotion campaign data.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.promotions (
    name, description, discount_type, discount_value, currency, scope_type,
    max_redemptions_total, max_redemptions_per_workspace, starts_at, expires_at,
    is_active, created_by
  ) VALUES (
    trim(p_name), NULLIF(trim(COALESCE(p_description, '')), ''),
    p_discount_type::public.coupon_discount_type, p_discount_value, 'INR',
    p_scope_type::public.coupon_scope_type, p_max_redemptions, 1, now(), p_expires_at,
    true, p_actor_user_id
  ) RETURNING id INTO v_promotion_id;

  INSERT INTO public.coupon_code_batches (
    promotion_id, batch_name, code_prefix, quantity, max_uses_per_code,
    status, created_by
  ) VALUES (
    v_promotion_id, left(trim(p_name) || ' code', 120), 'MANUAL', 1,
    p_max_redemptions, 'completed', p_actor_user_id
  ) RETURNING id INTO v_batch_id;

  INSERT INTO public.coupon_codes (
    promotion_id, batch_id, hash_key_version, code_hash, code_masked_preview,
    is_public_master_code, max_redemptions, is_active, expires_at
  ) VALUES (
    v_promotion_id, v_batch_id, 1, p_code_hash, p_code_preview,
    true, p_max_redemptions, true, p_expires_at
  ) RETURNING id INTO v_code_id;

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'promotions.manage', 'PROMOTION_CREATED',
    'promotion', v_promotion_id::text, trim(p_reason),
    jsonb_build_object(
      'promotion_id', v_promotion_id,
      'coupon_code_id', v_code_id,
      'code_preview', p_code_preview,
      'discount_type', p_discount_type,
      'discount_value', p_discount_value,
      'scope_type', p_scope_type,
      'max_redemptions', p_max_redemptions,
      'expires_at', p_expires_at
    ), 'success'
  );

  RETURN jsonb_build_object('ok', true, 'promotion_id', v_promotion_id, 'coupon_code_id', v_code_id);
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_coupon_campaign(uuid,text,text,text,text,integer,text,integer,timestamptz,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_create_coupon_campaign(uuid,text,text,text,text,integer,text,integer,timestamptz,text,text,text) TO service_role;

-- Preserve the public-read setting on existing public settings and keep the frozen
-- Instagram dispatch control outside this admin operation.
CREATE OR REPLACE FUNCTION public.admin_set_platform_setting(
  p_actor_user_id uuid, p_actor_role_id text, p_key text,
  p_value jsonb, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE
  v_before jsonb;
  v_is_public_readable boolean := false;
BEGIN
  IF p_key IS NULL OR p_key !~ '^[a-z][a-z0-9_.-]{2,80}$'
     OR p_value IS NULL OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'Invalid platform setting.' USING ERRCODE = '22023';
  END IF;
  IF p_key = 'global_instagram_dispatch_enabled' THEN
    RAISE EXCEPTION 'Instagram automation remains frozen and cannot be changed here.' USING ERRCODE = '42501';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id, p_actor_role_id, 'settings.manage') THEN
    RAISE EXCEPTION 'Platform settings permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object('value', value, 'is_public_readable', is_public_readable, 'version', version),
         COALESCE(is_public_readable, false)
    INTO v_before, v_is_public_readable
    FROM public.platform_settings WHERE key = p_key FOR UPDATE;

  INSERT INTO public.platform_settings (key, value, is_public_readable, version, updated_by, updated_at)
  VALUES (p_key, p_value, v_is_public_readable, 1, p_actor_user_id, now())
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        version = public.platform_settings.version + 1,
        updated_by = EXCLUDED.updated_by,
        updated_at = now();

  INSERT INTO public.admin_audit_logs (
    actor_user_id, actor_role, permission_used, action, target_type, target_id,
    reason, before_summary, after_summary, result_status
  ) VALUES (
    p_actor_user_id, p_actor_role_id, 'settings.manage', 'PLATFORM_SETTING_CHANGED',
    'platform_setting', p_key, trim(p_reason), v_before,
    jsonb_build_object('value', p_value, 'is_public_readable', v_is_public_readable), 'success'
  );
  RETURN jsonb_build_object('ok', true, 'key', p_key);
END;
$$;

-- Return observed counts only; do not expose queue payloads or error messages.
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
BEGIN
  IF NOT private_integrations.admin_actor_has_permission(
    p_actor_user_id, p_actor_role_id, 'system.health.read'
  ) THEN
    RAISE EXCEPTION 'System health permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'observed_at', now(),
    'queues', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'queue_name', q.queue_name,
        'total', q.total,
        'pending', q.pending,
        'failed', q.failed,
        'expired_leases', q.expired_leases,
        'oldest_unfinished_at', q.oldest_unfinished_at
      ) ORDER BY q.queue_name)
      FROM (
        SELECT queue_name,
               count(*)::integer AS total,
               count(*) FILTER (WHERE status IN ('pending', 'queued'))::integer AS pending,
               count(*) FILTER (WHERE status = 'failed')::integer AS failed,
               count(*) FILTER (WHERE lease_expires_at < now() AND status NOT IN ('completed', 'failed'))::integer AS expired_leases,
               min(created_at) FILTER (WHERE status NOT IN ('completed', 'failed')) AS oldest_unfinished_at
          FROM private_integrations.job_queue
         GROUP BY queue_name
      ) q
    ), '[]'::jsonb),
    'provider_events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('processing_status', e.processing_status, 'count', e.count) ORDER BY e.processing_status)
        FROM (SELECT processing_status, count(*)::integer AS count FROM public.provider_events GROUP BY processing_status) e
    ), '[]'::jsonb),
    'payments', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('status', p.status, 'count', p.count) ORDER BY p.status)
        FROM (SELECT status, count(*)::integer AS count FROM public.payments GROUP BY status) p
    ), '[]'::jsonb),
    'refunds', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('status', r.status, 'count', r.count) ORDER BY r.status)
        FROM (SELECT status, count(*)::integer AS count FROM public.refund_events GROUP BY status) r
    ), '[]'::jsonb),
    'security_last_24h', jsonb_build_object(
      'event_count', (SELECT count(*)::integer FROM public.security_events WHERE created_at >= now() - interval '24 hours'),
      'high_severity_count', (SELECT count(*)::integer FROM public.security_events WHERE created_at >= now() - interval '24 hours' AND severity IN ('high', 'critical'))
    )
  ) INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_health_snapshot(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_health_snapshot(uuid,text) TO service_role;

COMMIT;
