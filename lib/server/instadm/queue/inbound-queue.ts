import "server-only";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveWebhookConnection } from "../webhooks/account-resolver";
import { loadWebhookIngressFlags } from "../webhooks/ingestion";
import {
  claimInboundJobsBatch,
  completeInboundJob,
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

export interface InboundBatchProcessResult {
  paused: boolean;
  pauseReason: string | null;
  claimed: number;
  processed: number;
  ignored: number;
  retried: number;
  deadLettered: number;
  deferredLivePaused: number;
}

/**
 * Executes a single leased inbound job through the injected consumer after
 * revalidating current connection, workspace, and operating-mode eligibility.
 * Preserves live pilot lock guarantees by deferring live jobs cleanly instead
 * of falsely marking them `processed`.
 */
export async function executeLeasedInboundJob(
  job: InboundQueueJob,
  workerId: string,
  consumer: InboundJobConsumerHandler,
  options?: {
    adminDb?: AdminDbClient;
    baseRetryDelaySeconds?: number;
    leaseExtendSeconds?: number;
    allowLivePausedBypass?: boolean;
  }
): Promise<
  | "processed"
  | "ignored"
  | "retried"
  | "dead_letter"
  | "deferred_live_paused"
  | "lease_lost"
> {
  const adminDb = options?.adminDb ?? createAdminClient();

  if (job.providerMode === "live" && !options?.allowLivePausedBypass) {
    const flagsRes = await loadWebhookIngressFlags(adminDb);
    if (
      CREATOR_PILOT.automationPaused ||
      !flagsRes.flagsLoaded ||
      !flagsRes.flags.instagramAutomationEnabled ||
      flagsRes.flags.instadmGlobalKillswitch
    ) {
      await failInboundJob(
        {
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          errorCode: "LIVE_AUTOMATION_PAUSED",
          errorMessage:
            "Live automation processing remains paused; retaining inbound job in queue.",
          retryable: true,
          backoffSeconds: 300,
        },
        adminDb
      );
      return "deferred_live_paused";
    }
  }

  // Revalidate workspace + connection state at execution time (accounts may pause after ingest)
  const resolved = await resolveWebhookConnection(
    {
      externalAccountId: job.externalAccountId || "",
      providerMode: job.providerMode,
      expectedWorkspaceId: job.workspaceId,
      expectedConnectionId: job.connectionId,
    },
    adminDb
  );

  if (!resolved.eligible) {
    const ack = await completeInboundJob(
      {
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        eventStatus: "ignored",
        ignoreReason: resolved.reason,
      },
      adminDb
    );
    return ack.ok ? "ignored" : "lease_lost";
  }

  try {
    const result = await consumer(job, {
      workerId,
      renewLease: async (extendSeconds = options?.leaseExtendSeconds ?? 60) => {
        const res = await renewInboundJobLease(
          {
            jobId: job.id,
            workerId,
            leaseToken: job.leaseToken,
            fenceToken: job.fenceToken,
            extendSeconds,
          },
          adminDb
        );
        return res.ok;
      },
    });

    const ack = await completeInboundJob(
      {
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        eventStatus: result.outcome,
        ignoreReason: result.outcome === "ignored" ? result.ignoreReason ?? null : null,
      },
      adminDb
    );
    if (!ack.ok) return "lease_lost";
    return result.outcome;
  } catch (err) {
    const classified = classifyQueueFailure(err);
    const deadLetter = shouldDeadLetterOnFailure(
      job.attemptCount,
      job.maxAttempts,
      classified.retryable
    );
    const backoffSeconds = deadLetter
      ? undefined
      : computeRetryBackoffSeconds({
          attemptCount: job.attemptCount,
          baseDelaySeconds: options?.baseRetryDelaySeconds ?? 15,
          retryAfterSeconds: classified.suggestedDelaySeconds,
        });

    const failed = await failInboundJob(
      {
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        errorCode: classified.code,
        errorMessage: classified.message,
        retryable: classified.retryable,
        backoffSeconds,
      },
      adminDb
    );
    if (!failed.ok) return "lease_lost";
    return failed.deadLettered ? "dead_letter" : "retried";
  }
}

export async function processInboundQueueBatch(
  consumer: InboundJobConsumerHandler,
  options: {
    workerId: string;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
    adminDb?: AdminDbClient;
    baseRetryDelaySeconds?: number;
  }
): Promise<InboundBatchProcessResult> {
  const adminDb = options.adminDb ?? createAdminClient();
  const flagsRes = await loadWebhookIngressFlags(adminDb);

  if (
    !flagsRes.flagsLoaded ||
    flagsRes.flags.instadmGlobalKillswitch ||
    flagsRes.flags.instagramWebhooksKillswitch
  ) {
    return {
      paused: true,
      pauseReason: flagsRes.flagsLoaded
        ? "Inbound queue consumption paused by killswitch."
        : "Feature flags unavailable; paused fail-closed.",
      claimed: 0,
      processed: 0,
      ignored: 0,
      retried: 0,
      deadLettered: 0,
      deferredLivePaused: 0,
    };
  }

  const jobs = await claimInboundJobsBatch(
    {
      workerId: options.workerId,
      batchSize: options.batchSize ?? 10,
      leaseSeconds: options.leaseSeconds ?? 60,
      hostname: options.hostname,
    },
    adminDb
  );

  let processed = 0;
  let ignored = 0;
  let retried = 0;
  let deadLettered = 0;
  let deferredLivePaused = 0;

  for (const job of jobs) {
    const outcome = await executeLeasedInboundJob(
      job,
      options.workerId,
      consumer,
      {
        adminDb,
        baseRetryDelaySeconds: options.baseRetryDelaySeconds,
        leaseExtendSeconds: options.leaseSeconds,
      }
    );
    if (outcome === "processed") processed += 1;
    else if (outcome === "ignored") ignored += 1;
    else if (outcome === "retried") retried += 1;
    else if (outcome === "dead_letter") deadLettered += 1;
    else if (outcome === "deferred_live_paused") deferredLivePaused += 1;
  }

  return {
    paused: false,
    pauseReason: null,
    claimed: jobs.length,
    processed,
    ignored,
    retried,
    deadLettered,
    deferredLivePaused,
  };
}
