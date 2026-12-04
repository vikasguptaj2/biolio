import { NextResponse } from "next/server";
import { requireWorkspaceAccess, handleRouteError } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

interface RefundRow {
  id: string;
  payment_id: string;
  amount_minor: number;
  status: string;
  created_at: string;
  confirmed_at: string | null;
}

/**
 * Workspace-scoped payment history and payment receipts. Tax treatment is not
 * inferred here: a tax invoice requires the merchant's configured legal and
 * tax details, so this endpoint reports the exact amount collected/refunded.
 */
export async function GET() {
  try {
    const ctx = await requireWorkspaceAccess({ minRole: "admin" });
    const db = createAdminClient();

    const { data: rows, error } = await db
      .from("payments")
      .select("id, subscription_id, provider_payment_id, provider_order_id, currency, amount_minor, refunded_amount_minor, status, receipt_number, created_at")
      .eq("workspace_id", ctx.workspaceId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      return NextResponse.json(
        { error: { code: "FETCH_FAILED", message: "Failed to load payment history." } },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const payments = rows || [];
    const subscriptionIds = [...new Set(payments.flatMap((payment) => payment.subscription_id ? [payment.subscription_id] : []))];
    const paymentIds = payments.map((payment) => payment.id);
    const [subscriptionResult, refundResult] = await Promise.all([
      subscriptionIds.length
        ? db.from("subscriptions").select("id, plan_id, billing_interval").eq("workspace_id", ctx.workspaceId).in("id", subscriptionIds)
        : Promise.resolve({ data: [], error: null }),
      paymentIds.length
        ? db.from("refund_events").select("id, payment_id, amount_minor, status, created_at, confirmed_at").eq("workspace_id", ctx.workspaceId).in("payment_id", paymentIds).order("created_at", { ascending: false })
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (subscriptionResult.error || refundResult.error) {
      return NextResponse.json(
        { error: { code: "FETCH_FAILED", message: "Payment details could not be loaded." } },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const subscriptions = new Map((subscriptionResult.data || []).map((subscription) => [subscription.id, subscription]));
    const refundsByPayment = new Map<string, RefundRow[]>();
    for (const refund of refundResult.data || []) {
      const list = refundsByPayment.get(refund.payment_id) || [];
      list.push(refund);
      refundsByPayment.set(refund.payment_id, list);
    }

    const history = payments.map((payment) => {
      const subscription = payment.subscription_id ? subscriptions.get(payment.subscription_id) : null;
      return {
        id: payment.id,
        receipt_number: payment.receipt_number,
        date: payment.created_at,
        plan_id: subscription?.plan_id || null,
        interval: subscription?.billing_interval || null,
        amount_minor: payment.amount_minor,
        refunded_amount_minor: payment.refunded_amount_minor,
        currency: payment.currency,
        payment_id: payment.provider_payment_id,
        order_id: payment.provider_order_id,
        status: payment.status,
        refunds: refundsByPayment.get(payment.id) || [],
      };
    });

    return NextResponse.json({ ok: true, payments: history }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
