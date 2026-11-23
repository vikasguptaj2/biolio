BEGIN;

CREATE OR REPLACE FUNCTION public.admin_reserve_refund(
  p_actor_user_id uuid, p_actor_role_id text, p_payment_id uuid,
  p_amount_minor integer, p_idempotency_key text, p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, private_integrations, pg_temp
AS $$
DECLARE
  v_payment public.payments%ROWTYPE;
  v_refund public.refund_events%ROWTYPE;
  v_refund_id uuid;
  v_reserved integer;
BEGIN
  IF p_payment_id IS NULL OR p_amount_minor IS NULL OR p_amount_minor < 1
     OR p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9:_-]{16,128}$'
     OR p_reason IS NULL OR char_length(trim(p_reason)) < 5 OR char_length(trim(p_reason)) > 500 THEN
    RAISE EXCEPTION 'Invalid refund reservation.' USING ERRCODE = '22023';
  END IF;
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'billing.refund') THEN
    RAISE EXCEPTION 'Refund permission is required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_payment FROM public.payments WHERE id=p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment was not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_payment.provider <> 'razorpay' THEN
    RAISE EXCEPTION 'Refund initiation is only configured for Razorpay payments.' USING ERRCODE = '0A000';
  END IF;

  -- Locking the payment serializes requests for the same payment. Reusing the same
  -- key and identical payload returns the original reservation for safe retries.
  SELECT * INTO v_refund FROM public.refund_events WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF v_refund.payment_id IS DISTINCT FROM p_payment_id
       OR v_refund.amount_minor IS DISTINCT FROM p_amount_minor
       OR v_refund.reason IS DISTINCT FROM trim(p_reason)
       OR v_refund.initiated_by IS DISTINCT FROM p_actor_user_id THEN
      RAISE EXCEPTION 'Refund idempotency key was reused with different request data.' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'ok',true,'existing',true,'refund_event_id',v_refund.id,
      'provider_payment_id',v_payment.provider_payment_id,
      'provider_refund_id',v_refund.provider_refund_id,'status',v_refund.status
    );
  END IF;

  IF v_payment.status NOT IN ('captured','partially_refunded') THEN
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
  RETURN jsonb_build_object(
    'ok',true,'existing',false,'refund_event_id',v_refund_id,
    'provider_payment_id',v_payment.provider_payment_id,'provider_refund_id',null,'status','provider_pending'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_reserve_refund(uuid,text,uuid,integer,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reserve_refund(uuid,text,uuid,integer,text,text) TO service_role;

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
  v_can_read_queues boolean := private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'queues.read');
  v_can_read_webhooks boolean := private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'webhooks.read');
  v_can_read_billing boolean := private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'billing.read');
  v_can_read_audit boolean := private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'audit.read');
BEGIN
  IF NOT private_integrations.admin_actor_has_permission(p_actor_user_id,p_actor_role_id,'system.health.read') THEN
    RAISE EXCEPTION 'System health permission is required.' USING ERRCODE = '42501';
  END IF;

  IF v_can_read_queues THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'queue_name', q.queue_name, 'total', q.total, 'pending', q.pending,
      'failed', q.failed, 'expired_leases', q.expired_leases,
      'oldest_unfinished_at', q.oldest_unfinished_at
    ) ORDER BY q.queue_name), '[]'::jsonb)
      INTO v_queues
      FROM (
        SELECT queue_name,
               count(*)::integer AS total,
               count(*) FILTER (WHERE status NOT IN ('completed','failed'))::integer AS pending,
               count(*) FILTER (WHERE status = 'failed')::integer AS failed,
               count(*) FILTER (WHERE lease_expires_at < now() AND status NOT IN ('completed','failed'))::integer AS expired_leases,
               min(created_at) FILTER (WHERE status NOT IN ('completed','failed')) AS oldest_unfinished_at
          FROM private_integrations.job_queue GROUP BY queue_name
      ) q;
  END IF;

  IF v_can_read_webhooks THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('processing_status', e.processing_status, 'count', e.count) ORDER BY e.processing_status), '[]'::jsonb)
      INTO v_provider_events
      FROM (SELECT processing_status, count(*)::integer AS count FROM public.provider_events GROUP BY processing_status) e;
  END IF;
  IF v_can_read_billing THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('status', p.status, 'count', p.count) ORDER BY p.status), '[]'::jsonb)
      INTO v_payments FROM (SELECT status, count(*)::integer AS count FROM public.payments GROUP BY status) p;
    SELECT COALESCE(jsonb_agg(jsonb_build_object('status', r.status, 'count', r.count) ORDER BY r.status), '[]'::jsonb)
      INTO v_refunds FROM (SELECT status, count(*)::integer AS count FROM public.refund_events GROUP BY status) r;
  END IF;
  IF v_can_read_audit THEN
    SELECT jsonb_build_object(
      'event_count', count(*)::integer,
      'high_severity_count', count(*) FILTER (WHERE severity IN ('high','critical'))::integer
    ) INTO v_security FROM public.security_events WHERE created_at >= now() - interval '24 hours';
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

REVOKE ALL ON FUNCTION public.admin_get_health_snapshot(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_health_snapshot(uuid,text) TO service_role;

COMMIT;
