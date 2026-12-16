import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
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
