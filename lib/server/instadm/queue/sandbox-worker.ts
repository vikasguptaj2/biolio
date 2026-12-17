import "server-only";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { parseConfiguredEnvMode } from "@/lib/instadm/policy-core";
import { RouteAccessError } from "@/lib/server/http/guard";
import { resolveArmedBufferAutomations } from "@/lib/server/instadm/buffer/service";
import { resolvePendingNextPostScopes } from "@/lib/server/instadm/engine/scope-resolver";
import { runInboundEngineBatch } from "@/lib/server/instadm/queue/inbound-worker";
import { reclaimExpiredLeasesV3 } from "@/lib/server/instadm/queue/outbound-queue";
import {
  runOutboundEngineBatch,
  type OutboundBatchSummary,
} from "@/lib/server/instadm/queue/outbound-worker";
import { createEmptyOutboundBatchSummary } from "@/lib/server/instadm/queue/outbound-worker-core";
import { loadWebhookIngressFlags } from "@/lib/server/instadm/webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "@/lib/server/instadm/webhooks/policy";
import { createAdminClient } from "@/lib/supabase/admin";

export interface SandboxWorkerCycleResult {
  rounds: number;
  inboundProcessed: number;
  inboundIgnored: number;
  inboundFailed: number;
  outbound: OutboundBatchSummary;
  scopesBound: number;
  bufferBound: number;
}

/**
 * Runs up to `maxRounds` synchronous Sandbox inbound + outbound worker batches
 * cleanly so Sandbox Simulator events, taps, and `NEXT_POST`/`BUFFER_POST` scopes
 * progress end-to-end inside Next.js without background daemons or Redis.
 */
export async function runSandboxQueueCycle(options?: {
  workerId?: string;
  requestOrigin?: string;
  maxRounds?: number;
  includeScopeSync?: boolean;
  reclaimStaleLeases?: boolean;
  signal?: AbortSignal;
}): Promise<SandboxWorkerCycleResult> {
  const nodeEnv = (process.env.NODE_ENV || "development").trim().toLowerCase();
  if (nodeEnv === "production") {
    throw new RouteAccessError(
      403,
      "SANDBOX_FORBIDDEN_IN_PRODUCTION",
      "Sandbox worker cannot run in production."
    );
  }

  const adminDb = createAdminClient();
  const flagsRes = await loadWebhookIngressFlags(adminDb);
  const configuredEnv = parseConfiguredEnvMode(
    process.env.INSTADM_MODE,
    nodeEnv
  );
  if (!configuredEnv.valid || configuredEnv.mode !== "SANDBOX") {
    throw new RouteAccessError(
      403,
      "SANDBOX_MODE_REQUIRED",
      "Sandbox worker requires INSTADM_MODE=sandbox."
    );
  }

  const policy = evaluateOutboundDispatchPolicy({
    flagsLoaded: flagsRes.flagsLoaded,
    flags: flagsRes.flags,
    nodeEnv,
    automationPaused: CREATOR_PILOT.automationPaused,
    instadmModeRaw: (process.env.INSTADM_MODE || "").trim().toLowerCase(),
    liveAutomationEnabled:
      (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    targetMode: "sandbox",
  });

  if (!policy.allowed) {
    throw new RouteAccessError(
      409,
      policy.code,
      policy.reason
    );
  }

  let scopesBound = 0;
  let bufferBound = 0;
  if (options?.includeScopeSync) {
    const scopeRes = await resolvePendingNextPostScopes({
      allowedModes: ["sandbox"],
    });
    const bufferRes = await resolveArmedBufferAutomations({
      allowedModes: ["sandbox"],
    });
    scopesBound = scopeRes.boundCount;
    bufferBound = bufferRes.boundCount;
  }

  if (options?.reclaimStaleLeases) {
    await reclaimExpiredLeasesV3(adminDb);
  }

  const workerId =
    options?.workerId || `sbx-worker-${process.pid}`;
  const maxRounds = Math.min(Math.max(options?.maxRounds ?? 4, 1), 10);

  let rounds = 0;
  let inboundProcessed = 0;
  let inboundIgnored = 0;
  let inboundFailed = 0;

  const totalOutbound: OutboundBatchSummary = createEmptyOutboundBatchSummary(
    true,
    null
  );

  for (let round = 0; round < maxRounds; round += 1) {
    if (options?.signal?.aborted) break;

    const inRes = await runInboundEngineBatch({
      workerId: `${workerId}-in`,
      providerMode: "sandbox",
      batchSize: 20,
      leaseSeconds: 60,
      adminDb,
    });
    inboundProcessed += inRes.processed;
    inboundIgnored += inRes.ignored;
    inboundFailed += inRes.retried + inRes.deadLettered;

    if (options?.signal?.aborted) break;

    const outRes = await runOutboundEngineBatch({
      workerId: `${workerId}-out`,
      targetMode: "sandbox",
      batchSize: 20,
      leaseSeconds: 60,
      requestOrigin: options?.requestOrigin,
      signal: options?.signal,
      adminDb,
    });
    totalOutbound.claimed += outRes.claimed;
    totalOutbound.sent += outRes.sent;
    totalOutbound.awaitingResponse += outRes.awaitingResponse;
    totalOutbound.skipped += outRes.skipped;
    totalOutbound.rateLimitedDeferred += outRes.rateLimitedDeferred;
    totalOutbound.retried += outRes.retried;
    totalOutbound.deadLettered += outRes.deadLettered;
    totalOutbound.outcomeUnknown += outRes.outcomeUnknown;
    totalOutbound.leaseFenced =
      (totalOutbound.leaseFenced ?? 0) + (outRes.leaseFenced ?? 0);
    totalOutbound.lateAcceptanceSaved =
      (totalOutbound.lateAcceptanceSaved ?? 0) +
      (outRes.lateAcceptanceSaved ?? 0);

    rounds += 1;
    if (inRes.claimed === 0 && outRes.claimed === 0) {
      break;
    }
  }

  return {
    rounds,
    inboundProcessed,
    inboundIgnored,
    inboundFailed,
    outbound: totalOutbound,
    scopesBound,
    bufferBound,
  };
}
