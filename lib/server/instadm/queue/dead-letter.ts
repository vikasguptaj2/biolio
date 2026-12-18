import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  cancelUnsentActionRpc,
  operatorReconcileAttemptRpc,
  replayUnsentDeadLetterActionRpc,
  type OperatorActorSurface,
} from "./outbound-queue";
import { replayDeadLetterJobsRpc } from "./repository";

type AdminDbClient = ReturnType<typeof createAdminClient>;

/**
 * Replays eligible `dead_letter` queue items back into `ready` state cleanly.
 * PostgreSQL's `instadm_replay_dead_letter_jobs_v2` guarantees that uncertain
 * outbound `outcome_unknown` deliveries can never be auto-replayed here.
 */
export async function replayInboundDeadLetterJobs(
  params: { jobIds?: string[]; maxJobs?: number } = {},
  adminDb: AdminDbClient = createAdminClient()
) {
  return replayDeadLetterJobsRpc(
    {
      queue: "inbound",
      jobIds: params.jobIds,
      maxJobs: params.maxJobs ?? 25,
    },
    adminDb
  );
}

export async function replayOutboundDeadLetterJobs(
  params: { jobIds?: string[]; maxJobs?: number } = {},
  adminDb: AdminDbClient = createAdminClient()
) {
  return replayDeadLetterJobsRpc(
    {
      queue: "outbound",
      jobIds: params.jobIds,
      maxJobs: params.maxJobs ?? 25,
    },
    adminDb
  );
}

/**
 * Audited Phase 7 operator replay for dead-lettered outbound actions that are
 * proven never to have been accepted or placed into `outcome_unknown`.
 */
export async function replayAuditedUnsentDeadLetterJob(
  params: {
    jobId: string;
    actorUserId: string;
    actorSurface: OperatorActorSurface;
    reason?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
) {
  return replayUnsentDeadLetterActionRpc(params, adminDb);
}

/**
 * Audited Phase 7 cancellation for unsent `READY`/`BLOCKED`/`DEFERRED`/`RETRY_SCHEDULED`
 * outbound actions (refuses if any dispatch/acceptance/unknown exists).
 */
export async function cancelAuditedUnsentAction(
  params: {
    actionId: string;
    actorUserId: string;
    actorSurface: OperatorActorSurface;
    reason?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
) {
  return cancelUnsentActionRpc(params, adminDb);
}

/**
 * Audited Phase 7 operator reconciliation for `outcome_unknown` send attempts.
 */
export async function reconcileAttemptOutcome(
  params: {
    attemptId: string;
    actorUserId: string;
    actorSurface: OperatorActorSurface;
    resolution: "confirmed_accepted" | "confirmed_not_sent";
    evidenceType: string;
    evidenceRef?: string;
    reason?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
) {
  return operatorReconcileAttemptRpc(params, adminDb);
}
