import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { parseConfiguredEnvMode } from "@/lib/instadm/policy-core";
import { reconcileStalledAccountDeletions } from "@/lib/server/account/reconcile";
import { getServerEnv } from "@/lib/server/config/env";
import { resolveArmedBufferAutomations } from "@/lib/server/instadm/buffer/service";
import { resolvePendingNextPostScopes } from "@/lib/server/instadm/engine/scope-resolver";
import { reconcileInterruptedMfaRecoveries } from "@/lib/server/instadm/mfa-reconcile";
import { reclaimExpiredWorkerLeasesRpc } from "@/lib/server/instadm/queue/repository";
import { loadWebhookIngressFlags } from "@/lib/server/instadm/webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "@/lib/server/instadm/webhooks/policy";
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

async function runInstadmMaintenance(
  db: ReturnType<typeof createAdminClient>
) {
  let reclaimedLeases = null;
  try {
    reclaimedLeases = await reclaimExpiredWorkerLeasesRpc(db);
  } catch {
    reclaimedLeases = { ok: false };
  }

  const nodeEnv = (process.env.NODE_ENV || "development").trim().toLowerCase();
  const configuredEnv = parseConfiguredEnvMode(
    process.env.INSTADM_MODE,
    nodeEnv
  );
  const flagsRes = await loadWebhookIngressFlags(db);
  const liveEnabledEnv =
    (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true";

  const allowedModes: Array<"sandbox" | "live"> = [];
  if (configuredEnv.valid && configuredEnv.mode === "SANDBOX" && nodeEnv !== "production") {
    const sbxPolicy = evaluateOutboundDispatchPolicy({
      flagsLoaded: flagsRes.flagsLoaded,
      flags: flagsRes.flags,
      nodeEnv,
      automationPaused: CREATOR_PILOT.automationPaused,
      instadmModeRaw: (process.env.INSTADM_MODE || "").trim().toLowerCase(),
      liveAutomationEnabled: liveEnabledEnv,
      targetMode: "sandbox",
    });
    if (sbxPolicy.allowed) allowedModes.push("sandbox");
  } else if (configuredEnv.valid && configuredEnv.mode === "LIVE") {
    const livePolicy = evaluateOutboundDispatchPolicy({
      flagsLoaded: flagsRes.flagsLoaded,
      flags: flagsRes.flags,
      nodeEnv,
      automationPaused: CREATOR_PILOT.automationPaused,
      instadmModeRaw: (process.env.INSTADM_MODE || "").trim().toLowerCase(),
      liveAutomationEnabled: liveEnabledEnv,
      targetMode: "live",
    });
    if (livePolicy.allowed) allowedModes.push("live");
  }

  let scopeReconciliation = { checkedRules: 0, checkedChannels: 0, boundCount: 0, errors: 0 };
  let bufferReconciliation = { checkedRules: 0, boundCount: 0, rateLimited: false, errors: 0 };

  if (allowedModes.length > 0) {
    try {
      scopeReconciliation = await resolvePendingNextPostScopes({ allowedModes });
    } catch {
      scopeReconciliation = { checkedRules: 0, checkedChannels: 0, boundCount: 0, errors: 1 };
    }
    try {
      bufferReconciliation = await resolveArmedBufferAutomations({ allowedModes });
    } catch {
      bufferReconciliation = { checkedRules: 0, boundCount: 0, rateLimited: false, errors: 1 };
    }
  }

  return {
    reclaimed_leases: reclaimedLeases,
    allowed_scope_modes: allowedModes,
    scope_reconciliation: scopeReconciliation,
    buffer_reconciliation: bufferReconciliation,
  };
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

  let deletionReconciliation;
  try {
    deletionReconciliation = await reconcileStalledAccountDeletions(db);
  } catch {
    return NextResponse.json(
      { error: { code: "DELETION_RECONCILIATION_FAILED", message: "Stalled account deletions could not be reconciled." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  let mfaReconciliation;
  try {
    mfaReconciliation = await reconcileInterruptedMfaRecoveries(db);
  } catch {
    return NextResponse.json(
      { error: { code: "MFA_RECONCILIATION_FAILED", message: "Interrupted MFA recoveries could not be reconciled." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  let instadmMaintenance;
  try {
    instadmMaintenance = await runInstadmMaintenance(db);
  } catch {
    instadmMaintenance = { error: "instadm_maintenance_failed" };
  }

  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
    return NextResponse.json({
      ok: true,
      message: "Subscription expiry, account closure, and MFA recovery reconciliation were processed. Razorpay payment reconciliation was skipped because provider keys are not configured.",
      payment_reconciliation: "not_configured",
      subscription_expiry: expiry.data,
      deletion_reconciliation: deletionReconciliation,
      mfa_reconciliation: mfaReconciliation,
      instadm_maintenance: instadmMaintenance,
    }, { headers: { "Cache-Control": "no-store" } });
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

  return NextResponse.json({
    ok: true,
    scanned: pendingSessions?.length || 0,
    reconciled_captured: capturedCount,
    expired: expiredCount,
    provider_errors: providerErrors,
    subscription_expiry: expiry.data,
    deletion_reconciliation: deletionReconciliation,
    mfa_reconciliation: mfaReconciliation,
    instadm_maintenance: instadmMaintenance,
    timestamp: new Date().toISOString(),
  }, { headers: { "Cache-Control": "no-store" } });
}
