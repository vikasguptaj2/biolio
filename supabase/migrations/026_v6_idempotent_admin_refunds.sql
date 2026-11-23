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
    RAISE EXCEPTION 'Captured payment was not found.' USING ERRCODE = 'P0002';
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

COMMIT;
