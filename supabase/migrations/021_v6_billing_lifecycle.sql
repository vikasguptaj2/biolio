BEGIN;

-- Freeze the checkout payload against idempotency-key reuse and issue durable
-- payment receipt numbers only after Razorpay confirms capture.
ALTER TABLE public.checkout_sessions
  ADD COLUMN IF NOT EXISTS request_fingerprint text;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS receipt_number text;

CREATE SEQUENCE IF NOT EXISTS public.payment_receipt_number_seq;

WITH missing_receipts AS (
  SELECT id, created_at,
         row_number() OVER (ORDER BY created_at, id) AS ordinal
    FROM public.payments
   WHERE receipt_number IS NULL
)
UPDATE public.payments p
   SET receipt_number = 'BIO-' || to_char(m.created_at, 'YYYY') || '-' ||
       lpad(nextval('public.payment_receipt_number_seq')::text, 6, '0')
  FROM missing_receipts m
 WHERE p.id = m.id;

CREATE UNIQUE INDEX IF NOT EXISTS payments_receipt_number_key
  ON public.payments (receipt_number)
  WHERE receipt_number IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_subscriptions_current_period
  ON public.subscriptions (workspace_id, module, current_period_start, current_period_end)
  WHERE status IN ('active', 'trialing', 'past_due');

-- Entitlements are projected only from a currently effective prepaid period.
-- Future one-time purchases can be queued without replacing access early.
CREATE OR REPLACE FUNCTION public.project_workspace_entitlements(p_workspace_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub record;
  v_plan record;
  v_bio_state text := 'starter';
  v_ig_state text := 'starter';
  v_bio_tier public.plan_tier := 'free';
  v_ig_tier public.plan_tier := 'free';
  v_ent jsonb := '{}'::jsonb;
BEGIN
  IF p_workspace_id IS NULL THEN
    RAISE EXCEPTION 'Workspace is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_sub
    FROM public.subscriptions
   WHERE workspace_id = p_workspace_id
     AND status IN ('active', 'trialing')
     AND current_period_start <= now()
     AND current_period_end > now()
   ORDER BY current_period_start DESC, created_at DESC
   LIMIT 1;

  IF FOUND THEN
    SELECT * INTO v_plan
      FROM public.billing_plans
     WHERE id = v_sub.plan_id AND version = v_sub.plan_version
     LIMIT 1;

    IF FOUND THEN
      v_ent := COALESCE(v_plan.entitlements, '{}'::jsonb);
      IF v_plan.module = 'bio' THEN
        v_bio_state := 'active';
        v_bio_tier := v_plan.tier;
        v_ig_state := 'locked';
        v_ig_tier := 'free';
      ELSIF v_plan.module = 'instagram_automation' THEN
        v_ig_state := 'active';
        v_ig_tier := v_plan.tier;
        v_bio_state := 'locked';
        v_bio_tier := 'free';
      ELSIF v_plan.module = 'bundle' THEN
        v_bio_state := 'active';
        v_ig_state := 'active';
        v_bio_tier := v_plan.tier;
        v_ig_tier := v_plan.tier;
      END IF;
    END IF;
  ELSE
    SELECT * INTO v_plan
      FROM public.billing_plans
     WHERE id = 'free_default'
     LIMIT 1;
    v_ent := COALESCE(v_plan.entitlements, '{}'::jsonb);
  END IF;

  INSERT INTO public.workspace_entitlements (
    workspace_id, bio_tier, ig_tier,
    bio_max_links, bio_max_gallery_items, bio_max_blog_posts,
    bio_custom_themes, bio_remove_branding, bio_export_analytics,
    bio_analytics_retention_days, automation_max_active_rules,
    automation_monthly_action_quota, automation_public_replies_enabled,
    automation_attribution_enabled, automation_log_retention_days,
    bio_state, ig_state, projection_version, updated_at
  ) VALUES (
    p_workspace_id, v_bio_tier, v_ig_tier,
    (v_ent->>'bio.max_links')::integer,
    (v_ent->>'bio.max_gallery_items')::integer,
    (v_ent->>'bio.max_blog_posts')::integer,
    COALESCE((v_ent->>'bio.custom_themes')::boolean, false),
    COALESCE((v_ent->>'bio.remove_branding')::boolean, false),
    COALESCE((v_ent->>'bio.export_analytics')::boolean, false),
    COALESCE((v_ent->>'bio.analytics_retention_days')::integer, 7),
    (v_ent->>'ig.max_active_rules')::integer,
    COALESCE((v_ent->>'ig.monthly_action_quota')::integer, 100),
    COALESCE((v_ent->>'ig.public_replies')::boolean, false),
    COALESCE((v_ent->>'ig.attribution')::boolean, false),
    COALESCE((v_ent->>'ig.log_retention_days')::integer, 7),
    v_bio_state, v_ig_state, 1, now()
  )
  ON CONFLICT (workspace_id) DO UPDATE SET
    bio_tier = EXCLUDED.bio_tier,
    ig_tier = EXCLUDED.ig_tier,
    bio_max_links = EXCLUDED.bio_max_links,
    bio_max_gallery_items = EXCLUDED.bio_max_gallery_items,
    bio_max_blog_posts = EXCLUDED.bio_max_blog_posts,
    bio_custom_themes = EXCLUDED.bio_custom_themes,
    bio_remove_branding = EXCLUDED.bio_remove_branding,
    bio_export_analytics = EXCLUDED.bio_export_analytics,
    bio_analytics_retention_days = EXCLUDED.bio_analytics_retention_days,
    automation_max_active_rules = EXCLUDED.automation_max_active_rules,
    automation_monthly_action_quota = EXCLUDED.automation_monthly_action_quota,
    automation_public_replies_enabled = EXCLUDED.automation_public_replies_enabled,
    automation_attribution_enabled = EXCLUDED.automation_attribution_enabled,
    automation_log_retention_days = EXCLUDED.automation_log_retention_days,
    bio_state = EXCLUDED.bio_state,
    ig_state = EXCLUDED.ig_state,
    projection_version = public.workspace_entitlements.projection_version + 1,
    updated_at = now();

  RETURN jsonb_build_object(
    'workspace_id', p_workspace_id,
    'bio_state', v_bio_state, 'ig_state', v_ig_state,
    'bio_tier', v_bio_tier, 'ig_tier', v_ig_tier
  );
END;
$$;

-- Verify and project a captured payment atomically. The provider order ID is
-- checked in SQL against the locked checkout; an old plan version remains
-- fulfillable after it is removed from sale.
CREATE FUNCTION public.process_razorpay_payment(
  p_checkout_session_id uuid,
  p_payment_id text,
  p_amount_minor integer,
  p_currency text,
  p_provider_event_row_id uuid,
  p_order_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session public.checkout_sessions%ROWTYPE;
  v_plan public.billing_plans%ROWTYPE;
  v_redemption public.coupon_redemptions%ROWTYPE;
  v_event public.provider_events%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_subscription_id uuid;
  v_base_minor integer;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_receipt_number text;
BEGIN
  IF p_checkout_session_id IS NULL OR p_provider_event_row_id IS NULL
     OR p_payment_id IS NULL OR length(p_payment_id) > 128
     OR p_order_id IS NULL OR length(p_order_id) > 128
     OR p_amount_minor IS NULL OR p_amount_minor < 1
     OR p_currency IS NULL OR length(p_currency) <> 3 THEN
    RAISE EXCEPTION 'Invalid payment arguments.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_event FROM public.provider_events
   WHERE id = p_provider_event_row_id AND provider = 'razorpay'
   FOR UPDATE;
  IF NOT FOUND OR NOT (
    v_event.signature_verified
    OR (v_event.event_type = 'reconciliation.payment_captured'
        AND v_event.redacted_summary->>'source' = 'razorpay_api')
  ) THEN
    RAISE EXCEPTION 'Payment source is not verified.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session FROM public.checkout_sessions
   WHERE id = p_checkout_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Checkout session not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_session.status = 'completed'
     AND v_session.razorpay_payment_id = p_payment_id THEN
    SELECT id INTO v_subscription_id FROM public.subscriptions
     WHERE provider = 'razorpay' AND provider_subscription_id = p_payment_id
     LIMIT 1;
    v_receipt_number := 'BIO-' || to_char(now(), 'YYYY') || '-' ||
      lpad(nextval('public.payment_receipt_number_seq')::text, 6, '0');
    INSERT INTO public.payments (
      workspace_id, subscription_id, provider, provider_payment_id,
      provider_order_id, currency, amount_minor, refunded_amount_minor,
      status, receipt_number, updated_at
    ) VALUES (
      v_session.workspace_id, v_subscription_id, 'razorpay', p_payment_id,
      p_order_id, upper(p_currency), p_amount_minor, 0,
      'captured', v_receipt_number, now()
    ) ON CONFLICT (provider, provider_payment_id) DO NOTHING;
    SELECT * INTO v_payment FROM public.payments
     WHERE provider = 'razorpay' AND provider_payment_id = p_payment_id;
    IF v_payment.workspace_id IS DISTINCT FROM v_session.workspace_id
       OR v_payment.provider_order_id IS DISTINCT FROM p_order_id
       OR v_payment.amount_minor <> p_amount_minor
       OR upper(v_payment.currency) <> upper(p_currency) THEN
      RAISE EXCEPTION 'Payment ledger conflicts with the checkout.' USING ERRCODE = '23505';
    END IF;
    UPDATE public.provider_events
       SET processing_status = 'processed', processed_at = now(), workspace_id = v_session.workspace_id
     WHERE id = p_provider_event_row_id;
    RETURN jsonb_build_object('ok', true, 'duplicate', true);
  END IF;

  IF v_session.status NOT IN ('pending', 'expired', 'failed')
     OR v_session.amount_minor <> p_amount_minor
     OR upper(v_session.currency) <> upper(p_currency)
     OR (v_session.razorpay_order_id IS NOT NULL AND v_session.razorpay_order_id <> p_order_id) THEN
    RAISE EXCEPTION 'Payment does not match the checkout.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_plan FROM public.billing_plans
   WHERE id = v_session.plan_id AND version = v_session.plan_version;
  IF NOT FOUND OR v_plan.module <> 'bio' THEN
    RAISE EXCEPTION 'Purchased plan version is unavailable.' USING ERRCODE = 'P0002';
  END IF;

  v_base_minor := CASE v_session.billing_interval
    WHEN 'annual' THEN v_plan.price_annual_minor
    ELSE v_plan.price_monthly_minor
  END;
  IF v_base_minor IS NULL OR v_session.amount_minor > v_base_minor THEN
    RAISE EXCEPTION 'Payment exceeds the purchased plan price.' USING ERRCODE = '22023';
  END IF;

  IF v_session.coupon_redemption_id IS NULL THEN
    IF v_session.amount_minor <> v_base_minor THEN
      RAISE EXCEPTION 'Checkout price does not match the catalog.' USING ERRCODE = '22023';
    END IF;
  ELSE
    SELECT * INTO v_redemption FROM public.coupon_redemptions
     WHERE id = v_session.coupon_redemption_id FOR UPDATE;
    IF NOT FOUND OR v_redemption.workspace_id IS DISTINCT FROM v_session.workspace_id
       OR v_redemption.plan_id <> v_session.plan_id
       OR v_redemption.plan_version <> v_session.plan_version
       OR v_redemption.final_minor <> v_session.amount_minor THEN
      RAISE EXCEPTION 'Coupon reservation does not match the checkout.' USING ERRCODE = '22023';
    END IF;
  END IF;

  PERFORM 1 FROM public.workspaces WHERE id = v_session.workspace_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Checkout workspace no longer exists.' USING ERRCODE = 'P0002';
  END IF;

  SELECT max(current_period_end) INTO v_period_start
    FROM public.subscriptions
   WHERE workspace_id = v_session.workspace_id AND module = 'bio'
     AND status IN ('active', 'trialing') AND current_period_end > now();
  v_period_start := GREATEST(COALESCE(v_period_start, now()), now());
  v_period_end := CASE v_session.billing_interval
    WHEN 'annual' THEN v_period_start + interval '1 year'
    ELSE v_period_start + interval '1 month'
  END;

  INSERT INTO public.subscriptions (
    workspace_id, plan_id, plan_version, module, billing_interval,
    currency, base_amount_minor, discount_amount_minor, final_amount_minor,
    status, provider, provider_subscription_id,
    current_period_start, current_period_end, updated_at
  ) VALUES (
    v_session.workspace_id, v_session.plan_id, v_session.plan_version,
    v_plan.module, v_session.billing_interval, upper(v_session.currency),
    v_base_minor, v_base_minor - p_amount_minor, p_amount_minor,
    'active', 'razorpay', NULL, v_period_start, v_period_end, now()
  ) RETURNING id INTO v_subscription_id;

  v_receipt_number := 'BIO-' || to_char(now(), 'YYYY') || '-' ||
    lpad(nextval('public.payment_receipt_number_seq')::text, 6, '0');
  SELECT * INTO v_payment FROM public.payments
   WHERE provider = 'razorpay' AND provider_payment_id = p_payment_id
   FOR UPDATE;
  IF FOUND THEN
    IF v_payment.workspace_id IS DISTINCT FROM v_session.workspace_id
       OR v_payment.provider_order_id IS DISTINCT FROM p_order_id
       OR v_payment.amount_minor <> p_amount_minor
       OR upper(v_payment.currency) <> upper(p_currency) THEN
      RAISE EXCEPTION 'Payment ID is already linked to another transaction.' USING ERRCODE = '23505';
    END IF;
    UPDATE public.payments SET subscription_id = v_subscription_id,
      status = 'captured', refunded_amount_minor = 0,
      receipt_number = COALESCE(receipt_number, v_receipt_number), updated_at = now()
     WHERE id = v_payment.id;
  ELSE
    INSERT INTO public.payments (
      workspace_id, subscription_id, provider, provider_payment_id,
      provider_order_id, currency, amount_minor, refunded_amount_minor,
      status, receipt_number, updated_at
    ) VALUES (
      v_session.workspace_id, v_subscription_id, 'razorpay', p_payment_id,
      p_order_id, upper(p_currency), p_amount_minor, 0,
      'captured', v_receipt_number, now()
    );
  END IF;

  UPDATE public.checkout_sessions
     SET status = 'completed', razorpay_order_id = p_order_id,
         razorpay_payment_id = p_payment_id, completed_at = now()
   WHERE id = v_session.id;

  IF v_session.coupon_redemption_id IS NOT NULL THEN
    IF v_redemption.status = 'reserved' THEN
      IF NOT public.confirm_coupon_redemption(v_redemption.id, v_subscription_id) THEN
        RAISE EXCEPTION 'Coupon reservation could not be confirmed.' USING ERRCODE = '23514';
      END IF;
    ELSIF v_redemption.status IN ('released', 'expired') THEN
      -- Money has already been captured at the previously reserved discounted
      -- amount. Restore the historical redemption even if the slot was reused.
      UPDATE public.coupon_codes
         SET reserved_or_redeemed_count = reserved_or_redeemed_count + 1
       WHERE id = v_redemption.coupon_code_id;
      UPDATE public.promotions
         SET reserved_or_redeemed_total = reserved_or_redeemed_total + 1, updated_at = now()
       WHERE id = v_redemption.promotion_id;
      UPDATE public.coupon_redemptions
         SET status = 'confirmed', subscription_id = v_subscription_id, confirmed_at = now()
       WHERE id = v_redemption.id;
    ELSIF v_redemption.status = 'confirmed'
       AND v_redemption.subscription_id IS DISTINCT FROM v_subscription_id THEN
      RAISE EXCEPTION 'Coupon has already been confirmed for another subscription.' USING ERRCODE = '23505';
    END IF;
  END IF;

  PERFORM public.project_workspace_entitlements(v_session.workspace_id);
  UPDATE public.provider_events
     SET processing_status = 'processed', processed_at = now(), workspace_id = v_session.workspace_id
   WHERE id = p_provider_event_row_id;

  RETURN jsonb_build_object(
    'ok', true, 'subscription_id', v_subscription_id,
    'current_period_start', v_period_start, 'current_period_end', v_period_end
  );
END;
$$;

-- Payment failure is an attempt, not a failed checkout. Razorpay may send a
-- payment.failed event and then a captured event for the same order/payment.
CREATE OR REPLACE FUNCTION public.record_razorpay_payment_failure(
  p_provider_event_row_id uuid,
  p_order_id text,
  p_payment_id text,
  p_amount_minor integer,
  p_currency text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event public.provider_events%ROWTYPE;
  v_session public.checkout_sessions%ROWTYPE;
  v_payment public.payments%ROWTYPE;
BEGIN
  SELECT * INTO v_event FROM public.provider_events
   WHERE id = p_provider_event_row_id AND provider = 'razorpay'
     AND signature_verified = true FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment event is not verified.' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_session FROM public.checkout_sessions
   WHERE razorpay_order_id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.provider_events SET processing_status='ignored_out_of_order', processed_at=now()
     WHERE id=p_provider_event_row_id;
    RETURN jsonb_build_object('ok', true, 'ignored', true);
  END IF;
  IF p_payment_id IS NULL OR length(p_payment_id) > 128
     OR p_amount_minor IS NULL OR p_amount_minor < 1
     OR p_currency IS NULL OR length(p_currency) <> 3
     OR p_amount_minor <> v_session.amount_minor
     OR upper(p_currency) <> upper(v_session.currency) THEN
    RAISE EXCEPTION 'Failed payment does not match the checkout.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_payment FROM public.payments
   WHERE provider='razorpay' AND provider_payment_id=p_payment_id FOR UPDATE;
  IF FOUND THEN
    IF v_payment.workspace_id IS DISTINCT FROM v_session.workspace_id
       OR v_payment.provider_order_id IS DISTINCT FROM p_order_id
       OR v_payment.amount_minor <> p_amount_minor
       OR upper(v_payment.currency) <> upper(p_currency) THEN
      RAISE EXCEPTION 'Payment ID conflicts with another checkout.' USING ERRCODE = '23505';
    END IF;
    IF v_payment.status IN ('created', 'authorized', 'failed') THEN
      UPDATE public.payments SET status='failed', updated_at=now() WHERE id=v_payment.id;
    END IF;
  ELSE
    INSERT INTO public.payments (
      workspace_id, provider, provider_payment_id, provider_order_id,
      currency, amount_minor, refunded_amount_minor, status
    ) VALUES (
      v_session.workspace_id, 'razorpay', p_payment_id, p_order_id,
      upper(p_currency), p_amount_minor, 0, 'failed'
    );
  END IF;

  UPDATE public.provider_events SET processing_status='processed', processed_at=now(), workspace_id=v_session.workspace_id
   WHERE id=p_provider_event_row_id;
  RETURN jsonb_build_object('ok', true, 'checkout_status', v_session.status);
END;
$$;

-- Refund webhooks are the source of truth for per-refund state and cumulative
-- refunded amount. Partial refunds keep access; a full refund removes it.
CREATE OR REPLACE FUNCTION public.process_razorpay_refund(
  p_provider_event_row_id uuid,
  p_payment_id text,
  p_refund_id text,
  p_refund_amount_minor integer,
  p_refund_status text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_event public.provider_events%ROWTYPE;
  v_payment public.payments%ROWTYPE;
  v_refund public.refund_events%ROWTYPE;
  v_refunded_minor integer;
BEGIN
  IF p_payment_id IS NULL OR p_refund_id IS NULL OR length(p_refund_id) > 128
     OR p_refund_amount_minor IS NULL OR p_refund_amount_minor < 1
     OR p_refund_status NOT IN ('provider_pending', 'confirmed', 'failed') THEN
    RAISE EXCEPTION 'Invalid refund arguments.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_event FROM public.provider_events
   WHERE id=p_provider_event_row_id AND provider='razorpay' AND signature_verified=true
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Refund event is not verified.' USING ERRCODE = '42501'; END IF;

  SELECT * INTO v_payment FROM public.payments
   WHERE provider='razorpay' AND provider_payment_id=p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.provider_events SET processing_status='ignored_out_of_order', processed_at=now()
     WHERE id=p_provider_event_row_id;
    RETURN jsonb_build_object('ok', true, 'ignored', true);
  END IF;
  IF v_payment.status NOT IN ('captured', 'partially_refunded', 'refunded') THEN
    RAISE EXCEPTION 'Refund references a payment that is not captured.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.refund_events (
    payment_id, workspace_id, provider, provider_refund_id, idempotency_key,
    amount_minor, reason, status, confirmed_at
  ) VALUES (
    v_payment.id, v_payment.workspace_id, 'razorpay', p_refund_id,
    'razorpay:' || p_refund_id, p_refund_amount_minor,
    'Razorpay provider refund', p_refund_status,
    CASE WHEN p_refund_status='confirmed' THEN now() ELSE NULL END
  ) ON CONFLICT (provider, provider_refund_id) DO NOTHING;

  SELECT * INTO v_refund FROM public.refund_events
   WHERE provider='razorpay' AND provider_refund_id=p_refund_id FOR UPDATE;
  IF NOT FOUND OR v_refund.payment_id <> v_payment.id
     OR v_refund.amount_minor <> p_refund_amount_minor THEN
    RAISE EXCEPTION 'Refund ID conflicts with another refund.' USING ERRCODE = '23505';
  END IF;

  IF p_refund_status='confirmed' THEN
    UPDATE public.refund_events SET status='confirmed', confirmed_at=COALESCE(confirmed_at, now())
     WHERE id=v_refund.id;
  ELSIF p_refund_status='failed' AND v_refund.status <> 'confirmed' THEN
    UPDATE public.refund_events SET status='failed' WHERE id=v_refund.id;
  ELSIF p_refund_status='provider_pending' AND v_refund.status NOT IN ('confirmed', 'failed') THEN
    UPDATE public.refund_events SET status='provider_pending' WHERE id=v_refund.id;
  END IF;

  SELECT COALESCE(sum(amount_minor), 0)::integer INTO v_refunded_minor
    FROM public.refund_events WHERE payment_id=v_payment.id AND status='confirmed';
  IF v_refunded_minor > v_payment.amount_minor THEN
    RAISE EXCEPTION 'Confirmed refunds exceed captured amount.' USING ERRCODE = '23514';
  END IF;

  UPDATE public.payments SET refunded_amount_minor=v_refunded_minor,
    status=CASE WHEN v_refunded_minor=0 THEN 'captured'
                WHEN v_refunded_minor=v_payment.amount_minor THEN 'refunded'
                ELSE 'partially_refunded' END,
    updated_at=now()
   WHERE id=v_payment.id;

  IF v_refunded_minor = v_payment.amount_minor THEN
    UPDATE public.subscriptions SET status='canceled', cancel_at_period_end=false, updated_at=now()
     WHERE id=v_payment.subscription_id AND status IN ('active', 'trialing', 'past_due');
    IF v_payment.workspace_id IS NOT NULL THEN
      PERFORM public.project_workspace_entitlements(v_payment.workspace_id);
    END IF;
  END IF;

  UPDATE public.provider_events SET processing_status='processed', processed_at=now(), workspace_id=v_payment.workspace_id,
    redacted_summary=redacted_summary || jsonb_build_object('refund_status', p_refund_status)
   WHERE id=p_provider_event_row_id;
  RETURN jsonb_build_object('ok', true, 'refunded_amount_minor', v_refunded_minor,
    'payment_status', CASE WHEN v_refunded_minor=0 THEN 'captured'
      WHEN v_refunded_minor=v_payment.amount_minor THEN 'refunded' ELSE 'partially_refunded' END);
END;
$$;

-- Reconciliation expires abandoned checkout rows and releases a coupon reserve
-- without deleting the audit record. Captures arriving late remain fulfillable.
CREATE OR REPLACE FUNCTION public.expire_stale_checkout(p_checkout_session_id uuid, p_expired_before timestamptz)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_session public.checkout_sessions%ROWTYPE;
  v_released boolean;
BEGIN
  IF p_checkout_session_id IS NULL OR p_expired_before IS NULL OR p_expired_before > now() THEN
    RAISE EXCEPTION 'Invalid checkout expiry request.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_session FROM public.checkout_sessions
   WHERE id=p_checkout_session_id FOR UPDATE;
  IF NOT FOUND OR v_session.status <> 'pending' OR v_session.created_at > p_expired_before THEN
    RETURN jsonb_build_object('ok', true, 'expired', false);
  END IF;
  UPDATE public.checkout_sessions SET status='expired' WHERE id=v_session.id;
  v_released := true;
  IF v_session.coupon_redemption_id IS NOT NULL THEN
    v_released := public.release_coupon_reservation(v_session.coupon_redemption_id);
  END IF;
  RETURN jsonb_build_object('ok', true, 'expired', true, 'coupon_released', v_released);
END;
$$;

-- Expire prepaid Bio terms and immediately re-project only their workspaces.
CREATE OR REPLACE FUNCTION public.expire_due_bio_subscriptions()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_workspace_id uuid;
  v_subscriptions_expired integer := 0;
  v_workspaces uuid[] := ARRAY[]::uuid[];
BEGIN
  WITH expired AS (
    UPDATE public.subscriptions
       SET status='expired', updated_at=now()
     WHERE module='bio' AND status IN ('active', 'trialing', 'past_due')
       AND current_period_end <= now()
     RETURNING workspace_id
  )
  SELECT count(*)::integer, COALESCE(array_agg(DISTINCT workspace_id) FILTER (WHERE workspace_id IS NOT NULL), ARRAY[]::uuid[])
    INTO v_subscriptions_expired, v_workspaces FROM expired;

  FOREACH v_workspace_id IN ARRAY v_workspaces LOOP
    PERFORM public.project_workspace_entitlements(v_workspace_id);
  END LOOP;
  RETURN jsonb_build_object('expired_subscriptions', v_subscriptions_expired, 'workspaces_reprojected', cardinality(v_workspaces));
END;
$$;

-- Cancel is a workspace-authorized opt-out for the current prepaid term. It
-- changes no paid access dates and records the action in the same transaction.
CREATE OR REPLACE FUNCTION public.cancel_bio_prepaid_period(
  p_workspace_id uuid,
  p_subscription_id uuid,
  p_actor_user_id uuid,
  p_actor_role text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sub public.subscriptions%ROWTYPE;
BEGIN
  IF p_workspace_id IS NULL OR p_subscription_id IS NULL OR p_actor_user_id IS NULL
     OR p_actor_role IS NULL OR p_actor_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Invalid cancellation request.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.workspace_members
     WHERE workspace_id=p_workspace_id AND user_id=p_actor_user_id
       AND role=p_actor_role AND role IN ('owner', 'admin') AND status='active'
  ) THEN
    RAISE EXCEPTION 'Workspace administrator membership is not active.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_sub FROM public.subscriptions
   WHERE id=p_subscription_id AND workspace_id=p_workspace_id AND module='bio'
     AND status IN ('active', 'trialing', 'past_due')
     AND current_period_start <= now() AND current_period_end > now()
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Current prepaid Bio period not found.' USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_sub.cancel_at_period_end THEN
    UPDATE public.subscriptions SET cancel_at_period_end=true, updated_at=now() WHERE id=v_sub.id;
    INSERT INTO public.admin_audit_logs (
      actor_user_id, actor_role, action, target_type, target_id, reason,
      before_summary, after_summary, result_status
    ) VALUES (
      p_actor_user_id, p_actor_role, 'subscription.cancel_at_period_end', 'subscription', v_sub.id::text,
      'Creator opted out of future renewal for a prepaid Bio term.',
      jsonb_build_object('status', v_sub.status, 'cancel_at_period_end', v_sub.cancel_at_period_end,
                         'current_period_end', v_sub.current_period_end),
      jsonb_build_object('status', v_sub.status, 'cancel_at_period_end', true,
                         'current_period_end', v_sub.current_period_end),
      'success'
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true, 'subscription_id', v_sub.id,
    'current_period_end', v_sub.current_period_end,
    'cancel_at_period_end', true
  );
END;
$$;

-- Make acquisition/device metrics represent profile visitors instead of every
-- recorded event. Visitor counts remain daily distinct pseudonymous IDs.
CREATE OR REPLACE FUNCTION public.get_bio_analytics(
  p_workspace_id uuid,
  p_from timestamptz,
  p_to timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF p_workspace_id IS NULL OR p_from IS NULL OR p_to IS NULL
     OR p_from >= p_to OR p_to > now() + interval '5 minutes'
     OR p_to - p_from > interval '90 days' THEN
    RAISE EXCEPTION 'Invalid analytics range.' USING ERRCODE = '22023';
  END IF;

  WITH scoped AS (
    SELECT event_type, link_id, visitor_daily_hmac,
           COALESCE(NULLIF(referrer_host, ''), 'direct') AS referrer_host,
           device_class,
           (created_at AT TIME ZONE 'UTC')::date AS event_day
      FROM public.analytics_events
     WHERE workspace_id = p_workspace_id
       AND created_at >= p_from AND created_at < p_to
  ), daily AS (
    SELECT event_day,
           count(*) FILTER (WHERE event_type = 'bio.page_view') AS page_views,
           count(*) FILTER (WHERE event_type = 'bio.link_click') AS link_clicks,
           count(*) FILTER (WHERE event_type = 'bio.blog_view') AS blog_views,
           count(*) FILTER (WHERE event_type = 'bio.contact_submit') AS inquiries,
           count(DISTINCT visitor_daily_hmac) AS visitor_days
      FROM scoped GROUP BY event_day
  )
  SELECT jsonb_build_object(
    'series', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'date', event_day, 'page_views', page_views,
        'link_clicks', link_clicks, 'blog_views', blog_views,
        'inquiries', inquiries, 'visitor_days', visitor_days
      ) ORDER BY event_day) FROM daily
    ), '[]'::jsonb),
    'totals', jsonb_build_object(
      'page_views', COALESCE((SELECT sum(page_views) FROM daily), 0),
      'link_clicks', COALESCE((SELECT sum(link_clicks) FROM daily), 0),
      'blog_views', COALESCE((SELECT sum(blog_views) FROM daily), 0),
      'inquiries', COALESCE((SELECT sum(inquiries) FROM daily), 0),
      'visitor_days', COALESCE((SELECT sum(visitor_days) FROM daily), 0)
    ),
    'devices', COALESCE((
      SELECT jsonb_object_agg(device_class, visitor_days)
        FROM (
          SELECT device_class, count(DISTINCT visitor_daily_hmac) AS visitor_days
            FROM scoped
           WHERE event_type='bio.page_view' AND visitor_daily_hmac IS NOT NULL
           GROUP BY device_class
        ) d
    ), '{}'::jsonb),
    'referrers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('host', referrer_host, 'count', view_count) ORDER BY view_count DESC)
        FROM (
          SELECT referrer_host, count(*) AS view_count FROM scoped
           WHERE event_type='bio.page_view'
           GROUP BY referrer_host ORDER BY view_count DESC LIMIT 10
        ) r
    ), '[]'::jsonb),
    'links', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('link_id', link_id, 'count', click_count) ORDER BY click_count DESC)
        FROM (
          SELECT link_id, count(*) AS click_count FROM scoped
           WHERE event_type='bio.link_click' AND link_id IS NOT NULL
           GROUP BY link_id
        ) l
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_bio_analytics(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_bio_analytics(uuid, timestamptz, timestamptz) TO authenticated;

REVOKE ALL ON FUNCTION public.project_workspace_entitlements(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.project_workspace_entitlements(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.process_razorpay_payment(uuid, text, integer, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_razorpay_payment(uuid, text, integer, text, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.record_razorpay_payment_failure(uuid, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_razorpay_payment_failure(uuid, text, text, integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.process_razorpay_refund(uuid, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_razorpay_refund(uuid, text, text, integer, text) TO service_role;
REVOKE ALL ON FUNCTION public.expire_stale_checkout(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_checkout(uuid, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.expire_due_bio_subscriptions() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_due_bio_subscriptions() TO service_role;
REVOKE ALL ON FUNCTION public.cancel_bio_prepaid_period(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_bio_prepaid_period(uuid, uuid, uuid, text) TO service_role;

COMMIT;
