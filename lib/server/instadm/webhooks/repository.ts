import "server-only";
import type { Json } from "@/src/types/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  WebhookChannelType,
  WebhookEventKind,
  WebhookIgnoreReason,
  WebhookProviderMode,
} from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export const SANITIZED_INBOUND_EVENT_COLUMNS =
  "id, workspace_id, connection_id, channel_type, provider_mode, event_kind, external_account_id, external_event_id, dedup_key, correlation_id, signature_verified, status, duplicate_count, last_duplicate_at, ignore_reason, payload_summary, event_occurred_at, retention_expires_at, received_at, processed_at";

export interface SanitizedInboundEventRow {
  id: string;
  workspace_id: string | null;
  connection_id: string | null;
  channel_type: string;
  provider_mode: string;
  event_kind: string;
  external_account_id: string;
  external_event_id: string;
  dedup_key: string;
  correlation_id: string;
  signature_verified: boolean;
  status: string;
  duplicate_count: number;
  last_duplicate_at: string | null;
  ignore_reason: string | null;
  payload_summary: Json;
  event_occurred_at: string | null;
  retention_expires_at: string;
  received_at: string;
  processed_at: string | null;
}

export interface PersistInboundEventInput {
  workspaceId: string | null;
  connectionId: string | null;
  channelType: WebhookChannelType;
  providerMode: WebhookProviderMode;
  eventKind: WebhookEventKind;
  externalAccountId: string;
  externalEventId: string | null;
  dedupKey: string;
  payload: Record<string, unknown>;
  payloadSummary: Record<string, unknown>;
  signatureVerified: boolean;
  eventOccurredAt: string | null;
  correlationId: string;
  enqueueJob: boolean;
  ignoreReason?: WebhookIgnoreReason | string | null;
  maxAttempts?: number;
  priority?: number;
}

export interface PersistInboundEventResult {
  ok: true;
  duplicate: boolean;
  enqueued: boolean;
  inboundEventId: string;
  jobId: string | null;
  status: string;
  duplicateCount: number;
  correlationId: string;
}

export class WebhookPersistenceError extends Error {
  public readonly code: string;
  public readonly retryable: boolean;

  constructor(code: string, message: string, retryable = true) {
    super(message);
    this.code = code;
    this.retryable = retryable;
  }
}

export async function persistInboundWebhookEvent(
  input: PersistInboundEventInput,
  adminDb: AdminDbClient = createAdminClient()
): Promise<PersistInboundEventResult> {
  const { data, error } = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
    p_workspace_id: input.workspaceId as unknown as string,
    p_connection_id: input.connectionId as unknown as string,
    p_channel_type: input.channelType,
    p_provider_mode: input.providerMode,
    p_event_kind: input.eventKind,
    p_external_account_id: input.externalAccountId,
    p_external_event_id: input.externalEventId as unknown as string,
    p_dedup_key: input.dedupKey,
    p_payload: input.payload as Json,
    p_payload_summary: input.payloadSummary as Json,
    p_signature_verified: input.signatureVerified,
    p_event_occurred_at: input.eventOccurredAt ?? undefined,
    p_correlation_id: input.correlationId,
    p_enqueue_job: input.enqueueJob,
    p_ignore_reason: input.ignoreReason ?? undefined,
    p_max_attempts: input.maxAttempts ?? 5,
    p_priority: input.priority ?? 100,
  });

  if (error) {
    const msg = error.message || "Failed to persist inbound webhook event.";
    const isPermanentStateError =
      msg.includes("CONNECTION_INACTIVE") ||
      msg.includes("WORKSPACE_INACTIVE") ||
      msg.includes("TARGET_CONNECTION_NOT_FOUND") ||
      msg.includes("CONNECTION_MODE_MISMATCH") ||
      msg.includes("LIVE_SIGNATURE_REQUIRED") ||
      error.code === "22023" ||
      error.code === "42501";

    const codeMatch = /^([A-Z0-9_]+):/.exec(msg);
    throw new WebhookPersistenceError(
      codeMatch?.[1] || error.code || "WEBHOOK_PERSISTENCE_FAILED",
      msg,
      !isPermanentStateError
    );
  }

  const parsed =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;

  if (!parsed || parsed.ok !== true || !parsed.inbound_event_id) {
    throw new WebhookPersistenceError(
      "WEBHOOK_PERSISTENCE_INVALID_RESPONSE",
      "Database ingestion RPC did not return an inbound event ID.",
      true
    );
  }

  return {
    ok: true,
    duplicate: parsed.duplicate === true,
    enqueued: parsed.enqueued === true,
    inboundEventId: String(parsed.inbound_event_id),
    jobId: typeof parsed.job_id === "string" ? parsed.job_id : null,
    status: String(parsed.status || (input.enqueueJob ? "queued" : "ignored")),
    duplicateCount: Number(parsed.duplicate_count ?? 0),
    correlationId: String(parsed.correlation_id || input.correlationId),
  };
}

export async function recordChannelWebhookStatus(
  params: {
    channelType?: "instagram" | "tiktok";
    markVerified?: boolean;
    markEvent?: boolean;
    markRejected?: boolean;
    rejectReason?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  verifiedAt: string | null;
  lastEventAt: string | null;
  lastRejectedAt: string | null;
  lastRejectReason: string | null;
}> {
  const { data, error } = await adminDb.rpc("instadm_record_webhook_status_v2", {
    p_channel_type: params.channelType ?? "instagram",
    p_mark_verified: params.markVerified ?? false,
    p_mark_event: params.markEvent ?? false,
    p_mark_rejected: params.markRejected ?? false,
    p_reject_reason: params.rejectReason ?? undefined,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return {
      verifiedAt: null,
      lastEventAt: null,
      lastRejectedAt: null,
      lastRejectReason: null,
    };
  }
  const rec = data as Record<string, unknown>;
  return {
    verifiedAt: typeof rec.verified_at === "string" ? rec.verified_at : null,
    lastEventAt: typeof rec.last_event_at === "string" ? rec.last_event_at : null,
    lastRejectedAt:
      typeof rec.last_rejected_at === "string" ? rec.last_rejected_at : null,
    lastRejectReason:
      typeof rec.last_reject_reason === "string" ? rec.last_reject_reason : null,
  };
}

export async function purgeExpiredInboundWebhookEvents(
  batchLimit = 500,
  adminDb: AdminDbClient = createAdminClient()
): Promise<number> {
  const { data, error } = await adminDb.rpc(
    "instadm_purge_expired_inbound_events",
    {
      p_batch_limit: Math.min(Math.max(Math.trunc(batchLimit), 1), 2000),
    }
  );
  if (error) {
    throw error;
  }
  const parsed =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  return Number(parsed?.deleted_events ?? 0);
}

export async function listSanitizedWorkspaceEvents(
  params: {
    workspaceId: string;
    providerMode: WebhookProviderMode;
    connectionId?: string;
    status?: string;
    eventKind?: string;
    limit?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<SanitizedInboundEventRow[]> {
  const limit = Math.min(Math.max(Math.trunc(params.limit ?? 25), 1), 50);
  let query = adminDb
    .from("instadm_inbound_events")
    .select(SANITIZED_INBOUND_EVENT_COLUMNS)
    .eq("workspace_id", params.workspaceId)
    .eq("provider_mode", params.providerMode)
    .order("received_at", { ascending: false })
    .limit(limit);

  if (params.connectionId) {
    query = query.eq("connection_id", params.connectionId);
  }
  if (params.status) {
    query = query.eq("status", params.status);
  }
  if (params.eventKind) {
    query = query.eq("event_kind", params.eventKind);
  }

  const { data, error } = await query;
  if (error) {
    throw error;
  }
  return (data || []) as unknown as SanitizedInboundEventRow[];
}

export async function getSanitizedWorkspaceEventById(
  params: {
    workspaceId: string;
    providerMode: WebhookProviderMode;
    eventId: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<SanitizedInboundEventRow | null> {
  const { data, error } = await adminDb
    .from("instadm_inbound_events")
    .select(SANITIZED_INBOUND_EVENT_COLUMNS)
    .eq("id", params.eventId)
    .eq("workspace_id", params.workspaceId)
    .eq("provider_mode", params.providerMode)
    .maybeSingle();

  if (error) {
    throw error;
  }
  return (data as unknown as SanitizedInboundEventRow | null) ?? null;
}

export async function getChannelWebhookTelemetry(
  channelType: "instagram" | "tiktok" = "instagram",
  adminDb: AdminDbClient = createAdminClient()
) {
  const { data } = await adminDb
    .from("instadm_webhook_status")
    .select(
      "channel_type, verified_at, last_event_at, last_rejected_at, last_reject_reason, last_duplicate_at, total_received, total_enqueued, total_duplicates, total_ignored, total_rejected, updated_at"
    )
    .eq("channel_type", channelType)
    .maybeSingle();

  return data ?? null;
}
