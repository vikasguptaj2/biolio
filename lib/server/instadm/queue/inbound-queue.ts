import "server-only";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import {
  operatingModeToProviderModeStrict,
  parseConfiguredEnvMode,
  parseStrictProviderMode,
} from "@/lib/instadm/policy-core";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveWebhookConnection } from "../webhooks/account-resolver";
import { loadWebhookIngressFlags } from "../webhooks/ingestion";
import type { WebhookProviderMode } from "../webhooks/types";
import {
  executeLeasedInboundJobCore,
  processInboundQueueBatchCore,
  type InboundBatchProcessResult,
  type InboundJobExecutionOutcome,
} from "./inbound-queue-core";
import {
  claimInboundJobsBatch,
  completeInboundJob,
  deferInboundJob,
  failInboundJob,
  renewInboundJobLease,
} from "./repository";
import {
  classifyQueueFailure,
  computeRetryBackoffSeconds,
  shouldDeadLetterOnFailure,
} from "./retry-policy";
import type {
  InboundJobConsumerHandler,
  InboundQueueJob,
} from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export type { InboundBatchProcessResult, InboundJobExecutionOutcome };

function buildInboundExecutionDeps(adminDb: AdminDbClient) {
  return {
    nodeEnv: process.env.NODE_ENV,
    configuredEnvMode: process.env.INSTADM_MODE,
    automationPaused: CREATOR_PILOT.automationPaused,
    liveAutomationEnabled:
      (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    parseConfiguredEnvMode,
    parseStrictProviderMode,
    classifyQueueFailure,
    computeRetryBackoffSeconds,
    shouldDeadLetterOnFailure,
    loadFlags: () => loadWebhookIngressFlags(adminDb),
    resolveConnection: (p: {
      externalAccountId: string;
      providerMode: WebhookProviderMode;
      expectedWorkspaceId?: string;
      expectedConnectionId?: string;
    }) => resolveWebhookConnection(p, adminDb),
    renewLease: (p: {
      jobId: string;
      workerId: string;
      leaseToken: string;
      fenceToken: number;
      extendSeconds?: number;
    }) => renewInboundJobLease(p, adminDb),
    completeJob: (p: {
      jobId: string;
      workerId: string;
      leaseToken: string;
      fenceToken: number;
      eventStatus: "processed" | "ignored";
      ignoreReason?: string | null;
    }) => completeInboundJob(p, adminDb),
    deferJob: (p: {
      jobId: string;
      workerId: string;
      leaseToken: string;
      fenceToken: number;
      reasonCode: string;
      reasonMessage: string;
      delaySeconds: number;
    }) => deferInboundJob(p, adminDb),
    failJob: (p: {
      jobId: string;
      workerId: string;
      leaseToken: string;
      fenceToken: number;
      errorCode: string;
      errorMessage: string;
      retryable: boolean;
      backoffSeconds?: number;
    }) => failInboundJob(p, adminDb),
  };
}

/**
 * Executes a single leased inbound job through the injected consumer after
 * revalidating current connection, workspace, and operating-mode eligibility.
 * Preserves live pilot lock guarantees by deferring live jobs cleanly (`LIVE_AUTOMATION_PAUSED`)
 * without consuming retry attempts, and resolves connection eligibility inside
 * the retryable failure boundary.
 */
export async function executeLeasedInboundJob(
  job: InboundQueueJob,
  workerId: string,
  consumer: InboundJobConsumerHandler,
  options?: {
    adminDb?: AdminDbClient;
    baseRetryDelaySeconds?: number;
    leaseExtendSeconds?: number;
  }
): Promise<InboundJobExecutionOutcome> {
  const adminDb = options?.adminDb ?? createAdminClient();
  return executeLeasedInboundJobCore(
    job,
    workerId,
    consumer,
    buildInboundExecutionDeps(adminDb),
    {
      baseRetryDelaySeconds: options?.baseRetryDelaySeconds,
      leaseExtendSeconds: options?.leaseExtendSeconds,
    }
  );
}

export async function processInboundQueueBatch(
  consumer: InboundJobConsumerHandler,
  options: {
    workerId: string;
    providerMode?: WebhookProviderMode;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
    adminDb?: AdminDbClient;
    baseRetryDelaySeconds?: number;
  }
): Promise<InboundBatchProcessResult> {
  const adminDb = options.adminDb ?? createAdminClient();
  return processInboundQueueBatchCore(
    consumer,
    {
      ...buildInboundExecutionDeps(adminDb),
      operatingModeToProviderModeStrict,
      claimJobs: (p) => claimInboundJobsBatch(p, adminDb),
    },
    {
      workerId: options.workerId,
      providerMode: options.providerMode,
      batchSize: options.batchSize,
      leaseSeconds: options.leaseSeconds,
      hostname: options.hostname,
      baseRetryDelaySeconds: options.baseRetryDelaySeconds,
    }
  );
}
