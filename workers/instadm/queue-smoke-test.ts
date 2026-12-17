import crypto from "node:crypto";
import type { Json } from "@/src/types/database.types";
import { createAdminClient } from "@/lib/supabase/admin";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export interface InboundQueueSmokeTestReport {
  runTag: string;
  enqueuedOkId: string;
  enqueuedFailId: string;
  claimedCount: number;
  leaseRenewed: boolean;
  staleFenceRejected: boolean;
  completedProcessed: boolean;
  deadLetteredPermanent: boolean;
  replayedCount: number;
}

/**
 * Controlled local smoke-test fixture consumer for the Phase 5 PostgreSQL
 * inbound queue lifecycle. Only claims & processes high-priority synthetic
 * fixture events tagged with its own unique `runTag` inside a sandbox connection
 * so it can never process or mark real customer/live inbound events complete.
 */
export async function runControlledInboundQueueSmokeTest(
  params: {
    workspaceId: string;
    sandboxConnectionId: string;
    externalAccountId: string;
    adminDb?: AdminDbClient;
  }
): Promise<InboundQueueSmokeTestReport> {
  const adminDb = params.adminDb ?? createAdminClient();

  const { data: connCheck } = await adminDb
    .from("instagram_connections")
    .select("id, workspace_id, provider_mode, status, is_paused")
    .eq("id", params.sandboxConnectionId)
    .eq("workspace_id", params.workspaceId)
    .maybeSingle();

  if (
    !connCheck ||
    connCheck.provider_mode !== "sandbox" ||
    connCheck.status !== "connected" ||
    connCheck.is_paused
  ) {
    throw new Error(
      "SMOKE_TEST_SANDBOX_ONLY: Smoke test requires an active sandbox connection."
    );
  }

  const runTag = crypto.randomBytes(6).toString("hex");
  const dedupOk = `sbx:smoke:${params.sandboxConnectionId}:${runTag}:ok`;
  const dedupFail = `sbx:smoke:${params.sandboxConnectionId}:${runTag}:perm_fail`;

  const { data: okEnqRaw, error: okErr } = await adminDb.rpc(
    "instadm_enqueue_inbound_event_v2",
    {
      p_workspace_id: params.workspaceId,
      p_connection_id: params.sandboxConnectionId,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "comment",
      p_external_account_id: params.externalAccountId,
      p_external_event_id: `smoke_ok_${runTag}`,
      p_dedup_key: dedupOk,
      p_payload: { smokeRunTag: runTag, text: "smoke test ok" } as Json,
      p_payload_summary: { kind: "comment", smoke: true } as Json,
      p_signature_verified: true,
      p_correlation_id: `smoke_${runTag}_ok`,
      p_enqueue_job: true,
      p_max_attempts: 3,
      p_priority: 1,
    }
  );
  if (okErr) throw new Error(`Smoke enqueue ok failed: ${okErr.message}`);

  const { data: failEnqRaw, error: failErr } = await adminDb.rpc(
    "instadm_enqueue_inbound_event_v2",
    {
      p_workspace_id: params.workspaceId,
      p_connection_id: params.sandboxConnectionId,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "message",
      p_external_account_id: params.externalAccountId,
      p_external_event_id: `smoke_fail_${runTag}`,
      p_dedup_key: dedupFail,
      p_payload: { smokeRunTag: runTag, text: "smoke permanent fail" } as Json,
      p_payload_summary: { kind: "message", smoke: true } as Json,
      p_signature_verified: true,
      p_correlation_id: `smoke_${runTag}_fail`,
      p_enqueue_job: true,
      p_max_attempts: 2,
      p_priority: 1,
    }
  );
  if (failErr) throw new Error(`Smoke enqueue fail failed: ${failErr.message}`);

  const okEnq = okEnqRaw as Record<string, unknown>;
  const failEnq = failEnqRaw as Record<string, unknown>;
  const okJobId = String(okEnq.job_id);
  const failJobId = String(failEnq.job_id);

  const workerId = `smoke-worker-${runTag}`;
  const { data: claimedRows, error: claimErr } = await adminDb.rpc(
    "instadm_claim_inbound_jobs_v3",
    {
      p_worker_id: workerId,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
      p_hostname: "smoke-runner",
    }
  );
  if (claimErr) throw new Error(`Smoke claim failed: ${claimErr.message}`);

  let leaseRenewed = false;
  let staleFenceRejected = false;
  let completedProcessed = false;
  let deadLetteredPermanent = false;

  for (const job of claimedRows || []) {
    if (job.id === okJobId) {
      const { data: renewData } = await adminDb.rpc(
        "instadm_renew_inbound_lease",
        {
          p_job_id: job.id,
          p_worker_id: workerId,
          p_lease_token: job.lease_token,
          p_fence_token: job.fence_token,
          p_extend_seconds: 90,
        }
      );
      leaseRenewed = Boolean((renewData as Record<string, unknown> | null)?.ok);

      const { data: staleAck } = await adminDb.rpc(
        "instadm_complete_inbound_job_v2",
        {
          p_job_id: job.id,
          p_worker_id: workerId,
          p_lease_token: job.lease_token,
          p_fence_token: job.fence_token + 1,
          p_event_status: "processed",
        }
      );
      staleFenceRejected =
        (staleAck as Record<string, unknown> | null)?.code === "LEASE_FENCE_LOST";

      const { data: ackOk } = await adminDb.rpc(
        "instadm_complete_inbound_job_v2",
        {
          p_job_id: job.id,
          p_worker_id: workerId,
          p_lease_token: job.lease_token,
          p_fence_token: job.fence_token,
          p_event_status: "processed",
        }
      );
      completedProcessed = Boolean((ackOk as Record<string, unknown> | null)?.ok);
    } else if (job.id === failJobId) {
      const { data: failRes } = await adminDb.rpc("instadm_fail_inbound_job_v2", {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_lease_token: job.lease_token,
        p_fence_token: job.fence_token,
        p_error_code: "SMOKE_PERMANENT_ERROR",
        p_error_message: "Controlled permanent failure check",
        p_retryable: false,
        p_backoff_seconds: 30,
      });
      deadLetteredPermanent =
        (failRes as Record<string, unknown> | null)?.status === "dead_letter";
    } else {
      // Never swallow or burn attempts on unrelated jobs: defer cleanly back to queue.
      await adminDb.rpc("instadm_defer_inbound_job", {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_lease_token: job.lease_token,
        p_fence_token: job.fence_token,
        p_reason_code: "SMOKE_WORKER_SKIP",
        p_reason_message: "Non-fixture job released immediately by smoke worker.",
        p_delay_seconds: 10,
      });
    }
  }

  let replayedCount = 0;
  if (deadLetteredPermanent) {
    const { data: replayRes } = await adminDb.rpc(
      "instadm_replay_dead_letter_jobs_v2",
      {
        p_queue: "inbound",
        p_job_ids: [failJobId],
        p_max_jobs: 5,
      }
    );
    replayedCount = Number(
      (replayRes as Record<string, unknown> | null)?.replayed ?? 0
    );
  }

  return {
    runTag,
    enqueuedOkId: String(okEnq.inbound_event_id),
    enqueuedFailId: String(failEnq.inbound_event_id),
    claimedCount: (claimedRows || []).length,
    leaseRenewed,
    staleFenceRejected,
    completedProcessed,
    deadLetteredPermanent,
    replayedCount,
  };
}
