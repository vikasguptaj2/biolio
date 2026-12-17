import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import {
  executeDeliveryPostbackStep,
  executeDeliveryStartStep,
} from "@/lib/server/instadm/engine/delivery-service";
import {
  claimOutboundJobsBatchV3,
  finishOutboundQueueJobV2,
  rescheduleOutboundRateLimitedV2,
} from "@/lib/server/instadm/queue/outbound-queue";
import {
  createEmptyOutboundBatchSummary,
  tallyCompletedDeliveryOutcome,
  tallyFailedDeliveryOutcome,
  type OutboundBatchSummary,
} from "@/lib/server/instadm/queue/outbound-worker-core";
import {
  classifyQueueFailure,
  computeRetryBackoffSeconds,
} from "@/lib/server/instadm/queue/retry-policy";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export type { OutboundBatchSummary };

/**
 * Claims and executes a single bounded batch of outbound `'start'` or `'postback'`
 * delivery jobs for the requested operating mode (`sandbox` or `live`).
 * Enforces `evaluateOutboundDispatchPolicy` fail-closed gate before claiming any row.
 */
export async function runOutboundEngineBatch(options: {
  workerId: string;
  targetMode: "sandbox" | "live";
  batchSize?: number;
  leaseSeconds?: number;
  hostname?: string;
  requestOrigin?: string;
  adminDb?: AdminDbClient;
}): Promise<OutboundBatchSummary> {
  const adminDb = options.adminDb;
  const claimRes = await claimOutboundJobsBatchV3(
    {
      workerId: options.workerId,
      targetMode: options.targetMode,
      batchSize: options.batchSize ?? 10,
      leaseSeconds: options.leaseSeconds ?? 60,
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

  for (const job of claimRes.jobs) {
    try {
      const execResult =
        job.jobKind === "postback"
          ? await executeDeliveryPostbackStep({
              deliveryId: job.deliveryId,
              attemptNumber: job.attemptCount,
              requestOrigin: options.requestOrigin,
            })
          : await executeDeliveryStartStep({
              deliveryId: job.deliveryId,
              attemptNumber: job.attemptCount,
              requestOrigin: options.requestOrigin,
            });

      if (execResult.status === "rate_limited") {
        const resched = await rescheduleOutboundRateLimitedV2(
          {
            jobId: job.id,
            workerId: options.workerId,
            leaseToken: job.leaseToken,
            fenceToken: job.fenceToken,
            nextAvailableAtIso: execResult.nextAvailableAtIso,
            maxDeferrals: 6,
          },
          adminDb
        );
        if (resched.skipped === true) {
          summary.skipped += 1;
        } else {
          summary.rateLimitedDeferred += 1;
        }
        continue;
      }

      if (execResult.status === "completed") {
        await finishOutboundQueueJobV2(
          {
            jobId: job.id,
            workerId: options.workerId,
            leaseToken: job.leaseToken,
            fenceToken: job.fenceToken,
            outcome: execResult.outcome,
            deliveryStatus: execResult.deliveryStatus,
            deliveryStage: execResult.deliveryStage,
            providerMessageId: execResult.providerMessageId,
            incrementFollowPrompts: execResult.incrementFollowPrompts,
            publicReplySentAt: execResult.publicReplySentAt,
            publicReplyError: execResult.publicReplyError,
            renderedPayload: execResult.renderedPayload,
            errorCode: execResult.errorCode,
            errorMessage: execResult.errorMessage,
          },
          adminDb
        );
        tallyCompletedDeliveryOutcome(summary, execResult);
        continue;
      }

      const backoff = computeRetryBackoffSeconds({
        attemptCount: job.attemptCount,
        retryAfterSeconds: execResult.retryAfterSeconds ?? 30,
      });
      await finishOutboundQueueJobV2(
        {
          jobId: job.id,
          workerId: options.workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          outcome: execResult.outcome,
          errorCode: execResult.errorCode,
          errorMessage: execResult.errorMessage,
          retryAfterSeconds: backoff,
        },
        adminDb
      );
      tallyFailedDeliveryOutcome(
        summary,
        execResult.outcome,
        job.attemptCount,
        job.maxAttempts
      );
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
