import "server-only";
import type { Json } from "@/src/types/database.types";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import { getInstadmProviderEnv } from "@/lib/server/config/env";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadWebhookIngressFlags } from "./ingestion";
import {
  getChannelWebhookTelemetry,
  getSanitizedWorkspaceEventById,
  listSanitizedWorkspaceEvents,
} from "./repository";
import type { WebhookProviderMode } from "./types";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function assertUuid(raw: string, label = "ID"): string {
  const clean = raw.trim();
  if (!UUID_RE.test(clean)) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", `Invalid ${label} format.`);
  }
  return clean;
}

export interface SanitizedInboundEventDto {
  id: string;
  connectionId: string | null;
  providerMode: string;
  eventKind: string;
  externalEventId: string | null;
  correlationId: string;
  signatureVerified: boolean;
  status: string;
  duplicateCount: number;
  lastDuplicateAt: string | null;
  ignoreReason: string | null;
  payloadSummary: Json;
  eventOccurredAt: string | null;
  receivedAt: string;
  processedAt: string | null;
}

function toDto(row: {
  id: string;
  connection_id: string | null;
  provider_mode: string;
  event_kind: string;
  external_event_id: string;
  correlation_id: string;
  signature_verified: boolean;
  status: string;
  duplicate_count: number;
  last_duplicate_at: string | null;
  ignore_reason: string | null;
  payload_summary: Json;
  event_occurred_at: string | null;
  received_at: string;
  processed_at: string | null;
}): SanitizedInboundEventDto {
  return {
    id: row.id,
    connectionId: row.connection_id,
    providerMode: row.provider_mode,
    eventKind: row.event_kind,
    externalEventId: row.external_event_id || null,
    correlationId: row.correlation_id,
    signatureVerified: row.signature_verified,
    status: row.status,
    duplicateCount: row.duplicate_count,
    lastDuplicateAt: row.last_duplicate_at,
    ignoreReason: row.ignore_reason,
    payloadSummary: row.payload_summary,
    eventOccurredAt: row.event_occurred_at,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
  };
}

export interface ConnectionWebhookDiagnosticsDto {
  connectionId: string;
  username: string;
  providerMode: WebhookProviderMode;
  status: string;
  isPaused: boolean;
  webhookSubscribed: boolean;
  webhookSubscribedAt: string | null;
  webhookSubscriptionError: string | null;
  lastWebhookReceivedAt: string | null;
  lastWebhookError: string | null;
  lastWebhookErrorAt: string | null;
  counters: {
    received: number;
    enqueued: number;
    duplicates: number;
    ignored: number;
    failedEvents: number;
    pendingJobs: number;
    deadLetterJobs: number;
  };
  channelWebhook: {
    verifiedAt: string | null;
    lastEventAt: string | null;
    lastRejectedAt: string | null;
  };
  warnings: string[];
  recentEvents: SanitizedInboundEventDto[];
}

export async function getConnectionWebhookDiagnostics(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string
): Promise<ConnectionWebhookDiagnosticsDto> {
  const connectionId = assertUuid(rawConnectionId, "connectionId");
  const adminDb = createAdminClient();
  const modeFilter: WebhookProviderMode = operatingModeToProviderModeStrict(ctx.mode);

  const { data: conn, error } = await adminDb
    .from("instagram_connections")
    .select(
      "id, workspace_id, provider_mode, ig_username, status, is_paused, disconnected_at, webhook_subscribed, webhook_subscribed_at, webhook_subscription_error, last_webhook_received_at, last_webhook_error, last_webhook_error_at, webhook_events_received, webhook_events_enqueued, webhook_duplicates_suppressed, webhook_events_ignored"
    )
    .eq("id", connectionId)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (error) {
    throw new RouteAccessError(
      503,
      "ACCOUNT_LOOKUP_FAILED",
      "Temporary database failure loading Instagram account diagnostics."
    );
  }

  if (
    !conn ||
    conn.disconnected_at !== null ||
    conn.status === "not_connected"
  ) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  if (conn.provider_mode !== modeFilter) {
    throw new RouteAccessError(
      409,
      "MODE_MISMATCH",
      `Account belongs to ${conn.provider_mode} mode while workspace is operating in ${modeFilter}.`
    );
  }

  const [
    recentRows,
    failedCountRes,
    channelStatus,
    queueSummaryRes,
    flagsRes,
  ] = await Promise.all([
    listSanitizedWorkspaceEvents(
      {
        workspaceId: ctx.workspaceId,
        providerMode: modeFilter,
        connectionId,
        limit: 15,
      },
      adminDb
    ),
    adminDb
      .from("instadm_inbound_events")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", ctx.workspaceId)
      .eq("connection_id", connectionId)
      .eq("provider_mode", modeFilter)
      .eq("status", "failed"),
    getChannelWebhookTelemetry("instagram", adminDb),
    adminDb.rpc("instadm_get_workspace_queue_summary", {
      p_workspace_id: ctx.workspaceId,
      p_provider_mode: modeFilter,
    }),
    loadWebhookIngressFlags(adminDb),
  ]);

  const queueObj =
    queueSummaryRes.data &&
    typeof queueSummaryRes.data === "object" &&
    !Array.isArray(queueSummaryRes.data)
      ? (queueSummaryRes.data as Record<string, unknown>)
      : {};
  const inboundQueueObj =
    queueObj.inbound_queue && typeof queueObj.inbound_queue === "object"
      ? (queueObj.inbound_queue as Record<string, unknown>)
      : {};
  const pendingJobs = Number(inboundQueueObj.pending_total ?? 0);
  const deadLetterJobs = Number(inboundQueueObj.dead_letter ?? 0);

  const env = getInstadmProviderEnv();
  const warnings: string[] = [];

  if (modeFilter === "live") {
    if (!env.webhookVerifyToken) {
      warnings.push("INSTAGRAM_WEBHOOK_VERIFY_TOKEN is not configured.");
    }
    if (!env.instagramAppSecret) {
      warnings.push("INSTAGRAM_APP_SECRET is not configured for HMAC signature verification.");
    }
    if (!conn.webhook_subscribed) {
      warnings.push("Meta webhook subscription is not marked active for this account.");
    }
    if (!flagsRes.flags.instagramWebhookIngestionEnabled) {
      warnings.push("Live webhook ingestion flag is paused while Biolio Bio V1.0 pilot guardrails remain active.");
    }
  }
  if (conn.is_paused) {
    warnings.push("Account is paused — incoming events will be recorded as ignored until resumed.");
  }
  if (deadLetterJobs > 0) {
    warnings.push(`${deadLetterJobs} inbound queue job(s) reached dead-letter and await operator inspection.`);
  }

  return {
    connectionId: conn.id,
    username: conn.ig_username,
    providerMode: modeFilter,
    status: conn.status,
    isPaused: conn.is_paused,
    webhookSubscribed: conn.webhook_subscribed,
    webhookSubscribedAt: conn.webhook_subscribed_at,
    webhookSubscriptionError: conn.webhook_subscription_error,
    lastWebhookReceivedAt: conn.last_webhook_received_at,
    lastWebhookError: conn.last_webhook_error,
    lastWebhookErrorAt: conn.last_webhook_error_at,
    counters: {
      received: conn.webhook_events_received,
      enqueued: conn.webhook_events_enqueued,
      duplicates: conn.webhook_duplicates_suppressed,
      ignored: conn.webhook_events_ignored,
      failedEvents: failedCountRes.count ?? 0,
      pendingJobs,
      deadLetterJobs,
    },
    channelWebhook: {
      verifiedAt: channelStatus?.verified_at ?? null,
      lastEventAt: channelStatus?.last_event_at ?? null,
      lastRejectedAt: channelStatus?.last_rejected_at ?? null,
    },
    warnings,
    recentEvents: recentRows.map(toDto),
  };
}

export async function listWorkspaceWebhookEvents(
  ctx: InstadmAuthorizedContext,
  options?: {
    connectionId?: string;
    status?: string;
    eventKind?: string;
    limit?: number;
  }
): Promise<SanitizedInboundEventDto[]> {
  const connectionId = options?.connectionId
    ? assertUuid(options.connectionId, "connectionId")
    : undefined;
  const rows = await listSanitizedWorkspaceEvents({
    workspaceId: ctx.workspaceId,
    providerMode: operatingModeToProviderModeStrict(ctx.mode),
    connectionId,
    status: options?.status?.trim() || undefined,
    eventKind: options?.eventKind?.trim() || undefined,
    limit: options?.limit,
  });
  return rows.map(toDto);
}

export async function getWorkspaceWebhookEventDetail(
  ctx: InstadmAuthorizedContext,
  rawEventId: string
): Promise<SanitizedInboundEventDto> {
  const eventId = assertUuid(rawEventId, "eventId");
  const row = await getSanitizedWorkspaceEventById({
    workspaceId: ctx.workspaceId,
    providerMode: operatingModeToProviderModeStrict(ctx.mode),
    eventId,
  });
  if (!row) {
    throw new RouteAccessError(404, "NOT_FOUND", "Inbound event not found.");
  }
  return toDto(row);
}
