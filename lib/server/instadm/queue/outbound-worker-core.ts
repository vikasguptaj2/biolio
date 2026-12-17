/**
 * Pure outbound queue result classification helpers for Stage 6.11 worker loops.
 */

import type { DeliveryStepExecutionResult } from "../engine/delivery-core";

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
