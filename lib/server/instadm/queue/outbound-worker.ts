import "server-only";
import type {
  DbDeliveryStage,
  DbDeliveryStatus,
} from "@/lib/instadm/automation-schemas";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { LeasedOutboundJobExecutionResult } from "@/lib/server/instadm/engine/delivery-core";
import { executeLeasedOutboundJob } from "@/lib/server/instadm/engine/delivery-service";
import {
  claimOutboundJobsBatchV4,
  finishOutboundQueueJobV2,
  renewOutboundLease,
  rescheduleOutboundRateLimitedV2,
  type OutboundQueueJobV4,
} from "@/lib/server/instadm/queue/outbound-queue";
import {
  createEmptyOutboundBatchSummary,
  resolveAbortDenialCode,
  tallyFailedDeliveryOutcome,
  tallyLeasedExecutionOutcome,
  type OutboundBatchSummary,
} from "@/lib/server/instadm/queue/outbound-worker-core";
import {
  classifyQueueFailure,
  computeRetryBackoffSeconds,
} from "@/lib/server/instadm/queue/retry-policy";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export type { OutboundBatchSummary };

async function withOutboundLeaseRenewal<T>(
  params: {
    job: OutboundQueueJobV4;
    workerId: string;
    leaseSeconds: number;
    adminDb?: AdminDbClient;
  },
  fn: () => Promise<T>
): Promise<T> {
  const intervalMs = Math.max(
    5_000,
    Math.floor((Math.max(params.leaseSeconds, 15) * 1000) / 3)
  );
  let renewing = false;
  const timer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    void renewOutboundLease(
      {
        jobId: params.job.id,
        workerId: params.workerId,
        leaseToken: params.job.leaseToken,
        fenceToken: params.job.fenceToken,
        leaseSeconds: params.leaseSeconds,
      },
      params.adminDb
    )
      .catch(() => {
        // Fence validation on PG outcome commit guards against missed renewal.
      })
      .finally(() => {
        renewing = false;
      });
  }, intervalMs);

  if (typeof timer.unref === "function") {
    timer.unref();
  }

  try {
    return await fn();
  } finally {
    clearInterval(timer);
  }
}

async function settlePreSendEarlyExitQueueJob(
  params: {
    job: OutboundQueueJobV4;
    workerId: string;
    execResult: LeasedOutboundJobExecutionResult;
    adminDb?: AdminDbClient;
  }
): Promise<void> {
  const { execResult, job, workerId, adminDb } = params;
  if (
    execResult.status === "deferred" ||
    execResult.status === "lease_fenced" ||
    execResult.queueSettledByRpc === true
  ) {
    return;
  }

  if (execResult.status === "outcome_unknown") {
    await finishOutboundQueueJobV2(
      {
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        outcome: "outcome_unknown",
        errorCode: execResult.errorCode,
        errorMessage: execResult.errorMessage,
      },
      adminDb
    );
    return;
  }

  if (execResult.status === "failed") {
    if (execResult.deliveryStatus === "EXPIRED") {
      await finishOutboundQueueJobV2(
        {
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          outcome: "canceled",
          deliveryStatus: "EXPIRED",
          deliveryStage: "COMPLETED",
          errorCode: execResult.errorCode,
          errorMessage: execResult.errorMessage,
        },
        adminDb
      );
      return;
    }
    await finishOutboundQueueJobV2(
      {
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        outcome: "permanent_error",
        deliveryStatus: execResult.deliveryStatus as DbDeliveryStatus,
        errorCode: execResult.errorCode,
        errorMessage: execResult.errorMessage,
      },
      adminDb
    );
    return;
  }

  if (execResult.status === "completed") {
    if (execResult.deliveryStatus === "OUTCOME_UNKNOWN") {
      await finishOutboundQueueJobV2(
        {
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          outcome: "outcome_unknown",
          errorCode: execResult.errorCode ?? "OUTCOME_UNKNOWN_LOCKED",
          errorMessage:
            execResult.errorMessage ??
            "Delivery already locked in OUTCOME_UNKNOWN.",
        },
        adminDb
      );
      return;
    }

    if (execResult.outcome === "canceled") {
      await finishOutboundQueueJobV2(
        {
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          outcome: "canceled",
          deliveryStatus: "CANCELED",
          deliveryStage: "COMPLETED",
          errorCode: execResult.errorCode,
          errorMessage: execResult.errorMessage,
        },
        adminDb
      );
      return;
    }

    // Preserve already-accepted delivery status & once_per_contact when closing duplicate/already-handled jobs
    if (execResult.deliveryStatus === "SENT") {
      await finishOutboundQueueJobV2(
        {
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          outcome: "sent",
          deliveryStatus: "SENT",
          deliveryStage: execResult.deliveryStage as DbDeliveryStage,
          errorCode: execResult.errorCode,
          errorMessage: execResult.errorMessage,
        },
        adminDb
      );
      return;
    }

    if (execResult.deliveryStatus === "AWAITING_RESPONSE") {
      await finishOutboundQueueJobV2(
        {
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          outcome: "awaiting_response",
          deliveryStatus: "AWAITING_RESPONSE",
          deliveryStage: execResult.deliveryStage as DbDeliveryStage,
          errorCode: execResult.errorCode,
          errorMessage: execResult.errorMessage,
        },
        adminDb
      );
      return;
    }

    await finishOutboundQueueJobV2(
      {
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        outcome: "skipped",
        deliveryStatus:
          execResult.outcome === "already_handled"
            ? (execResult.deliveryStatus as DbDeliveryStatus)
            : "SKIPPED",
        deliveryStage:
          execResult.outcome === "already_handled"
            ? (execResult.deliveryStage as DbDeliveryStage)
            : "COMPLETED",
        errorCode: execResult.errorCode,
        errorMessage: execResult.errorMessage,
      },
      adminDb
    );
  }
}

/**
 * Claims and executes a single bounded batch of Phase 7 outbound delivery jobs
 * (`'start'`, `'postback'`, `'action_step'`, `'public_reply'`) for `'sandbox'` or `'live'`.
 *
 * Enforces:
 * - Fail-closed `evaluateOutboundDispatchPolicy` gate inside `claimOutboundJobsBatchV4`
 * - Graceful `AbortSignal` interruption between jobs without abandoning claimed leases
 * - Periodic lease extension while external provider HTTP dispatch executes
 * - Pre-send reservation & final killswitch check inside `executeLeasedOutboundJob`
 */
export async function runOutboundEngineBatch(options: {
  workerId: string;
  targetMode: "sandbox" | "live";
  batchSize?: number;
  leaseSeconds?: number;
  hostname?: string;
  requestOrigin?: string;
  signal?: AbortSignal;
  adminDb?: AdminDbClient;
}): Promise<OutboundBatchSummary> {
  const abortCode = resolveAbortDenialCode(options.signal);
  if (abortCode) {
    return createEmptyOutboundBatchSummary(false, abortCode);
  }

  const adminDb = options.adminDb;
  const leaseSeconds = options.leaseSeconds ?? 60;
  const claimRes = await claimOutboundJobsBatchV4(
    {
      workerId: options.workerId,
      targetMode: options.targetMode,
      batchSize: options.batchSize ?? 10,
      leaseSeconds,
      hostname: options.hostname,
    },
    adminDb
  );

  const summary = createEmptyOutboundBatchSummary(
    claimRes.allowed,
    claimRes.denialCode
  );
  if (!claimRes.allowed) {
    return summary;
  }

  summary.claimed = claimRes.jobs.length;

  for (let i = 0; i < claimRes.jobs.length; i += 1) {
    const job = claimRes.jobs[i];

    // Graceful shutdown: release unstarted jobs quickly without consuming retry attempts
    if (options.signal?.aborted) {
      for (let j = i; j < claimRes.jobs.length; j += 1) {
        const rem = claimRes.jobs[j];
        try {
          await rescheduleOutboundRateLimitedV2(
            {
              jobId: rem.id,
              workerId: options.workerId,
              leaseToken: rem.leaseToken,
              fenceToken: rem.fenceToken,
              nextAvailableAtIso: new Date(Date.now() + 1_500).toISOString(),
              maxDeferrals: 20,
            },
            adminDb
          );
          summary.rateLimitedDeferred += 1;
        } catch {
          // Reaper v3 will reclaim cleanly on lease expiration if DB update fails during shutdown.
        }
      }
      break;
    }

    try {
      const execResult = await withOutboundLeaseRenewal(
        {
          job,
          workerId: options.workerId,
          leaseSeconds,
          adminDb,
        },
        () =>
          executeLeasedOutboundJob({
            job,
            workerId: options.workerId,
            requestOrigin: options.requestOrigin,
            adminDb,
          })
      );

      if (execResult.status !== "lease_fenced" && !execResult.queueSettledByRpc) {
        await settlePreSendEarlyExitQueueJob({
          job,
          workerId: options.workerId,
          execResult,
          adminDb,
        });
      }

      tallyLeasedExecutionOutcome(summary, execResult);
    } catch (unexpectedErr) {
      const cls = classifyQueueFailure(unexpectedErr);
      const outcome = cls.outcomeUnknown
        ? "outcome_unknown"
        : cls.retryable
          ? "transient_error"
          : "permanent_error";
      const backoff = computeRetryBackoffSeconds({
        attemptCount: job.attemptCount,
        retryAfterSeconds: cls.suggestedDelaySeconds ?? 30,
      });

      try {
        await finishOutboundQueueJobV2(
          {
            jobId: job.id,
            workerId: options.workerId,
            leaseToken: job.leaseToken,
            fenceToken: job.fenceToken,
            outcome,
            errorCode: cls.code,
            errorMessage: cls.message,
            retryAfterSeconds: backoff,
          },
          adminDb
        );
      } catch {
        // Fence lost or DB transient error; reaper v3 will isolate safely if lease expires.
      }

      tallyFailedDeliveryOutcome(
        summary,
        outcome,
        job.attemptCount,
        job.maxAttempts
      );
    }
  }

  return summary;
}
