/**
 * Pure delivery execution state validation, failure mapping, and idempotency
 * key helpers shared between Next.js `delivery-service.ts` and `node --test`.
 */

import type {
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryActionKind,
  DeliveryActionOutcome,
} from "../../../instadm/automation-schemas";

export type DeliveryLoadCheckResult =
  | { proceed: true }
  | {
      proceed: false;
      reason: "ALREADY_HANDLED" | "CHANNEL_INACTIVE" | "AUTOMATION_PAUSED";
    };

export function validateDeliveryPreconditions(params: {
  step: "start" | "postback";
  deliveryStatus: DbDeliveryStatus;
  connectionStatus: string;
  connectionDisconnectedAt: string | null;
  connectionPaused: boolean;
  ruleStatus: string | null;
}): DeliveryLoadCheckResult {
  const allowedStatuses: readonly DbDeliveryStatus[] =
    params.step === "start" ? ["QUEUED", "PROCESSING"] : ["AWAITING_RESPONSE"];

  if (!allowedStatuses.includes(params.deliveryStatus)) {
    return { proceed: false, reason: "ALREADY_HANDLED" };
  }

  if (
    params.connectionDisconnectedAt !== null ||
    params.connectionStatus !== "connected" ||
    params.connectionPaused
  ) {
    return { proceed: false, reason: "CHANNEL_INACTIVE" };
  }

  if (params.step === "start" && params.ruleStatus !== "ACTIVE") {
    return { proceed: false, reason: "AUTOMATION_PAUSED" };
  }

  return { proceed: true };
}

export function buildDeliveryActionIdempotencyKey(params: {
  deliveryId: string;
  actionKind: DeliveryActionKind;
  stepTag: string;
  attemptNumber: number;
}): string {
  const cleanTag = (params.stepTag || "default").replace(/[^A-Za-z0-9:_-]/g, "_");
  return `${params.deliveryId}:${params.actionKind}:${cleanTag}:a${Math.max(1, Math.trunc(params.attemptNumber))}`.slice(
    0,
    256
  );
}

/**
 * Releases the rolling hourly private-reply slot ONLY when Meta rejected the
 * send deterministically (never on transient network errors or outcome_unknown
 * where Meta may still have accepted/processed the reply).
 */
export function shouldReleasePrivateReplySlotOnError(
  errorKind: string | null | undefined
): boolean {
  if (!errorKind) return false;
  return errorKind !== "transient" && errorKind !== "outcome_unknown";
}

export function mapFailureToDeliveryAndActionOutcomes(classification: {
  category: string;
  retryable: boolean;
  outcomeUnknown: boolean;
}): {
  jobOutcome: "transient_error" | "permanent_error" | "outcome_unknown";
  actionOutcome: DeliveryActionOutcome;
  needsReauth: boolean;
} {
  if (classification.outcomeUnknown || classification.category === "outcome_unknown") {
    return {
      jobOutcome: "outcome_unknown",
      actionOutcome: "outcome_unknown",
      needsReauth: false,
    };
  }
  if (classification.category === "rate_limit") {
    return {
      jobOutcome: "transient_error",
      actionOutcome: "rate_limited",
      needsReauth: false,
    };
  }
  if (classification.retryable) {
    return {
      jobOutcome: "transient_error",
      actionOutcome: "transient_error",
      needsReauth: false,
    };
  }
  return {
    jobOutcome: "permanent_error",
    actionOutcome: "permanent_error",
    needsReauth: classification.category === "auth",
  };
}

export type DeliveryStepExecutionResult =
  | {
      status: "completed";
      outcome: "sent" | "awaiting_response" | "skipped" | "canceled";
      deliveryStatus: DbDeliveryStatus;
      deliveryStage: DbDeliveryStage;
      providerMessageId?: string | null;
      incrementFollowPrompts?: boolean;
      publicReplySentAt?: string | null;
      publicReplyError?: string | null;
      renderedPayload?: Record<string, unknown> | null;
      errorCode?: string | null;
      errorMessage?: string | null;
    }
  | {
      status: "rate_limited";
      nextAvailableAtIso: string;
      retryAfterSeconds: number;
    }
  | {
      status: "failed";
      outcome: "transient_error" | "permanent_error" | "outcome_unknown";
      errorCode: string;
      errorMessage: string;
      retryAfterSeconds?: number | null;
    };
