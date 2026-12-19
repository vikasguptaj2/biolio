import "server-only";
import os from "node:os";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { resolveArmedBufferAutomations } from "@/lib/server/instadm/buffer/service";
import { resolvePendingNextPostScopes } from "@/lib/server/instadm/engine/scope-resolver";
import { reclaimExpiredMaintenanceLeasesRpc } from "@/lib/server/instadm/maintenance/repository";
import { runInboundEngineBatch } from "@/lib/server/instadm/queue/inbound-worker";
import {
  reclaimExpiredWorkerLeases,
  sendQueueWorkerHeartbeat,
  stopQueueWorkerLease,
} from "@/lib/server/instadm/queue/lease-manager";
import {
  runOutboundEngineBatch,
  type OutboundBatchSummary,
} from "@/lib/server/instadm/queue/outbound-worker";
import { loadWebhookIngressFlags } from "@/lib/server/instadm/webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "@/lib/server/instadm/webhooks/policy";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  buildWorkerInstanceId,
  computeWorkerPollDelayMs,
  validateWorkerRuntimeConfig,
  type WorkerRuntimeSafetyDecision,
} from "./runtime-core";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export interface WorkerIterationReport {
  workerId: string;
  targetMode: "sandbox" | "live";
  safety: WorkerRuntimeSafetyDecision;
  reclaimed: Awaited<ReturnType<typeof reclaimExpiredWorkerLeases>> | null;
  inboundProcessed: number;
  inboundIgnored: number;
  inboundFailed: number;
  inboundClaimed: number;
  outbound: OutboundBatchSummary | null;
  scopesBound: number;
  bufferBound: number;
}

/**
 * Executes a single bounded inbound + outbound + maintenance iteration under the
 * authoritative Phase 7 operational safety gates and worker heartbeats.
 */
export async function runWorkerIteration(params: {
  workerId?: string;
  targetMode: "sandbox" | "live";
  batchSize?: number;
  leaseSeconds?: number;
  includeReclaim?: boolean;
  includeScopeSync?: boolean;
  requestOrigin?: string;
  signal?: AbortSignal;
  adminDb?: AdminDbClient;
}): Promise<WorkerIterationReport> {
  const adminDb = params.adminDb ?? createAdminClient();
  const hostname = os.hostname();
  const workerId =
    params.workerId ||
    buildWorkerInstanceId({
      mode: params.targetMode,
      hostname,
      pid: process.pid,
    });
  const nodeEnv = (process.env.NODE_ENV || "development").trim().toLowerCase();
  const instadmModeRaw = (process.env.INSTADM_MODE || "").trim().toLowerCase();
  const liveAutomationEnabled =
    (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true";

  const flagsRes = await loadWebhookIngressFlags(adminDb);
  const policy = evaluateOutboundDispatchPolicy({
    flagsLoaded: flagsRes.flagsLoaded,
    flags: flagsRes.flags,
    nodeEnv,
    automationPaused: CREATOR_PILOT.automationPaused,
    instadmModeRaw,
    liveAutomationEnabled,
    targetMode: params.targetMode,
  });

  const safety = validateWorkerRuntimeConfig({
    targetMode: params.targetMode,
    nodeEnv,
    instadmModeRaw,
    automationPaused: CREATOR_PILOT.automationPaused,
    liveAutomationEnabled,
    policyAllowed: policy.allowed,
    policyCode: policy.allowed ? "ALLOWED" : policy.code,
    policyReason: policy.reason ?? "Allowed",
  });

  let reclaimed: Awaited<ReturnType<typeof reclaimExpiredWorkerLeases>> | null =
    null;
  if (params.includeReclaim) {
    reclaimed = await reclaimExpiredWorkerLeases(adminDb);
    await reclaimExpiredMaintenanceLeasesRpc(adminDb).catch(() => null);
  }

  if (!safety.allowed || params.signal?.aborted) {
    return {
      workerId,
      targetMode: params.targetMode,
      safety: params.signal?.aborted
        ? {
            allowed: false,
            code: "WORKER_SHUTTING_DOWN",
            reason: "Worker received shutdown signal.",
          }
        : safety,
      reclaimed,
      inboundProcessed: 0,
      inboundIgnored: 0,
      inboundFailed: 0,
      inboundClaimed: 0,
      outbound: null,
      scopesBound: 0,
      bufferBound: 0,
    };
  }

  const leaseSeconds = params.leaseSeconds ?? 60;
  const batchSize = params.batchSize ?? 10;

  await Promise.all([
    sendQueueWorkerHeartbeat(
      {
        workerId: `${workerId}-in`,
        queueName: "inbound",
        leaseSeconds: Math.max(leaseSeconds, 90),
        hostname,
      },
      adminDb
    ),
    sendQueueWorkerHeartbeat(
      {
        workerId: `${workerId}-out`,
        queueName: "outbound",
        leaseSeconds: Math.max(leaseSeconds, 90),
        hostname,
      },
      adminDb
    ),
  ]);

  let scopesBound = 0;
  let bufferBound = 0;
  if (params.includeScopeSync) {
    const [scopeRes, bufferRes] = await Promise.all([
      resolvePendingNextPostScopes({ allowedModes: [params.targetMode] }),
      resolveArmedBufferAutomations({ allowedModes: [params.targetMode] }),
    ]);
    scopesBound = scopeRes.boundCount;
    bufferBound = bufferRes.boundCount;
  }

  if (params.signal?.aborted) {
    return {
      workerId,
      targetMode: params.targetMode,
      safety: {
        allowed: false,
        code: "WORKER_SHUTTING_DOWN",
        reason: "Worker aborted before claiming jobs.",
      },
      reclaimed,
      inboundProcessed: 0,
      inboundIgnored: 0,
      inboundFailed: 0,
      inboundClaimed: 0,
      outbound: null,
      scopesBound,
      bufferBound,
    };
  }

  const inRes = await runInboundEngineBatch({
    workerId: `${workerId}-in`,
    providerMode: params.targetMode,
    batchSize,
    leaseSeconds,
    hostname,
    adminDb,
  });

  const outRes = await runOutboundEngineBatch({
    workerId: `${workerId}-out`,
    targetMode: params.targetMode,
    batchSize,
    leaseSeconds,
    hostname,
    requestOrigin: params.requestOrigin,
    signal: params.signal,
    adminDb,
  });

  return {
    workerId,
    targetMode: params.targetMode,
    safety,
    reclaimed,
    inboundProcessed: inRes.processed,
    inboundIgnored: inRes.ignored,
    inboundFailed: inRes.retried + inRes.deadLettered,
    inboundClaimed: inRes.claimed,
    outbound: outRes,
    scopesBound,
    bufferBound,
  };
}

/**
 * Bounded/continuous worker runner that gracefully stops its worker leases
 * on shutdown (`AbortSignal` from SIGINT/SIGTERM) without abandoning in-flight sends.
 */
export async function runContinuousWorkerLoop(params: {
  workerId?: string;
  targetMode: "sandbox" | "live";
  batchSize?: number;
  leaseSeconds?: number;
  pollMs?: number;
  maxCycles?: number | null;
  reclaimEveryCycles?: number;
  requestOrigin?: string;
  signal: AbortSignal;
  adminDb?: AdminDbClient;
  onCycle?: (report: WorkerIterationReport, cycleIndex: number) => void;
}): Promise<{ cycles: number; stoppedCleanly: boolean }> {
  const adminDb = params.adminDb ?? createAdminClient();
  const hostname = os.hostname();
  const workerId =
    params.workerId ||
    buildWorkerInstanceId({
      mode: params.targetMode,
      hostname,
      pid: process.pid,
    });
  const batchSize = params.batchSize ?? 10;
  const pollMs = params.pollMs ?? 3000;
  const reclaimEvery = Math.max(params.reclaimEveryCycles ?? 5, 1);

  let cycles = 0;

  try {
    while (!params.signal.aborted) {
      if (params.maxCycles !== null && params.maxCycles !== undefined && cycles >= params.maxCycles) {
        break;
      }

      const report = await runWorkerIteration({
        workerId,
        targetMode: params.targetMode,
        batchSize,
        leaseSeconds: params.leaseSeconds ?? 60,
        includeReclaim: cycles % reclaimEvery === 0,
        includeScopeSync: cycles % reclaimEvery === 0,
        requestOrigin: params.requestOrigin,
        signal: params.signal,
        adminDb,
      });

      cycles += 1;
      params.onCycle?.(report, cycles);

      if (!report.safety.allowed || params.signal.aborted) {
        break;
      }
      if (params.maxCycles !== null && params.maxCycles !== undefined && cycles >= params.maxCycles) {
        break;
      }

      const claimedTotal = Math.max(
        report.inboundClaimed,
        report.outbound?.claimed ?? 0
      );
      const delay = computeWorkerPollDelayMs({
        claimedTotal,
        batchSize,
        pollMs,
      });
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, delay);
        params.signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      });
    }
  } finally {
    await Promise.allSettled([
      stopQueueWorkerLease(`${workerId}-in`, adminDb),
      stopQueueWorkerLease(`${workerId}-out`, adminDb),
    ]);
  }

  return { cycles, stoppedCleanly: true };
}
