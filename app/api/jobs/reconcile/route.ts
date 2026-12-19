import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { runMaintenanceSuite } from "@/lib/server/instadm/maintenance/runner";
import { createAdminClient } from "@/lib/supabase/admin";

interface RazorpayPayment {
  id: string;
  order_id: string;
  status: string;
  amount: number;
  currency: string;
}

interface RazorpayPaymentsResponse {
  items?: RazorpayPayment[];
}

function verifyCronAuth(request: NextRequest, envSecret?: string): boolean {
  if (!envSecret) return false;
  const supplied = request.headers.get("x-cron-secret") ||
    (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return Boolean(supplied && constantTimeCompare(supplied.trim(), envSecret));
}

async function getOrCreateReconciliationEvent(
  db: ReturnType<typeof createAdminClient>,
  paymentId: string
): Promise<string> {
  const eventId = `reconcile_capture_${paymentId}`;
  const inserted = await db
    .from("provider_events")
    .insert({
      provider: "razorpay",
      provider_event_id: eventId,
      event_type: "reconciliation.payment_captured",
      signature_verified: false,
      processing_status: "received",
      redacted_summary: { source: "razorpay_api" },
    })
    .select("id")
    .maybeSingle();
  if (inserted.data) return inserted.data.id;
  if (inserted.error?.code !== "23505") throw new Error("Reconciliation event could not be recorded.");

  const existing = await db
    .from("provider_events")
    .select("id")
    .eq("provider", "razorpay")
    .eq("provider_event_id", eventId)
    .maybeSingle();
  if (existing.error || !existing.data) throw new Error("Reconciliation event could not be loaded.");
  return existing.data.id;
}

export async function GET(request: NextRequest) {
  const env = getServerEnv();
  if (!verifyCronAuth(request, env.CRON_SECRET)) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Invalid cron secret." } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const db = createAdminClient();
  const expiry = await db.rpc("expire_due_bio_subscriptions");
  if (expiry.error) {
    return NextResponse.json(
      { error: { code: "ENTITLEMENT_EXPIRY_FAILED", message: "Paid Bio terms could not be reconciled." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  const suite = await runMaintenanceSuite(
    {
      taskKeys: [
        "account_deletion_reconciliation",
        "mfa_recovery_reconciliation",
        "worker_lease_recovery",
        "next_post_scope_reconciliation",
        "buffer_post_reconciliation",
        "meta_data_deletion_reconciliation",
        "credential_encryption_rotation",
      ],
      triggerSource: "cron_reconcile",
      force: true,
      budgetMs: 25_000,
    },
    db
  );

  const deletionTask = suite.results.account_deletion_reconciliation;
  if (deletionTask?.claimed && deletionTask.status === "failed") {
    return NextResponse.json(
      { error: { code: "DELETION_RECONCILIATION_FAILED", message: "Stalled account deletions could not be reconciled." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
  const deletionReconciliation = deletionTask?.claimed
    ? deletionTask.metrics
    : { skipped: true, code: deletionTask?.claimCode ?? "SKIPPED" };

  const mfaTask = suite.results.mfa_recovery_reconciliation;
  if (mfaTask?.claimed && mfaTask.status === "failed") {
    return NextResponse.json(
      { error: { code: "MFA_RECONCILIATION_FAILED", message: "Interrupted MFA recoveries could not be reconciled." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
  const mfaReconciliation = mfaTask?.claimed
    ? mfaTask.metrics
    : { skipped: true, code: mfaTask?.claimCode ?? "SKIPPED" };

  const leaseTask = suite.results.worker_lease_recovery;
  const scopeTask = suite.results.next_post_scope_reconciliation;
  const bufferTask = suite.results.buffer_post_reconciliation;
  const metaDeletionTask = suite.results.meta_data_deletion_reconciliation;
  const rotationTask = suite.results.credential_encryption_rotation;

  const instadmMaintenance = {
    reclaimed_leases: leaseTask?.claimed ? leaseTask.metrics : { ok: false, skipped: true },
    allowed_scope_modes: Array.isArray(scopeTask?.metrics?.allowedModes)
      ? scopeTask.metrics.allowedModes
      : [],
    scope_reconciliation: scopeTask?.metrics ?? {
      checkedRules: 0,
      checkedChannels: 0,
      boundCount: 0,
      errors: 0,
    },
    buffer_reconciliation: bufferTask?.metrics ?? {
      checkedRules: 0,
      boundCount: 0,
      rateLimited: false,
      errors: 0,
    },
    meta_data_deletion_reconciliation: metaDeletionTask?.metrics ?? { skipped: true },
    credential_rotation: rotationTask?.metrics ?? { skipped: true },
    orchestrator_summary: {
      ok: suite.ok,
      budgetExceeded: suite.budgetExceeded,
      completedTasks: suite.completedTasks,
      partialTasks: suite.partialTasks,
      failedTasks: suite.failedTasks,
      skippedTasks: suite.skippedTasks,
      reclaimedStaleLeases: suite.reclaimedStaleLeases,
    },
  };

  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    const overallStatus =
      suite.failedTasks > 0
        ? "failed"
        : suite.partialTasks > 0 || !suite.ok
          ? "partial"
          : "succeeded";
    const overallOk = overallStatus === "succeeded";
    const httpStatus =
      overallStatus === "failed" ? 500 : overallStatus === "partial" ? 207 : 200;
    return NextResponse.json({
      ok: overallOk,
      status: overallStatus,
      message: "Subscription expiry, account closure, and MFA recovery reconciliation were processed. Razorpay payment reconciliation was skipped because provider keys are not configured.",
      payment_reconciliation: "not_configured",
      subscription_expiry: expiry.data,
      deletion_reconciliation: deletionReconciliation,
      mfa_reconciliation: mfaReconciliation,
      instadm_maintenance: instadmMaintenance,
    }, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
  }

  const now = Date.now();
  const fifteenMinutesAgo = new Date(now - 15 * 60 * 1000).toISOString();
  const twentyFourHoursAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const { data: pendingSessions, error: queryError } = await db
    .from("checkout_sessions")
    .select("id, workspace_id, amount_minor, currency, razorpay_order_id, created_at")
    .eq("status", "pending")
    .lte("created_at", fifteenMinutesAgo)
    .order("created_at", { ascending: true })
    .limit(50);

  if (queryError) {
    return NextResponse.json(
      { error: { code: "QUERY_FAILED", message: "Failed to scan pending checkout sessions." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  let capturedCount = 0;
  let expiredCount = 0;
  let providerErrors = 0;
  const authHeader = `Basic ${Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString("base64")}`;

  for (const session of pendingSessions || []) {
    const oldEnoughToExpire = session.created_at <= twentyFourHoursAgo;
    let providerConfirmedNoCapture = false;

    if (session.razorpay_order_id) {
      try {
        const response = await fetch(
          `https://api.razorpay.com/v1/orders/${encodeURIComponent(session.razorpay_order_id)}/payments`,
          {
            headers: { Authorization: authHeader },
            cache: "no-store",
            signal: AbortSignal.timeout(8_000),
          }
        );
        if (!response.ok) {
          providerErrors += 1;
          continue;
        }
        const payload: unknown = await response.json();
        if (!payload || typeof payload !== "object" || !("items" in payload) || !Array.isArray(payload.items)) {
          providerErrors += 1;
          continue;
        }
        const payments = (payload as RazorpayPaymentsResponse).items || [];
        const captured = payments.find((payment) =>
          payment.status === "captured" && payment.order_id === session.razorpay_order_id &&
          Number.isSafeInteger(payment.amount) && payment.amount === session.amount_minor &&
          payment.currency?.toUpperCase() === session.currency.toUpperCase()
        );

        if (captured) {
          const eventRowId = await getOrCreateReconciliationEvent(db, captured.id);
          const result = await db.rpc("process_razorpay_payment", {
            p_checkout_session_id: session.id,
            p_payment_id: captured.id,
            p_amount_minor: captured.amount,
            p_currency: captured.currency,
            p_provider_event_row_id: eventRowId,
            p_order_id: captured.order_id,
          });
          if (result.error) {
            providerErrors += 1;
            continue;
          }
          capturedCount += 1;
          continue;
        }
        providerConfirmedNoCapture = true;
      } catch {
        providerErrors += 1;
        continue;
      }
    }

    // Only expire a Razorpay order after an authenticated provider lookup
    // confirms there is no captured payment. A checkout with no stored order ID
    // can still be fulfilled later by its signed webhook and order note.
    if (oldEnoughToExpire && (providerConfirmedNoCapture || !session.razorpay_order_id)) {
      const result = await db.rpc("expire_stale_checkout", {
        p_checkout_session_id: session.id,
        p_expired_before: twentyFourHoursAgo,
      });
      if (result.error) providerErrors += 1;
      else expiredCount += 1;
    }
  }

  const overallStatus =
    suite.failedTasks > 0
      ? "failed"
      : suite.partialTasks > 0 || providerErrors > 0 || !suite.ok
        ? "partial"
        : "succeeded";
  const overallOk = overallStatus === "succeeded";
  const httpStatus =
    overallStatus === "failed" ? 500 : overallStatus === "partial" ? 207 : 200;

  return NextResponse.json({
    ok: overallOk,
    status: overallStatus,
    scanned: pendingSessions?.length || 0,
    reconciled_captured: capturedCount,
    expired: expiredCount,
    provider_errors: providerErrors,
    subscription_expiry: expiry.data,
    deletion_reconciliation: deletionReconciliation,
    mfa_reconciliation: mfaReconciliation,
    instadm_maintenance: instadmMaintenance,
    timestamp: new Date().toISOString(),
  }, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
}
