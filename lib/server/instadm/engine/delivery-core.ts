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
import type { OutboundJobKind } from "../delivery/types";
import type { ProviderDispatchResult } from "../providers/types";

export interface LeasedOutboundJobInput {
  id: string;
  deliveryId: string;
  actionId: string | null;
  workspaceId: string;
  connectionId: string;
  jobKind: OutboundJobKind;
  jobContext: Record<string, unknown>;
  attemptCount: number;
  maxAttempts: number;
  deferralCount: number;
  leaseToken: string;
  fenceToken: number;
}

export type LeasedOutboundJobExecutionResult =
  | {
      status: "completed";
      outcome: "sent" | "awaiting_response" | "skipped" | "canceled" | "already_handled";
      deliveryStatus: string;
      deliveryStage: string;
      attemptId?: string | null;
      actionId?: string | null;
      providerMessageId?: string | null;
      lateAcceptanceSaved?: boolean;
      errorCode?: string | null;
      errorMessage?: string | null;
      queueSettledByRpc?: boolean;
    }
  | {
      status: "deferred";
      code: string;
      retryAfterSeconds: number;
      nextAvailableAtIso: string;
      queueSettledByRpc?: boolean;
    }
  | {
      status: "retry_scheduled";
      attemptId?: string | null;
      errorCode: string;
      errorMessage: string;
      retryAfterSeconds: number;
      queueSettledByRpc?: boolean;
    }
  | {
      status: "failed";
      attemptId?: string | null;
      errorCode: string;
      errorMessage: string;
      deliveryStatus: string;
      queueSettledByRpc?: boolean;
    }
  | {
      status: "outcome_unknown";
      attemptId?: string | null;
      errorCode: string;
      errorMessage: string;
      queueSettledByRpc?: boolean;
    }
  | {
      status: "lease_fenced";
      code: string;
    };

const TERMINAL_OR_LOCKED_STATUSES = new Set([
  "OUTCOME_UNKNOWN",
  "CANCELED",
  "FAILED",
  "SKIPPED",
  "SUPPRESSED",
  "EXPIRED",
]);

export function isDeliveryTerminalOrLocked(status: string): boolean {
  return TERMINAL_OR_LOCKED_STATUSES.has(status);
}

export function isMessagingEligibilityExpired(
  expiresAtIso: string | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!expiresAtIso) return false;
  const ms = Date.parse(expiresAtIso);
  if (Number.isNaN(ms)) return false;
  return ms <= nowMs;
}

export function getActiveCooldownRemainingSeconds(
  cooldownUntilIso: string | null | undefined,
  nowMs = Date.now()
): number | null {
  if (!cooldownUntilIso) return null;
  const ms = Date.parse(cooldownUntilIso);
  if (Number.isNaN(ms) || ms <= nowMs) return null;
  return Math.max(1, Math.min(Math.ceil((ms - nowMs) / 1000), 3600));
}

export function buildRecordOutcomeRpcFields(
  dispatchResult: ProviderDispatchResult,
  planMeta: {
    nextDeliveryStatus?: string;
    nextDeliveryStage?: string;
    incrementFollowPrompts?: boolean;
    renderedPayload?: Record<string, unknown>;
    publicReplySentAt?: string | null;
    publicReplyError?: string | null;
    isPublicReplyAction?: boolean;
  }
): {
  providerOutcome: ProviderDispatchResult["outcome"];
  nextDeliveryStatus?: string;
  nextDeliveryStage?: string;
  providerMessageId?: string;
  httpStatus?: number;
  errorCode?: string;
  errorSubcode?: string;
  errorMessage?: string;
  retryAfterSeconds: number;
  cooldownSeconds?: number;
  incrementFollowPrompts: boolean;
  needsReauth: boolean;
} {
  const retryAfter = dispatchResult.retryAfterSeconds ?? (dispatchResult.outcome === "rate_limited" ? 60 : 30);

  if (dispatchResult.outcome === "confirmed_acceptance") {
    return {
      providerOutcome: "confirmed_acceptance",
      nextDeliveryStatus: planMeta.isPublicReplyAction ? undefined : planMeta.nextDeliveryStatus,
      nextDeliveryStage: planMeta.isPublicReplyAction ? undefined : planMeta.nextDeliveryStage,
      providerMessageId: dispatchResult.providerMessageId ?? undefined,
      httpStatus: dispatchResult.httpStatus ?? 200,
      errorMessage: dispatchResult.sanitizedSummary,
      retryAfterSeconds: 30,
      incrementFollowPrompts: Boolean(planMeta.incrementFollowPrompts),
      needsReauth: false,
    };
  }

  return {
    providerOutcome: dispatchResult.outcome,
    httpStatus: dispatchResult.httpStatus ?? undefined,
    errorCode: dispatchResult.errorCode ?? undefined,
    errorSubcode: dispatchResult.errorSubcode ?? undefined,
    errorMessage: dispatchResult.sanitizedSummary,
    retryAfterSeconds: Math.min(Math.max(retryAfter, 1), 3600),
    cooldownSeconds: dispatchResult.cooldownSeconds ?? undefined,
    incrementFollowPrompts: false,
    needsReauth: dispatchResult.outcome === "auth_failure",
  };
}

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
