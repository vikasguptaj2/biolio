/**
 * Pure outbound queue result classification helpers for Phase 6–7 worker loops.
 */

import type { OutboundJobKind } from "../delivery/types";
import type {
  DeliveryStepExecutionResult,
  LeasedOutboundJobExecutionResult,
} from "../engine/delivery-core";

export function parseOutboundJobKind(raw: unknown): OutboundJobKind {
  switch (raw) {
    case "postback":
    case "action_step":
    case "public_reply":
    case "start":
      return raw;
    default:
      return "start";
  }
}

export interface OutboundBatchSummary {
  allowed: boolean;
  denialCode: string | null;
  claimed: number;
  sent: number;
  awaitingResponse: number;
  skipped: number;
  rateLimitedDeferred: number;
  retried: number;
  deadLettered: number;
  outcomeUnknown: number;
  leaseFenced?: number;
  lateAcceptanceSaved?: number;
}

export function createEmptyOutboundBatchSummary(
  allowed: boolean,
  denialCode: string | null
): OutboundBatchSummary {
  return {
    allowed,
    denialCode,
    claimed: 0,
    sent: 0,
    awaitingResponse: 0,
    skipped: 0,
    rateLimitedDeferred: 0,
    retried: 0,
    deadLettered: 0,
    outcomeUnknown: 0,
    leaseFenced: 0,
    lateAcceptanceSaved: 0,
  };
}

export function tallyCompletedDeliveryOutcome(
  summary: OutboundBatchSummary,
  result: Extract<DeliveryStepExecutionResult, { status: "completed" }>
): void {
  if (result.outcome === "sent") {
    summary.sent += 1;
  } else if (result.outcome === "awaiting_response") {
    summary.awaitingResponse += 1;
  } else {
    summary.skipped += 1;
  }
}

export function tallyFailedDeliveryOutcome(
  summary: OutboundBatchSummary,
  outcome: "transient_error" | "permanent_error" | "outcome_unknown",
  attemptCount: number,
  maxAttempts: number
): void {
  if (outcome === "outcome_unknown") {
    summary.outcomeUnknown += 1;
  } else if (outcome === "permanent_error" || attemptCount >= maxAttempts) {
    summary.deadLettered += 1;
  } else {
    summary.retried += 1;
  }
}

export function tallyLeasedExecutionOutcome(
  summary: OutboundBatchSummary,
  result: LeasedOutboundJobExecutionResult
): void {
  switch (result.status) {
    case "completed": {
      if (result.lateAcceptanceSaved) {
        summary.lateAcceptanceSaved = (summary.lateAcceptanceSaved ?? 0) + 1;
      }
      if (result.outcome === "sent") {
        summary.sent += 1;
      } else if (result.outcome === "awaiting_response") {
        summary.awaitingResponse += 1;
      } else {
        summary.skipped += 1;
      }
      break;
    }
    case "deferred": {
      summary.rateLimitedDeferred += 1;
      break;
    }
    case "retry_scheduled": {
      summary.retried += 1;
      break;
    }
    case "failed": {
      summary.deadLettered += 1;
      break;
    }
    case "outcome_unknown": {
      summary.outcomeUnknown += 1;
      break;
    }
    case "lease_fenced": {
      summary.leaseFenced = (summary.leaseFenced ?? 0) + 1;
      break;
    }
  }
}

export function resolveAbortDenialCode(
  signal?: { aborted: boolean } | null
): string | null {
  return signal?.aborted ? "WORKER_SHUTTING_DOWN" : null;
}

/**
 * Translates TS/API operator reconciliation resolutions into the PostgreSQL
 * `instadm_operator_reconcile_attempt` `p_resolution` enum values.
 */
export function mapOperatorResolutionToSql(
  resolution: "confirmed_accepted" | "confirmed_not_sent"
): "reconcile_accepted" | "reconcile_unsent" {
  return resolution === "confirmed_accepted"
    ? "reconcile_accepted"
    : "reconcile_unsent";
}
