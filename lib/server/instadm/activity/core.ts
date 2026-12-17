/**
 * Pure delivery activity DTO mapper, display-status filter translation, and
 * keyset cursor filter helpers (`node --test` safe).
 */

import type {
  CursorPosition,
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryActionDto,
  DeliveryActionKind,
  DeliveryActionOutcome,
  DeliveryDto,
  DeliveryTriggerKind,
  DisplayDeliveryStatusDto,
  ProviderModeFilter,
} from "../../../instadm/automation-schemas";

export interface DeliveryRowLike {
  id: string;
  workspace_id: string;
  connection_id: string;
  rule_id: string | null;
  contact_id: string | null;
  contact_external_id: string;
  trigger_kind: string;
  matched_keyword: string | null;
  trigger_text?: string | null;
  status: string;
  stage: string;
  follow_prompts?: number | null;
  last_error_code: string | null;
  last_error_message: string | null;
  public_reply_sent_at?: string | null;
  public_reply_error?: string | null;
  attempt_count: number;
  created_at: string;
  sent_at: string | null;
  failed_at?: string | null;
}

export interface DeliveryActionRowLike {
  id: string;
  delivery_id: string;
  attempt_number: number;
  action_kind: string;
  step_tag?: string | null;
  outcome: string;
  http_status: number | null;
  provider_message_id: string | null;
  provider_error_code: string | null;
  provider_error_subcode: string | null;
  response_summary: string | null;
  created_at: string;
  completed_at: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildDeliveryCursorFilter(cursor: CursorPosition): string {
  if (!UUID_RE.test(cursor.id)) {
    throw new Error("INVALID_ACTIVITY_CURSOR_ID");
  }
  const ms = Date.parse(cursor.sortAt);
  if (!Number.isFinite(ms)) {
    throw new Error("INVALID_ACTIVITY_CURSOR_TIMESTAMP");
  }
  const ts = new Date(ms).toISOString();
  return `created_at.lt.${ts},and(created_at.eq.${ts},id.lt.${cursor.id})`;
}

export function resolveActivityDbStatusFilter(
  filter: DisplayDeliveryStatusDto | DbDeliveryStatus
): {
  dbStatuses: DbDeliveryStatus[];
  stage?: DbDeliveryStage;
} {
  switch (filter) {
    case "PENDING":
      return { dbStatuses: ["QUEUED", "PROCESSING"] };
    case "AWAITING_TAP":
      return { dbStatuses: ["AWAITING_RESPONSE"], stage: "AWAITING_OPENING" };
    case "AWAITING_FOLLOW":
      return { dbStatuses: ["AWAITING_RESPONSE"], stage: "AWAITING_FOLLOW" };
    case "SENT":
      return { dbStatuses: ["SENT"] };
    case "FAILED":
      return { dbStatuses: ["FAILED", "OUTCOME_UNKNOWN"] };
    case "SKIPPED":
      return { dbStatuses: ["SKIPPED", "CANCELED"] };
    case "QUEUED":
    case "PROCESSING":
    case "AWAITING_RESPONSE":
    case "OUTCOME_UNKNOWN":
    case "CANCELED":
      return { dbStatuses: [filter] };
  }
}

export function parseDeliveryRowToDto(
  row: DeliveryRowLike,
  deps: {
    mapDisplayStatus: (
      dbStatus: DbDeliveryStatus,
      stage: DbDeliveryStage
    ) => DisplayDeliveryStatusDto;
    ruleName?: string | null;
    contactUsername?: string | null;
    channelUsername?: string | null;
    providerMode?: ProviderModeFilter;
  }
): DeliveryDto {
  const dbStatus = row.status as DbDeliveryStatus;
  const stage = row.stage as DbDeliveryStage;
  const displayStatus = deps.mapDisplayStatus(dbStatus, stage);

  return {
    id: row.id,
    automationId: row.rule_id,
    automationName: deps?.ruleName || "Deleted automation",
    channelId: row.connection_id,
    channelUsername: deps?.channelUsername ?? null,
    providerMode: deps?.providerMode ?? "sandbox",
    triggerKind: row.trigger_kind as DeliveryTriggerKind,
    contact: {
      id: row.contact_id,
      externalId: row.contact_external_id,
      username: deps?.contactUsername ?? null,
    },
    triggerText: row.trigger_text ?? "",
    matchedKeyword: row.matched_keyword,
    status: displayStatus,
    dbStatus,
    stage,
    followPrompts: Number(row.follow_prompts || 0),
    skipReason:
      dbStatus === "SKIPPED" || dbStatus === "CANCELED"
        ? row.last_error_code
        : null,
    errorCode:
      dbStatus === "FAILED" || dbStatus === "OUTCOME_UNKNOWN"
        ? (row.last_error_code || (dbStatus === "OUTCOME_UNKNOWN" ? "OUTCOME_UNKNOWN" : null))
        : null,
    errorMessage: row.last_error_message ?? null,
    publicReplySent: Boolean(row.public_reply_sent_at),
    publicReplySentAt: row.public_reply_sent_at ?? null,
    publicReplyError: row.public_reply_error ?? null,
    attempts: Number(row.attempt_count || 0),
    createdAt: row.created_at,
    sentAt: row.sent_at ?? null,
    failedAt: row.failed_at ?? null,
  };
}

export function parseDeliveryActionRowToDto(
  row: DeliveryActionRowLike
): DeliveryActionDto {
  return {
    id: row.id,
    deliveryId: row.delivery_id,
    attemptNumber: Number(row.attempt_number || 1),
    actionKind: row.action_kind as DeliveryActionKind,
    stepTag: row.step_tag || "default",
    outcome: row.outcome as DeliveryActionOutcome,
    httpStatus: row.http_status,
    providerMessageId: row.provider_message_id,
    providerErrorCode: row.provider_error_code,
    providerErrorSubcode: row.provider_error_subcode,
    responseSummary: row.response_summary,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}
