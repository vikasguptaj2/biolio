import "server-only";
import type { Json } from "@/src/types/database.types";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import type {
  DbDeliveryStage,
  DbDeliveryStatus,
} from "@/lib/instadm/automation-schemas";
import { parseStrictProviderMode } from "@/lib/instadm/access-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import type { OutboundJobKind } from "../delivery/types";
import { loadWebhookIngressFlags } from "../webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "../webhooks/policy";
import type { WebhookProviderMode } from "../webhooks/types";
import {
  mapOperatorResolutionToSql,
  parseOutboundJobKind,
} from "./outbound-worker-core";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export interface OutboundQueueJob {
  id: string;
  deliveryId: string;
  workspaceId: string;
  connectionId: string;
  providerMode: WebhookProviderMode;
  idempotencyKey: string;
  attemptCount: number;
  maxAttempts: number;
  fenceToken: number;
  leaseToken: string;
  leaseExpiresAt: string;
  availableAt: string;
}

export async function claimOutboundJobsBatch(
  params: {
    workerId: string;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
    targetMode: "sandbox" | "live";
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  allowed: boolean;
  denialCode: string | null;
  jobs: OutboundQueueJob[];
}> {
  const validatedMode = parseStrictProviderMode(params.targetMode);
  if (!validatedMode) {
    return {
      allowed: false,
      denialCode: "INVALID_PROVIDER_MODE",
      jobs: [],
    };
  }

  const flagsRes = await loadWebhookIngressFlags(adminDb);
  const gate = evaluateOutboundDispatchPolicy({
    flagsLoaded: flagsRes.flagsLoaded,
    flags: flagsRes.flags,
    nodeEnv: (process.env.NODE_ENV || "development").trim().toLowerCase(),
    automationPaused: CREATOR_PILOT.automationPaused,
    instadmModeRaw: (process.env.INSTADM_MODE || "").trim().toLowerCase(),
    liveAutomationEnabled:
      (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    targetMode: validatedMode,
  });

  if (!gate.allowed) {
    return {
      allowed: false,
      denialCode: gate.code,
      jobs: [],
    };
  }

  const { data, error } = await adminDb.rpc("instadm_claim_outbound_jobs_v2", {
    p_worker_id: params.workerId,
    p_provider_mode: validatedMode,
    p_batch_size: params.batchSize ?? 10,
    p_lease_seconds: params.leaseSeconds ?? 60,
    p_hostname: params.hostname ?? undefined,
  });

  if (error) {
    throw new Error(`CLAIM_OUTBOUND_FAILED: ${error.message}`);
  }

  return {
    allowed: true,
    denialCode: null,
    jobs: (data || []).map((row) => {
      const rowMode = parseStrictProviderMode(row.provider_mode);
      if (!rowMode || rowMode !== validatedMode) {
        throw new Error(
          `CLAIM_OUTBOUND_MODE_MISMATCH: Expected "${validatedMode}", received "${String(row.provider_mode)}".`
        );
      }
      return {
        id: row.id,
        deliveryId: row.delivery_id,
        workspaceId: row.workspace_id,
        connectionId: row.connection_id,
        providerMode: rowMode,
        idempotencyKey: row.idempotency_key,
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
        fenceToken: row.fence_token,
        leaseToken: row.lease_token,
        leaseExpiresAt: row.lease_expires_at,
        availableAt: row.available_at,
      };
    }),
  };
}

export async function finishOutboundQueueJob(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    outcome: "sent" | "retry" | "dead_letter" | "outcome_unknown";
    providerMessageId?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    deliveryStage?: string;
    deliveryStatus?: string;
    retryAfterSeconds?: number | null;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<Record<string, unknown>> {
  const { data, error } = await adminDb.rpc("instadm_finish_outbound_job", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_outcome: params.outcome,
    p_provider_message_id: params.providerMessageId ?? undefined,
    p_error_code: params.errorCode ?? undefined,
    p_error_message: params.errorMessage ?? undefined,
    p_delivery_stage: params.deliveryStage ?? undefined,
    p_delivery_status: params.deliveryStatus ?? undefined,
    p_retry_after_seconds: params.retryAfterSeconds ?? undefined,
  });

  if (error) {
    throw new Error(`FINISH_OUTBOUND_FAILED: ${error.message}`);
  }
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

export async function acquireOutboundRateSlot(
  params: {
    connectionId: string;
    deliveryId?: string;
    maxPerHour?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<Record<string, unknown>> {
  const { data, error } = await adminDb.rpc("instadm_acquire_account_rate_slot", {
    p_connection_id: params.connectionId,
    p_delivery_id: params.deliveryId ?? undefined,
    p_max_per_hour: params.maxPerHour ?? 750,
  });
  if (error) {
    throw new Error(`ACQUIRE_RATE_SLOT_FAILED: ${error.message}`);
  }
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

export async function rescheduleOutboundRateLimited(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    nextAvailableAtIso: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<Record<string, unknown>> {
  const { data, error } = await adminDb.rpc(
    "instadm_reschedule_outbound_rate_limited",
    {
      p_job_id: params.jobId,
      p_worker_id: params.workerId,
      p_lease_token: params.leaseToken,
      p_fence_token: params.fenceToken,
      p_next_available_at: params.nextAvailableAtIso,
    }
  );
  if (error) {
    throw new Error(`RESCHEDULE_OUTBOUND_FAILED: ${error.message}`);
  }
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

export interface OutboundQueueJobV3 extends OutboundQueueJob {
  jobKind: "start" | "postback";
  jobContext: Record<string, unknown>;
  deferralCount: number;
}

export async function claimOutboundJobsBatchV3(
  params: {
    workerId: string;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
    targetMode: "sandbox" | "live";
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  allowed: boolean;
  denialCode: string | null;
  jobs: OutboundQueueJobV3[];
}> {
  const validatedMode = parseStrictProviderMode(params.targetMode);
  if (!validatedMode) {
    return {
      allowed: false,
      denialCode: "INVALID_PROVIDER_MODE",
      jobs: [],
    };
  }

  const flagsRes = await loadWebhookIngressFlags(adminDb);
  const gate = evaluateOutboundDispatchPolicy({
    flagsLoaded: flagsRes.flagsLoaded,
    flags: flagsRes.flags,
    nodeEnv: (process.env.NODE_ENV || "development").trim().toLowerCase(),
    automationPaused: CREATOR_PILOT.automationPaused,
    instadmModeRaw: (process.env.INSTADM_MODE || "").trim().toLowerCase(),
    liveAutomationEnabled:
      (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    targetMode: validatedMode,
  });

  if (!gate.allowed) {
    return {
      allowed: false,
      denialCode: gate.code,
      jobs: [],
    };
  }

  const { data, error } = await adminDb.rpc("instadm_claim_outbound_jobs_v3", {
    p_worker_id: params.workerId,
    p_provider_mode: validatedMode,
    p_batch_size: params.batchSize ?? 10,
    p_lease_seconds: params.leaseSeconds ?? 60,
    p_hostname: params.hostname ?? undefined,
  });

  if (error) {
    throw new Error(`CLAIM_OUTBOUND_V3_FAILED: ${error.message}`);
  }

  return {
    allowed: true,
    denialCode: null,
    jobs: (data || []).map((row) => {
      const rowMode = parseStrictProviderMode(row.provider_mode);
      if (!rowMode || rowMode !== validatedMode) {
        throw new Error(
          `CLAIM_OUTBOUND_MODE_MISMATCH: Expected "${validatedMode}", received "${String(row.provider_mode)}".`
        );
      }
      const ctxObj =
        row.job_context &&
        typeof row.job_context === "object" &&
        !Array.isArray(row.job_context)
          ? (row.job_context as Record<string, unknown>)
          : {};
      return {
        id: row.id,
        deliveryId: row.delivery_id,
        workspaceId: row.workspace_id,
        connectionId: row.connection_id,
        providerMode: rowMode,
        idempotencyKey: row.idempotency_key,
        jobKind: row.job_kind === "postback" ? "postback" : "start",
        jobContext: ctxObj,
        deferralCount: Number(row.deferral_count || 0),
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
        fenceToken: row.fence_token,
        leaseToken: row.lease_token,
        leaseExpiresAt: row.lease_expires_at,
        availableAt: row.available_at,
      };
    }),
  };
}

export async function finishOutboundQueueJobV2(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    outcome:
      | "sent"
      | "awaiting_response"
      | "skipped"
      | "canceled"
      | "transient_error"
      | "permanent_error"
      | "outcome_unknown";
    deliveryStatus?: DbDeliveryStatus | "PLANNED" | "SUPPRESSED" | "EXPIRED";
    deliveryStage?: DbDeliveryStage | string;
    errorCode?: string | null;
    errorMessage?: string | null;
    providerMessageId?: string | null;
    retryAfterSeconds?: number | null;
    incrementFollowPrompts?: boolean;
    publicReplySentAt?: string | null;
    publicReplyError?: string | null;
    renderedPayload?: Record<string, unknown> | null;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<Record<string, unknown>> {
  const { data, error } = await adminDb.rpc("instadm_finish_outbound_job_v2", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_outcome: params.outcome,
    p_delivery_status: params.deliveryStatus ?? undefined,
    p_delivery_stage: params.deliveryStage ?? undefined,
    p_error_code: params.errorCode ?? undefined,
    p_error_message: params.errorMessage ?? undefined,
    p_provider_message_id: params.providerMessageId ?? undefined,
    p_retry_after_seconds: params.retryAfterSeconds ?? undefined,
    p_increment_follow_prompts: params.incrementFollowPrompts ?? false,
    p_public_reply_sent_at: params.publicReplySentAt ?? undefined,
    p_public_reply_error: params.publicReplyError ?? undefined,
    p_rendered_payload: params.renderedPayload
      ? (params.renderedPayload as Json)
      : undefined,
  });

  if (error) {
    throw new Error(`FINISH_OUTBOUND_V2_FAILED: ${error.message}`);
  }
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

export async function rescheduleOutboundRateLimitedV2(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    nextAvailableAtIso: string;
    maxDeferrals?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<Record<string, unknown>> {
  const { data, error } = await adminDb.rpc(
    "instadm_reschedule_outbound_rate_limited_v2",
    {
      p_job_id: params.jobId,
      p_worker_id: params.workerId,
      p_lease_token: params.leaseToken,
      p_fence_token: params.fenceToken,
      p_next_available_at: params.nextAvailableAtIso,
      p_max_deferrals: params.maxDeferrals ?? 6,
    }
  );
  if (error) {
    throw new Error(`RESCHEDULE_OUTBOUND_V2_FAILED: ${error.message}`);
  }
  return data && typeof data === "object" && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : {};
}

export interface OutboundQueueJobV4 extends OutboundQueueJob {
  actionId: string | null;
  jobKind: OutboundJobKind;
  jobContext: Record<string, unknown>;
  deferralCount: number;
}

function asPlainObj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

/**
 * Claims a bounded batch of Phase 7 outbound jobs via `instadm_claim_outbound_jobs_v4`
 * (`action_id` + `job_kind IN ('start', 'postback', 'action_step', 'public_reply')`),
 * enforcing strict fail-closed dispatch policy before touching PG queues.
 */
export async function claimOutboundJobsBatchV4(
  params: {
    workerId: string;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
    targetMode: "sandbox" | "live";
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  allowed: boolean;
  denialCode: string | null;
  jobs: OutboundQueueJobV4[];
}> {
  const validatedMode = parseStrictProviderMode(params.targetMode);
  if (!validatedMode) {
    return {
      allowed: false,
      denialCode: "INVALID_PROVIDER_MODE",
      jobs: [],
    };
  }

  const flagsRes = await loadWebhookIngressFlags(adminDb);
  const gate = evaluateOutboundDispatchPolicy({
    flagsLoaded: flagsRes.flagsLoaded,
    flags: flagsRes.flags,
    nodeEnv: (process.env.NODE_ENV || "development").trim().toLowerCase(),
    automationPaused: CREATOR_PILOT.automationPaused,
    instadmModeRaw: (process.env.INSTADM_MODE || "").trim().toLowerCase(),
    liveAutomationEnabled:
      (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    targetMode: validatedMode,
  });

  if (!gate.allowed) {
    return {
      allowed: false,
      denialCode: gate.code,
      jobs: [],
    };
  }

  const { data, error } = await adminDb.rpc("instadm_claim_outbound_jobs_v4", {
    p_worker_id: params.workerId,
    p_provider_mode: validatedMode,
    p_batch_size: params.batchSize ?? 10,
    p_lease_seconds: params.leaseSeconds ?? 60,
    p_hostname: params.hostname ?? undefined,
  });

  if (error) {
    throw new Error(`CLAIM_OUTBOUND_V4_FAILED: ${error.message}`);
  }

  return {
    allowed: true,
    denialCode: null,
    jobs: (data || []).map((row) => {
      const rowMode = parseStrictProviderMode(row.provider_mode);
      if (!rowMode || rowMode !== validatedMode) {
        throw new Error(
          `CLAIM_OUTBOUND_MODE_MISMATCH: Expected "${validatedMode}", received "${String(row.provider_mode)}".`
        );
      }
      return {
        id: row.id,
        deliveryId: row.delivery_id,
        actionId: row.action_id ?? null,
        workspaceId: row.workspace_id,
        connectionId: row.connection_id,
        providerMode: rowMode,
        idempotencyKey: row.idempotency_key,
        jobKind: parseOutboundJobKind(row.job_kind),
        jobContext: asPlainObj(row.job_context),
        deferralCount: Number(row.deferral_count || 0),
        attemptCount: row.attempt_count,
        maxAttempts: row.max_attempts,
        fenceToken: row.fence_token,
        leaseToken: row.lease_token,
        leaseExpiresAt: row.lease_expires_at,
        availableAt: row.available_at,
      };
    }),
  };
}

export async function renewOutboundLease(
  params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    leaseSeconds?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  renewed: boolean;
  code: string | null;
  leaseExpiresAt: string | null;
}> {
  const { data, error } = await adminDb.rpc("instadm_renew_outbound_lease", {
    p_job_id: params.jobId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_lease_seconds: params.leaseSeconds ?? 60,
  });

  if (error) {
    return {
      ok: false,
      renewed: false,
      code: "RENEW_OUTBOUND_RPC_ERROR",
      leaseExpiresAt: null,
    };
  }

  const parsed = asPlainObj(data);
  return {
    ok: parsed.ok === true,
    renewed: parsed.renewed === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    leaseExpiresAt:
      typeof parsed.lease_expires_at === "string" ? parsed.lease_expires_at : null,
  };
}

export async function stopWorkerLease(
  workerId: string,
  adminDb: AdminDbClient = createAdminClient()
): Promise<{ ok: boolean; stopped: boolean }> {
  const { data, error } = await adminDb.rpc("instadm_stop_worker_lease", {
    p_worker_id: workerId,
  });
  if (error) {
    return { ok: false, stopped: false };
  }
  const parsed = asPlainObj(data);
  return {
    ok: parsed.ok === true,
    stopped: parsed.stopped === true,
  };
}

export async function reclaimExpiredLeasesV3(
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
    throw new Error(`RECLAIM_LEASES_V3_FAILED: ${error.message}`);
  }
  const parsed = asPlainObj(data);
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

export type OperatorActorSurface =
  | "admin_console"
  | "workspace_api"
  | "system_reconcile";

export async function replayUnsentDeadLetterActionRpc(
  params: {
    jobId: string;
    actorUserId: string;
    actorSurface: OperatorActorSurface;
    reason?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  code: string | null;
  jobId: string | null;
  actionId: string | null;
}> {
  const { data, error } = await adminDb.rpc(
    "instadm_replay_unsent_dead_letter_action",
    {
      p_job_id: params.jobId,
      p_actor_user_id: params.actorUserId,
      p_actor_surface: params.actorSurface,
      p_reason: params.reason ?? "Eligible unsent dead-letter replay",
    }
  );
  if (error) {
    throw new Error(`REPLAY_UNSENT_DLQ_FAILED: ${error.message}`);
  }
  const parsed = asPlainObj(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    jobId: typeof parsed.job_id === "string" ? parsed.job_id : null,
    actionId: typeof parsed.action_id === "string" ? parsed.action_id : null,
  };
}

export async function cancelUnsentActionRpc(
  params: {
    actionId: string;
    actorUserId: string;
    actorSurface: OperatorActorSurface;
    reason?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{ ok: boolean; code: string | null; actionId: string | null }> {
  const { data, error } = await adminDb.rpc("instadm_cancel_unsent_action", {
    p_action_id: params.actionId,
    p_actor_user_id: params.actorUserId,
    p_actor_surface: params.actorSurface,
    p_reason: params.reason ?? "Canceled by operator",
  });
  if (error) {
    throw new Error(`CANCEL_UNSENT_ACTION_FAILED: ${error.message}`);
  }
  const parsed = asPlainObj(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    actionId: typeof parsed.action_id === "string" ? parsed.action_id : null,
  };
}

export async function operatorReconcileAttemptRpc(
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
): Promise<{
  ok: boolean;
  code: string | null;
  deliveryStatus: string | null;
  actionState: string | null;
  attemptStatus: string | null;
}> {
  const { data, error } = await adminDb.rpc(
    "instadm_operator_reconcile_attempt",
    {
      p_attempt_id: params.attemptId,
      p_actor_user_id: params.actorUserId,
      p_actor_surface: params.actorSurface,
      p_resolution: mapOperatorResolutionToSql(params.resolution),
      p_evidence_type: params.evidenceType,
      p_evidence_ref: params.evidenceRef ?? undefined,
      p_reason: params.reason ?? "Operator reconciliation",
    }
  );
  if (error) {
    throw new Error(`OPERATOR_RECONCILE_FAILED: ${error.message}`);
  }
  const parsed = asPlainObj(data);
  return {
    ok: parsed.ok === true,
    code: typeof parsed.code === "string" ? parsed.code : null,
    deliveryStatus:
      typeof parsed.delivery_status === "string" ? parsed.delivery_status : null,
    actionState:
      typeof parsed.action_state === "string" ? parsed.action_state : null,
    attemptStatus:
      typeof parsed.attempt_status === "string" ? parsed.attempt_status : null,
  };
}
