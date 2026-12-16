import type {
  NormalizedMessageEvent,
  NormalizedWebhookEvent,
} from "../webhooks/types";

export function isDirectMessageEvent(
  event: NormalizedWebhookEvent
): event is NormalizedMessageEvent {
  return event.kind === "message";
}

export function isIncomingEchoFlagged(messageObj: {
  is_echo?: unknown;
  is_deleted?: unknown;
  is_unsupported?: unknown;
}): "message_echo" | "deleted_message" | "unsupported_message" | null {
  if (messageObj.is_echo === true) return "message_echo";
  if (messageObj.is_deleted === true) return "deleted_message";
  if (messageObj.is_unsupported === true) return "unsupported_message";
  return null;
}

export function getMessageSenderContext(event: NormalizedMessageEvent): {
  senderId: string;
  senderUsername: string | null;
  recipientId: string;
  messageMid: string | null;
} {
  return {
    senderId: event.senderExternalId,
    senderUsername: event.senderUsername,
    recipientId: event.recipientExternalId,
    messageMid: event.messageMid,
  };
}
