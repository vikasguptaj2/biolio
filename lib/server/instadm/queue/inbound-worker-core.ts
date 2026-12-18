/**
 * Pure inbound job envelope extractor & execution result mapper (`node --test` safe).
 */

import type { NormalizedWebhookEvent } from "../webhooks/types";
import type { InboundJobExecutionResult } from "./types";

const VALID_KINDS = new Set(["comment", "message", "story_reply", "postback"]);

export function extractNormalizedEventFromQueuePayload(
  payload: Record<string, unknown> | null | undefined
): NormalizedWebhookEvent | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return null;
  }
  const normalized = payload.normalized;
  if (!normalized || typeof normalized !== "object" || Array.isArray(normalized)) {
    return null;
  }
  const obj = normalized as Record<string, unknown>;
  if (
    typeof obj.kind !== "string" ||
    !VALID_KINDS.has(obj.kind) ||
    typeof obj.externalAccountId !== "string" ||
    !obj.externalAccountId ||
    typeof obj.senderExternalId !== "string" ||
    !obj.senderExternalId
  ) {
    return null;
  }
  return normalized as NormalizedWebhookEvent;
}

export function mapInboundHandlerResultToJobOutcome(result: {
  handled: boolean;
  outcome: string;
}): InboundJobExecutionResult {
  if (result.handled) {
    return { outcome: "processed" };
  }
  return {
    outcome: "ignored",
    ignoreReason: result.outcome || "unhandled",
  };
}
