import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function GET() {
  try {
    const actor = await requireAdminPermission("billing.read", { stepUp: false });
    const canRefund = actor.permissions.includes("billing.refund");
    const adminDb = createAdminClient();
    const [paymentResult, subscriptionResult, refundResult] = await Promise.all([
      adminDb
        .from("payments")
        .select("id,workspace_id,subscription_id,provider,provider_payment_id,provider_order_id,currency,amount_minor,refunded_amount_minor,status,created_at")
        .order("created_at", { ascending: false })
        .limit(100),
      adminDb
        .from("subscriptions")
        .select("id,workspace_id,plan_id,module,status,billing_interval,currency,base_amount_minor,discount_amount_minor,final_amount_minor,current_period_start,current_period_end,cancel_at_period_end,created_at")
        .order("created_at", { ascending: false })
        .limit(100),
      canRefund
        ? adminDb
            .from("refund_events")
            .select("id,payment_id,workspace_id,provider,provider_refund_id,amount_minor,reason,status,created_at,confirmed_at,idempotency_key,initiated_by")
            .order("created_at", { ascending: false })
            .limit(100)
        : adminDb
            .from("refund_events")
            .select("id,payment_id,workspace_id,provider,provider_refund_id,amount_minor,reason,status,created_at,confirmed_at")
            .order("created_at", { ascending: false })
            .limit(100),
    ]);
    if (paymentResult.error || subscriptionResult.error || refundResult.error) throw new Error("Billing records are unavailable.");
    return NextResponse.json({
      payments: paymentResult.data || [],
      subscriptions: subscriptionResult.data || [],
      refunds: refundResult.data || [],
      canRefund,
      actorId: actor.userId,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  let actor: Awaited<ReturnType<typeof requireAdminPermission>>;
  try {
    verifySameOrigin(request);
    actor = await requireAdminPermission("billing.refund");
    if (CREATOR_PILOT.salesPaused) return pausedFeature("sales");
  } catch (error) {
    return adminErrorResponse(error);
  }

  const env = getServerEnv();
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return NextResponse.json({ error: { code: "RAZORPAY_NOT_CONFIGURED", message: "Razorpay refund credentials are not configured on the server." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  let body: Record<string, unknown>;
  try {
    body = await readAdminJson(request, 8_192);
  } catch (error) {
    return adminErrorResponse(error);
  }
  const paymentId = typeof body.paymentId === "string" ? body.paymentId : "";
  const amountMinor = Number(body.amountMinor);
  const idempotencyKey = typeof body.idempotencyKey === "string" ? body.idempotencyKey : "";
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(paymentId) || !Number.isSafeInteger(amountMinor) || amountMinor < 1
    || !/^[A-Za-z0-9_-]{16,36}$/.test(idempotencyKey) || reason.length < 5 || reason.length > 500) {
    return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Payment, refund amount, idempotency key, and audit reason are required." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
  }

  const adminDb = createAdminClient();
  const { data: reservationData, error: reserveError } = await adminDb.rpc("admin_reserve_refund", {
    p_actor_user_id: actor.userId,
    p_actor_role_id: actor.roleId,
    p_payment_id: paymentId,
    p_amount_minor: amountMinor,
    p_idempotency_key: idempotencyKey,
    p_reason: reason,
  });
  if (reserveError) {
    const status = reserveError.code === "42501" ? 403 : reserveError.code === "P0002" ? 404 : reserveError.code === "23514" ? 409 : reserveError.code === "23505" ? 409 : 422;
    return NextResponse.json({ error: { code: "REFUND_RESERVATION_REJECTED", message: reserveError.message || "Refund could not be reserved." } }, { status, headers: { "Cache-Control": "no-store" } });
  }

  const reservation = reservationData as {
    refund_event_id?: string; provider_payment_id?: string; provider_refund_id?: string | null;
    status?: string; existing?: boolean;
  } | null;
  const refundEventId = reservation?.refund_event_id || "";
  const providerPaymentId = reservation?.provider_payment_id || "";
  if (!refundEventId || !/^pay_[A-Za-z0-9]+$/.test(providerPaymentId)) {
    return NextResponse.json({ error: { code: "REFUND_RESERVATION_INVALID", message: "Refund reservation did not include a valid Razorpay payment reference." } }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
  if (reservation?.status === "confirmed") {
    return NextResponse.json({ refundEventId, status: "confirmed", reused: true }, { headers: { "Cache-Control": "no-store" } });
  }
  if (reservation?.status === "failed") {
    return NextResponse.json({ error: { code: "REFUND_ALREADY_FAILED", message: "This refund attempt already failed. Review the payment and start a new attempt with a new key." } }, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
  if (reservation?.provider_refund_id) {
    return NextResponse.json({ refundEventId, status: "provider_pending", providerRefundId: reservation.provider_refund_id, retryWithSameKey: false }, { status: 202, headers: { "Cache-Control": "no-store" } });
  }

  const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64");
  let providerResponse: Response;
  try {
    providerResponse = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(providerPaymentId)}/refund`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/json",
        "X-Refund-Idempotency": idempotencyKey,
      },
      body: JSON.stringify({ amount: amountMinor, receipt: idempotencyKey }),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
  } catch {
    return NextResponse.json({ refundEventId, status: "provider_pending", retryWithSameKey: true, message: "The provider response is uncertain. Retry this exact request with the same key." }, { status: 202, headers: { "Cache-Control": "no-store" } });
  }

  if (providerResponse.status === 409 || providerResponse.status >= 500) {
    return NextResponse.json({ refundEventId, status: "provider_pending", retryWithSameKey: true, message: "Razorpay has not confirmed the request. Retry the same request with the same key." }, { status: 202, headers: { "Cache-Control": "no-store" } });
  }

  if (!providerResponse.ok) {
    await adminDb.rpc("admin_fail_refund_reservation", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_refund_event_id: refundEventId,
      p_reason: `Razorpay rejected the refund request (HTTP ${providerResponse.status}).`,
    });
    return NextResponse.json({ error: { code: "RAZORPAY_REFUND_REJECTED", message: "Razorpay rejected the request. Review the payment status and start a new attempt if appropriate." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
  }

  const providerBody = await providerResponse.json().catch(() => null) as { id?: unknown } | null;
  const providerRefundId = typeof providerBody?.id === "string" ? providerBody.id : "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(providerRefundId)) {
    return NextResponse.json({ refundEventId, status: "provider_pending", retryWithSameKey: true, message: "Razorpay accepted the request but the refund reference could not be stored yet. Retry the same request with the same key." }, { status: 202, headers: { "Cache-Control": "no-store" } });
  }

  const { error: bindError } = await adminDb.rpc("admin_bind_refund_provider_id", {
    p_actor_user_id: actor.userId,
    p_actor_role_id: actor.roleId,
    p_refund_event_id: refundEventId,
    p_provider_refund_id: providerRefundId,
  });
  if (bindError) {
    return NextResponse.json({ refundEventId, status: "provider_pending", retryWithSameKey: true, message: "Razorpay accepted the request but the local ledger is awaiting reconciliation. Retry the same request with the same key." }, { status: 202, headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ refundEventId, status: "provider_pending", providerRefundId, retryWithSameKey: false }, { status: 202, headers: { "Cache-Control": "no-store" } });
}
