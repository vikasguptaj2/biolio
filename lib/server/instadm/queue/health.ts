import "server-only";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import {
  operatingModeToProviderModeStrict,
  parseConfiguredEnvMode,
} from "@/lib/instadm/access-policy";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import { loadWebhookIngressFlags } from "@/lib/server/instadm/webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "@/lib/server/instadm/webhooks/policy";
import { createAdminClient } from "@/lib/supabase/admin";
import { getChannelWebhookTelemetry } from "../webhooks/repository";
import {
  evaluateWorkerHealthState,
  type WorkerLeaseHealthSnapshot,
} from "./health-core";
import {
  fetchGlobalAdminQueueHealthRpc,
  fetchOutboundDiagnosticsRpc,
  fetchWorkspaceQueueSummaryRpc,
} from "./repository";
import type { WorkspaceQueueSummaryDto } from "./types";

function asObj(val: unknown): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return {};
  return val as Record<string, unknown>;
}

export async function getWorkspaceQueueStatus(
  ctx: InstadmAuthorizedContext
): Promise<WorkspaceQueueSummaryDto & { outboundDiagnostics?: Record<string, unknown> }> {
  const providerMode = operatingModeToProviderModeStrict(ctx.mode);
  const [summary, outboundDiagnostics] = await Promise.all([
    fetchWorkspaceQueueSummaryRpc({
      workspaceId: ctx.workspaceId,
      providerMode,
    }),
    fetchOutboundDiagnosticsRpc({
      workspaceId: ctx.workspaceId,
      providerMode,
    }).catch(() => undefined),
  ]);
  return {
    ...summary,
    ...(outboundDiagnostics ? { outboundDiagnostics } : {}),
  };
}

export async function getGlobalAdminQueueHealth(actor: {
  userId: string;
  roleId: string;
}) {
  const adminDb = createAdminClient();
  const [queueHealth, webhookTelemetry, outboundDiagnostics, flagsRes] =
    await Promise.all([
      fetchGlobalAdminQueueHealthRpc(actor, adminDb),
      getChannelWebhookTelemetry("instagram", adminDb),
      fetchOutboundDiagnosticsRpc({}, adminDb).catch(() => ({})),
      loadWebhookIngressFlags(adminDb),
    ]);

  const inbound = asObj(queueHealth.inbound_queue);
  const outbound = asObj(queueHealth.outbound_queue);
  const attempts = asObj(queueHealth.recent_attempts_1h);
  const maintAlerts = asObj(queueHealth.maintenance_alerts);
  const cooldowns = Array.isArray(queueHealth.cooldown_connections)
    ? queueHealth.cooldown_connections
    : [];
  const rawWorkers = Array.isArray(queueHealth.all_workers)
    ? queueHealth.all_workers
    : Array.isArray(queueHealth.active_workers)
      ? queueHealth.active_workers
      : [];

  const workers: WorkerLeaseHealthSnapshot[] = rawWorkers.map((item) => {
    const w = asObj(item);
    return {
      workerId: String(w.worker_id || ""),
      queueName: String(w.queue_name || "outbound"),
      hostname: typeof w.hostname === "string" ? w.hostname : null,
      status: String(w.status || "stopped"),
      lastHeartbeatAt: String(w.last_heartbeat_at || ""),
      leaseExpiresAt: String(w.lease_expires_at || ""),
      processedCount: Number(w.processed_count ?? 0),
    };
  });

  const nodeEnv = (process.env.NODE_ENV || "development").trim().toLowerCase();
  const instadmModeRaw = (process.env.INSTADM_MODE || "").trim().toLowerCase();
  const configured = parseConfiguredEnvMode(process.env.INSTADM_MODE, nodeEnv);
  const liveEnabledEnv =
    (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true";

  const sandboxAllowed =
    configured.valid &&
    configured.mode === "SANDBOX" &&
    evaluateOutboundDispatchPolicy({
      flagsLoaded: flagsRes.flagsLoaded,
      flags: flagsRes.flags,
      nodeEnv,
      automationPaused: CREATOR_PILOT.automationPaused,
      instadmModeRaw,
      liveAutomationEnabled: liveEnabledEnv,
      targetMode: "sandbox",
    }).allowed;

  const liveAllowed =
    configured.valid &&
    configured.mode === "LIVE" &&
    evaluateOutboundDispatchPolicy({
      flagsLoaded: flagsRes.flagsLoaded,
      flags: flagsRes.flags,
      nodeEnv,
      automationPaused: CREATOR_PILOT.automationPaused,
      instadmModeRaw,
      liveAutomationEnabled: liveEnabledEnv,
      targetMode: "live",
    }).allowed;

  const healthAssessment = evaluateWorkerHealthState({
    configValid: configured.valid && flagsRes.flagsLoaded,
    sandboxAllowed,
    liveAllowed,
    globalKillswitch: flagsRes.flags.instadmGlobalKillswitch,
    dispatchKillswitch: flagsRes.flags.automationDispatchKillswitch,
    workers,
    inboundPending: Number(inbound.ready ?? 0) + Number(inbound.delayed ?? 0),
    outboundPending: Number(outbound.ready ?? 0) + Number(outbound.delayed ?? 0),
    oldestInboundPendingAt:
      typeof inbound.oldest_pending_at === "string"
        ? inbound.oldest_pending_at
        : null,
    oldestOutboundPendingAt:
      typeof outbound.oldest_pending_at === "string"
        ? outbound.oldest_pending_at
        : null,
    inboundExpiredLeases: Number(inbound.expired_leases ?? 0),
    outboundExpiredLeases: Number(outbound.expired_leases ?? 0),
    inboundDeadLetter: Number(inbound.dead_letter ?? 0),
    outboundDeadLetter: Number(outbound.dead_letter ?? 0),
    outboundUnknown: Number(outbound.outcome_unknown ?? 0),
    cooldownCount: cooldowns.length,
    accepted1h: Number(attempts.accepted_1h ?? 0),
    failed1h: Number(attempts.failed_1h ?? 0),
    unknown1h: Number(attempts.unknown_1h ?? 0),
    avgDispatchMs1h: Number(attempts.avg_dispatch_ms ?? 0),
    maintenanceFailingTasks: Number(maintAlerts.failing_tasks ?? 0),
    maintenanceStaleLeases: Number(maintAlerts.stale_leases ?? 0),
  });

  return {
    queueHealth,
    healthAssessment,
    webhookTelemetry,
    outboundDiagnostics,
  };
}
