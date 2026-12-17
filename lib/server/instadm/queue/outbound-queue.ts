import "server-only";
import type { Json } from "@/src/types/database.types";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import type {
  DbDeliveryStage,
  DbDeliveryStatus,
} from "@/lib/instadm/automation-schemas";
import { parseStrictProviderMode } from "@/lib/instadm/access-policy";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadWebhookIngressFlags } from "../webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "../webhooks/policy";
import type { WebhookProviderMode } from "../webhooks/types";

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
    deliveryStatus?: DbDeliveryStatus;
    deliveryStage?: DbDeliveryStage;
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
