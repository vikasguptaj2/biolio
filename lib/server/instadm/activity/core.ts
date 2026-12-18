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
  rule_version_id?: string | null;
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
  delivery_confirmation?: string | null;
  messaging_eligibility_expires_at?: string | null;
  reconciled_at?: string | null;
  reconciled_by?: string | null;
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
  action_state?: string | null;
  depends_on_action_id?: string | null;
  step_tag?: string | null;
  outcome: string;
  http_status: number | null;
  provider_message_id: string | null;
  provider_error_code: string | null;
  provider_error_subcode: string | null;
  response_summary: string | null;
  provider_accepted_at?: string | null;
  outcome_unknown_at?: string | null;
  dead_lettered_at?: string | null;
  canceled_at?: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface DeliverySendAttemptDto {
  id: string;
  deliveryId: string;
  actionId: string;
  attemptNumber: number;
  actionKind: string;
  providerMode: string;
  status: string;
  providerOutcome: string | null;
  httpStatus: number | null;
  providerMessageId: string | null;
  providerErrorCode: string | null;
  sanitizedSummary: string | null;
  reservedAt: string;
  dispatchingAt: string | null;
  completedAt: string | null;
  reconciledAt: string | null;
  reconciledReason: string | null;
}

export interface OperatorRecoveryAuditDto {
  id: string;
  operation: string;
  previousDeliveryState: string | null;
  newDeliveryState: string | null;
  previousActionState: string | null;
  newActionState: string | null;
  evidenceType: string | null;
  reason: string | null;
  createdAt: string;
}

export type ParsedDeliveryRecoveryInput =
  | {
      ok: true;
      action: "reconcile_unknown";
      attemptId: string;
      resolution: "confirmed_accepted" | "confirmed_not_sent";
      evidenceType: string;
      evidenceRef?: string;
      reason: string;
    }
  | {
      ok: true;
      action: "cancel_unsent";
      actionId: string;
      reason: string;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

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
      return { dbStatuses: ["FAILED", "OUTCOME_UNKNOWN", "EXPIRED"] };
    case "SKIPPED":
      return { dbStatuses: ["SKIPPED", "CANCELED", "SUPPRESSED"] };
    case "PLANNED":
    case "QUEUED":
    case "PROCESSING":
    case "AWAITING_RESPONSE":
    case "SUPPRESSED":
    case "EXPIRED":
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
      dbStatus === "SKIPPED" || dbStatus === "CANCELED" || dbStatus === "SUPPRESSED"
        ? row.last_error_code
        : null,
    errorCode:
      dbStatus === "FAILED" || dbStatus === "EXPIRED" || dbStatus === "OUTCOME_UNKNOWN"
        ? (row.last_error_code || (dbStatus === "OUTCOME_UNKNOWN" ? "OUTCOME_UNKNOWN" : null))
        : null,
    errorMessage: row.last_error_message ?? null,
    publicReplySent: Boolean(row.public_reply_sent_at),
    publicReplySentAt: row.public_reply_sent_at ?? null,
    publicReplyError: row.public_reply_error ?? null,
    attempts: Number(row.attempt_count || 0),
    ...(row.rule_version_id !== undefined
      ? { ruleVersionId: row.rule_version_id }
      : {}),
    ...(row.delivery_confirmation !== undefined
      ? { deliveryConfirmation: row.delivery_confirmation }
      : {}),
    ...(row.messaging_eligibility_expires_at !== undefined
      ? { messagingEligibilityExpiresAt: row.messaging_eligibility_expires_at }
      : {}),
    ...(row.reconciled_at !== undefined
      ? { reconciledAt: row.reconciled_at }
      : {}),
    ...(row.reconciled_by !== undefined
      ? { reconciledBy: row.reconciled_by }
      : {}),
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
    ...(row.action_state ? { actionState: row.action_state } : {}),
    ...(row.depends_on_action_id !== undefined
      ? { dependsOnActionId: row.depends_on_action_id }
      : {}),
    httpStatus: row.http_status,
    providerMessageId: row.provider_message_id,
    providerErrorCode: row.provider_error_code,
    providerErrorSubcode: row.provider_error_subcode,
    responseSummary: row.response_summary,
    ...(row.provider_accepted_at !== undefined
      ? { providerAcceptedAt: row.provider_accepted_at }
      : {}),
    ...(row.outcome_unknown_at !== undefined
      ? { outcomeUnknownAt: row.outcome_unknown_at }
      : {}),
    ...(row.dead_lettered_at !== undefined
      ? { deadLetteredAt: row.dead_lettered_at }
      : {}),
    ...(row.canceled_at !== undefined ? { canceledAt: row.canceled_at } : {}),
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

export function parseSendAttemptRpcPayload(raw: unknown): {
  sendAttempts: DeliverySendAttemptDto[];
  recoveryAudit: OperatorRecoveryAuditDto[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { sendAttempts: [], recoveryAudit: [] };
  }
  const root = raw as Record<string, unknown>;
  const attemptsRaw = Array.isArray(root.attempts) ? root.attempts : [];
  const auditRaw = Array.isArray(root.recovery_audit) ? root.recovery_audit : [];

  const sendAttempts: DeliverySendAttemptDto[] = attemptsRaw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === "object" && !Array.isArray(item))
    )
    .map((a) => ({
      id: String(a.id || ""),
      deliveryId: String(a.delivery_id || ""),
      actionId: String(a.action_id || ""),
      attemptNumber: Number(a.attempt_number ?? 1),
      actionKind: String(a.action_kind || ""),
      providerMode: String(a.provider_mode || ""),
      status: String(a.status || ""),
      providerOutcome:
        typeof a.provider_outcome === "string" ? a.provider_outcome : null,
      httpStatus: typeof a.http_status === "number" ? a.http_status : null,
      providerMessageId:
        typeof a.provider_message_id === "string" ? a.provider_message_id : null,
      providerErrorCode:
        typeof a.provider_error_code === "string" ? a.provider_error_code : null,
      sanitizedSummary:
        typeof a.sanitized_summary === "string" ? a.sanitized_summary : null,
      reservedAt: String(a.reserved_at || ""),
      dispatchingAt:
        typeof a.dispatching_at === "string" ? a.dispatching_at : null,
      completedAt: typeof a.completed_at === "string" ? a.completed_at : null,
      reconciledAt:
        typeof a.reconciled_at === "string" ? a.reconciled_at : null,
      reconciledReason:
        typeof a.reconciled_reason === "string" ? a.reconciled_reason : null,
    }));

  const recoveryAudit: OperatorRecoveryAuditDto[] = auditRaw
    .filter(
      (item): item is Record<string, unknown> =>
        Boolean(item && typeof item === "object" && !Array.isArray(item))
    )
    .map((r) => ({
      id: String(r.id || ""),
      operation: String(r.operation || ""),
      previousDeliveryState:
        typeof r.previous_delivery_state === "string"
          ? r.previous_delivery_state
          : null,
      newDeliveryState:
        typeof r.new_delivery_state === "string" ? r.new_delivery_state : null,
      previousActionState:
        typeof r.previous_action_state === "string"
          ? r.previous_action_state
          : null,
      newActionState:
        typeof r.new_action_state === "string" ? r.new_action_state : null,
      evidenceType:
        typeof r.evidence_type === "string" ? r.evidence_type : null,
      reason: typeof r.reason === "string" ? r.reason : null,
      createdAt: String(r.created_at || ""),
    }));

  return { sendAttempts, recoveryAudit };
}

export function normalizeDeliveryRecoveryRequest(
  rawBody: unknown
): ParsedDeliveryRecoveryInput {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: "Recovery payload must be a JSON object.",
    };
  }
  const body = rawBody as Record<string, unknown>;
  const action = typeof body.action === "string" ? body.action.trim() : "";

  if (action === "reconcile_unknown") {
    const attemptId =
      typeof body.attemptId === "string" ? body.attemptId.trim() : "";
    if (!UUID_RE.test(attemptId)) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        message: "attemptId must be a valid UUID.",
      };
    }
    const resolution = body.resolution;
    if (
      resolution !== "confirmed_accepted" &&
      resolution !== "confirmed_not_sent"
    ) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        message:
          "resolution must be 'confirmed_accepted' or 'confirmed_not_sent'.",
      };
    }
    const evidenceType =
      typeof body.evidenceType === "string" ? body.evidenceType.trim() : "";
    if (!evidenceType || evidenceType.length > 80) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        message: "evidenceType is required (1-80 characters).",
      };
    }
    const evidenceRef =
      typeof body.evidenceRef === "string" && body.evidenceRef.trim()
        ? body.evidenceRef.trim().slice(0, 160)
        : undefined;
    const reason =
      typeof body.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 400)
        : "Workspace operator reconciliation";
    return {
      ok: true,
      action,
      attemptId,
      resolution,
      evidenceType,
      evidenceRef,
      reason,
    };
  }

  if (action === "cancel_unsent") {
    const actionId =
      typeof body.actionId === "string" ? body.actionId.trim() : "";
    if (!UUID_RE.test(actionId)) {
      return {
        ok: false,
        code: "VALIDATION_FAILED",
        message: "actionId must be a valid UUID.",
      };
    }
    const reason =
      typeof body.reason === "string" && body.reason.trim()
        ? body.reason.trim().slice(0, 400)
        : "Canceled from workspace activity inspector";
    return {
      ok: true,
      action,
      actionId,
      reason,
    };
  }

  return {
    ok: false,
    code: "VALIDATION_FAILED",
    message: "action must be 'reconcile_unknown' or 'cancel_unsent'.",
  };
}
