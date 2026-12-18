import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import { handleNormalizedInboundEvent } from "@/lib/server/instadm/engine/inbound-event-handler";
import { processInboundQueueBatch, type InboundBatchProcessResult } from "@/lib/server/instadm/queue/inbound-queue";
import {
  extractNormalizedEventFromQueuePayload,
  mapInboundHandlerResultToJobOutcome,
} from "@/lib/server/instadm/queue/inbound-worker-core";
import type {
  InboundJobExecutionContext,
  InboundJobExecutionResult,
  InboundQueueJob,
} from "@/lib/server/instadm/queue/types";
import type { WebhookProviderMode } from "@/lib/server/instadm/webhooks/types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export async function consumeInboundEngineJob(
  job: InboundQueueJob,
  _context: InboundJobExecutionContext
): Promise<InboundJobExecutionResult> {
  void _context;
  const event = extractNormalizedEventFromQueuePayload(job.payload);
  if (!event) {
    return {
      outcome: "ignored",
      ignoreReason: "malformed_envelope",
    };
  }

  const res = await handleNormalizedInboundEvent({
    workspaceId: job.workspaceId,
    connectionId: job.connectionId,
    providerMode: job.providerMode,
    inboundEventId: job.inboundEventId,
    event,
  });

  return mapInboundHandlerResultToJobOutcome(res);
}

export async function runInboundEngineBatch(options: {
  workerId: string;
  providerMode: WebhookProviderMode;
  batchSize?: number;
  leaseSeconds?: number;
  hostname?: string;
  adminDb?: AdminDbClient;
}): Promise<InboundBatchProcessResult> {
  return processInboundQueueBatch(consumeInboundEngineJob, {
    workerId: options.workerId,
    providerMode: options.providerMode,
    batchSize: options.batchSize ?? 10,
    leaseSeconds: options.leaseSeconds ?? 60,
    hostname: options.hostname,
    adminDb: options.adminDb,
  });
}
