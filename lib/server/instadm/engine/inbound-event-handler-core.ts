/**
 * Pure delivery-key, trigger normalization, and postback sender ownership helpers
 * for Stage 6.10 inbound event handling (`node --test` compatible).
 */

import type {
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryTriggerKind,
  ProviderModeFilter,
} from "../../../instadm/automation-schemas";
import type {
  NormalizedCommentEvent,
  NormalizedMessageEvent,
  NormalizedStoryReplyEvent,
} from "../webhooks/types";

export function buildOutboundDeliveryDedupKey(params: {
  providerMode: ProviderModeFilter;
  ruleId: string;
  triggerKind: DeliveryTriggerKind;
  externalEventId: string | null;
  inboundEventId: string;
}): string {
  const rawEventKey =
    (typeof params.externalEventId === "string" && params.externalEventId.trim()) ||
    params.inboundEventId;
  return `${params.providerMode}:${params.ruleId}:${params.triggerKind}:${rawEventKey}`.slice(
    0,
    256
  );
}

export function extractInboundTriggerDetails(
  event:
    | NormalizedCommentEvent
    | NormalizedMessageEvent
    | NormalizedStoryReplyEvent,
  inboundEventId: string
): {
  triggerKind: Extract<DeliveryTriggerKind, "comment" | "message" | "story_reply">;
  externalEventId: string;
  triggerText: string;
  senderExternalId: string;
  senderUsername: string | null;
} {
  return {
    triggerKind: event.kind,
    externalEventId:
      (typeof event.externalEventId === "string" && event.externalEventId.trim()) ||
      inboundEventId,
    triggerText: String(event.text || "").slice(0, 2200),
    senderExternalId: event.senderExternalId,
    senderUsername: event.senderUsername ?? null,
  };
}

export function verifyPostbackDeliveryOwnership(params: {
  delivery: {
    id: string;
    workspaceId: string;
    connectionId: string;
    contactExternalId: string;
    status: DbDeliveryStatus;
    stage: DbDeliveryStage;
  } | null;
  expectedWorkspaceId: string;
  expectedConnectionId: string;
  senderExternalId: string;
}): boolean {
  const d = params.delivery;
  if (!d) return false;
  if (d.workspaceId !== params.expectedWorkspaceId) return false;
  if (d.connectionId !== params.expectedConnectionId) return false;
  if (d.contactExternalId !== params.senderExternalId) return false;

  if (d.status === "AWAITING_RESPONSE") {
    return d.stage === "AWAITING_OPENING" || d.stage === "AWAITING_FOLLOW";
  }

  // Allow early interaction hold while opening/follow gate dispatch is still committing
  if (d.status === "PROCESSING") {
    return (
      d.stage === "PENDING" ||
      d.stage === "AWAITING_OPENING" ||
      d.stage === "AWAITING_FOLLOW"
    );
  }

  return false;
}
