import "server-only";
import { parseStrictProviderMode } from "@/lib/instadm/access-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  InboundQueueJob,
  InboundQueueJobStatus,
  WorkspaceQueueSummaryDto,
} from "./types";
import type {
  WebhookChannelType,
  WebhookEventKind,
  WebhookProviderMode,
} from "../webhooks/types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

function asPlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function normalizeQueueStatus(raw: string): InboundQueueJobStatus {
  switch (raw) {
    case "ready":
    case "delayed":
    case "leased":
    case "completed":
    case "dead_letter":
    case "paused":
      return raw;
    default:
      return "ready";
  }
}

function normalizeEventKind(raw: string): WebhookEventKind {
  switch (raw) {
    case "comment":
    case "message":
    case "story_reply":
    case "postback":
      return raw;
    default:
      return "message";
  }
}

export async function claimInboundJobsBatch(
  params: {
    workerId: string;
    providerMode: WebhookProviderMode;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<InboundQueueJob[]> {
  const validatedMode = parseStrictProviderMode(params.providerMode);
  if (!validatedMode) {
    throw new Error(
      `INVALID_PROVIDER_MODE: Cannot claim inbound jobs for mode "${String(params.providerMode)}".`
    );
  }

  const { data, error } = await adminDb.rpc("instadm_claim_inbound_jobs_v3", {
    p_worker_id: params.workerId,
    p_provider_mode: validatedMode,
    p_batch_size: params.batchSize ?? 10,
    p_lease_seconds: params.leaseSeconds ?? 60,
    p_hostname: params.hostname ?? undefined,
  });

  if (error) {
    throw new Error(`CLAIM_INBOUND_FAILED: ${error.message}`);
  }

  return (data || []).map((row) => {
    const rowMode = parseStrictProviderMode(row.provider_mode);
    if (!rowMode || rowMode !== validatedMode) {
      throw new Error(
        `CLAIM_INBOUND_MODE_MISMATCH: Expected "${validatedMode}", received "${String(row.provider_mode)}".`
      );
    }
    if (row.channel_type !== "instagram") {
      throw new Error(
        `CLAIM_INBOUND_UNSUPPORTED_CHANNEL: "${String(row.channel_type)}".`
      );
    }
    return {
      id: row.id,
      inboundEventId: row.inbound_event_id,
      workspaceId: row.workspace_id,
      connectionId: row.connection_id,
      idempotencyKey: row.idempotency_key,
      status: normalizeQueueStatus(row.status),
      priority: row.priority,
      attemptCount: row.attempt_count,
      maxAttempts: row.max_attempts,
      leaseOwner: row.lease_owner,
      leaseToken: row.lease_token,
      fenceToken: row.fence_token,
      leaseExpiresAt: row.lease_expires_at,
      lastErrorCode: row.last_error_code ?? null,
      createdAt: row.created_at,
      channelType: "instagram" satisfies WebhookChannelType,
      providerMode: rowMode satisfies WebhookProviderMode,
      eventKind: normalizeEventKind(row.event_kind),
      externalAccountId: row.external_account_id ?? null,
      externalEventId: row.external_event_id ?? null,
      dedupKey: row.dedup_key,
      correlationId: row.correlation_id,
      signatureVerified: Boolean(row.signature_verified),
      payload: asPlainObject(row.payload),
      payloadSummary: asPlainObject(row.payload_summary),
      eventOccurredAt: row.event_occurred_at ?? null,
      receivedAt: row.received_at,
    };
  });
}

export async function deferInboundJob(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    reasonCode?: string;
    reasonMessage?: string;
    delaySeconds?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  code: string | null;
  deferred: boolean;
  attemptCount: number | null;
  deadLettered: boolean;
}> {
  const { data, error } = await adminDb.rpc("instadm_defer_inbound_job", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_reason_code: params.reasonCode ?? "LIVE_AUTOMATION_PAUSED",
    p_reason_message:
      params.reasonMessage ??
      "Live automation paused; deferred without consuming retry attempt.",
    p_delay_seconds: params.delaySeconds ?? 300,
  });

  if (error) {
    throw new Error(`DEFER_INBOUND_FAILED: ${error.message}`);
  }

  const parsed = asPlainObject(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    deferred: parsed.deferred === true,
    attemptCount:
      typeof parsed.attempt_count === "number" ? parsed.attempt_count : null,
    deadLettered: parsed.dead_lettered === true,
  };
}

export async function renewInboundJobLease(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    extendSeconds?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  code: string | null;
  leaseExpiresAt: string | null;
}> {
  const { data, error } = await adminDb.rpc("instadm_renew_inbound_lease", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_extend_seconds: params.extendSeconds ?? 60,
  });

  if (error) {
    return { ok: false, code: "RENEW_RPC_ERROR", leaseExpiresAt: null };
  }

  const parsed = asPlainObject(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    leaseExpiresAt:
      typeof parsed.lease_expires_at === "string" ? parsed.lease_expires_at : null,
  };
}

export async function completeInboundJob(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    eventStatus?: "processed" | "ignored";
    ignoreReason?: string | null;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{ ok: boolean; code: string | null }> {
  const { data, error } = await adminDb.rpc("instadm_complete_inbound_job_v2", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_event_status: params.eventStatus ?? "processed",
    p_ignore_reason: params.ignoreReason ?? undefined,
  });

  if (error) {
    throw new Error(`COMPLETE_INBOUND_FAILED: ${error.message}`);
  }
  const parsed = asPlainObject(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
  };
}

export async function failInboundJob(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    errorCode: string;
    errorMessage: string;
    retryable: boolean;
    backoffSeconds?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  code: string | null;
  status: string | null;
  deadLettered: boolean;
  nextAvailableAt: string | null;
}> {
  const { data, error } = await adminDb.rpc("instadm_fail_inbound_job_v2", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_error_code: params.errorCode.slice(0, 80),
    p_error_message: params.errorMessage.slice(0, 480),
    p_retryable: params.retryable,
    p_backoff_seconds: params.backoffSeconds ?? 30,
  });

  if (error) {
    throw new Error(`FAIL_INBOUND_FAILED: ${error.message}`);
  }

  const parsed = asPlainObject(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    status: typeof parsed.status === "string" ? parsed.status : null,
    deadLettered: parsed.dead_lettered === true,
    nextAvailableAt:
      typeof parsed.next_available_at === "string"
        ? parsed.next_available_at
        : null,
  };
}

export async function reclaimExpiredWorkerLeasesRpc(
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  reclaimedInbound: number;
  requeuedInbound: number;
  deadLetteredInbound: number;
  reclaimedOutbound: number;
  unknownIsolatedOutbound: number;
  requeuedOutbound: number;
  deadLetteredOutbound: number;
}> {
  const { data, error } = await adminDb.rpc("instadm_reclaim_expired_leases_v3");
  if (error) {
    throw new Error(`RECLAIM_LEASES_FAILED: ${error.message}`);
  }
  const parsed = asPlainObject(data);
  return {
    ok: parsed.ok === true,
    reclaimedInbound: Number(parsed.reclaimed_inbound ?? 0),
    requeuedInbound: Number(parsed.requeued_inbound ?? 0),
    deadLetteredInbound: Number(parsed.dead_lettered_inbound ?? 0),
    reclaimedOutbound: Number(parsed.reclaimed_outbound ?? 0),
    unknownIsolatedOutbound: Number(parsed.unknown_isolated_outbound ?? 0),
    requeuedOutbound: Number(parsed.requeued_outbound ?? 0),
    deadLetteredOutbound: Number(parsed.dead_lettered_outbound ?? 0),
  };
}

export async function replayDeadLetterJobsRpc(
  params: {
    queue: "inbound" | "outbound";
    jobIds?: string[];
    maxJobs?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{ ok: boolean; queue: "inbound" | "outbound"; replayed: number }> {
  const { data, error } = await adminDb.rpc("instadm_replay_dead_letter_jobs_v2", {
    p_queue: params.queue,
    p_job_ids: params.jobIds && params.jobIds.length > 0 ? params.jobIds : undefined,
    p_max_jobs: params.maxJobs ?? 25,
  });
  if (error) {
    throw new Error(`REPLAY_DLQ_FAILED: ${error.message}`);
  }
  const parsed = asPlainObject(data);
  return {
    ok: parsed.ok === true,
    queue: params.queue,
    replayed: Number(parsed.replayed ?? 0),
  };
}

export async function fetchWorkspaceQueueSummaryRpc(
  params: {
    workspaceId: string;
    providerMode?: WebhookProviderMode;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<WorkspaceQueueSummaryDto> {
  const { data, error } = await adminDb.rpc("instadm_get_workspace_queue_summary", {
    p_workspace_id: params.workspaceId,
    p_provider_mode: params.providerMode ?? undefined,
  });
  if (error) {
    throw new Error(`QUEUE_SUMMARY_FAILED: ${error.message}`);
  }

  const root = asPlainObject(data);
  const inQ = asPlainObject(root.inbound_queue);
  const outQ = asPlainObject(root.outbound_queue);
  const workers = asPlainObject(root.workers);
  const rawFailures = Array.isArray(root.recent_inbound_failures)
    ? root.recent_inbound_failures
    : [];

  return {
    workspaceId: String(root.workspace_id || params.workspaceId),
    providerMode: String(root.provider_mode || params.providerMode || "all"),
    inboundQueue: {
      ready: Number(inQ.ready ?? 0),
      delayed: Number(inQ.delayed ?? 0),
      leased: Number(inQ.leased ?? 0),
      completed: Number(inQ.completed ?? 0),
      deadLetter: Number(inQ.dead_letter ?? 0),
      paused: Number(inQ.paused ?? 0),
      pendingTotal: Number(inQ.pending_total ?? 0),
      oldestPendingAt:
        typeof inQ.oldest_pending_at === "string" ? inQ.oldest_pending_at : null,
    },
    outboundQueue: {
      ready: Number(outQ.ready ?? 0),
      delayed: Number(outQ.delayed ?? 0),
      leased: Number(outQ.leased ?? 0),
      sent: Number(outQ.sent ?? 0),
      deadLetter: Number(outQ.dead_letter ?? 0),
      outcomeUnknown: Number(outQ.outcome_unknown ?? 0),
    },
    recentInboundFailures: rawFailures.map((item) => {
      const f = asPlainObject(item);
      return {
        jobId: String(f.job_id || ""),
        inboundEventId: String(f.inbound_event_id || ""),
        connectionId: String(f.connection_id || ""),
        eventKind: String(f.event_kind || ""),
        providerMode: String(f.provider_mode || ""),
        correlationId: String(f.correlation_id || ""),
        status: String(f.status || ""),
        attemptCount: Number(f.attempt_count ?? 0),
        maxAttempts: Number(f.max_attempts ?? 5),
        lastErrorCode:
          typeof f.last_error_code === "string" ? f.last_error_code : null,
        availableAt: typeof f.available_at === "string" ? f.available_at : null,
        deadLetteredAt:
          typeof f.dead_lettered_at === "string" ? f.dead_lettered_at : null,
        updatedAt: String(f.updated_at || ""),
      };
    }),
    workers: {
      activeInboundWorkers: Number(workers.active_inbound_workers ?? 0),
      lastInboundHeartbeatAt:
        typeof workers.last_inbound_heartbeat_at === "string"
          ? workers.last_inbound_heartbeat_at
          : null,
    },
  };
}

export async function fetchGlobalAdminQueueHealthRpc(
  actor: { userId: string; roleId: string },
  adminDb: AdminDbClient = createAdminClient()
) {
  const { data, error } = await adminDb.rpc("instadm_get_queue_health", {
    p_actor_user_id: actor.userId,
    p_actor_role_id: actor.roleId,
  });
  if (error) {
    throw new Error(`ADMIN_QUEUE_HEALTH_FAILED: ${error.message}`);
  }
  return asPlainObject(data);
}

export async function fetchOutboundDiagnosticsRpc(
  params: {
    workspaceId?: string;
    providerMode?: WebhookProviderMode;
  } = {},
  adminDb: AdminDbClient = createAdminClient()
) {
  const { data, error } = await adminDb.rpc("instadm_get_outbound_diagnostics", {
    p_workspace_id: params.workspaceId ?? undefined,
    p_provider_mode: params.providerMode ?? undefined,
  });
  if (error) {
    throw new Error(`OUTBOUND_DIAGNOSTICS_FAILED: ${error.message}`);
  }
  return asPlainObject(data);
}

export async function sendWorkerHeartbeatRpc(
  params: {
    workerId: string;
    queueName: "inbound" | "outbound";
    leaseSeconds?: number;
    hostname?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
) {
  const { data, error } = await adminDb.rpc("instadm_worker_heartbeat", {
    p_worker_id: params.workerId,
    p_queue_name: params.queueName,
    p_lease_seconds: params.leaseSeconds ?? 60,
    p_hostname: params.hostname ?? undefined,
  });
  if (error) {
    throw new Error(`WORKER_HEARTBEAT_FAILED: ${error.message}`);
  }
  return asPlainObject(data);
}
