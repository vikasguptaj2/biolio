import type {
  NormalizedPostbackEvent,
  NormalizedWebhookEvent,
} from "../webhooks/types";

export function isPostbackEvent(
  event: NormalizedWebhookEvent
): event is NormalizedPostbackEvent {
  return event.kind === "postback";
}

export function isQuickReplyPostback(event: NormalizedPostbackEvent): boolean {
  return event.source === "quick_reply";
}

export function extractPostbackToken(event: NormalizedPostbackEvent): {
  source: "postback" | "quick_reply";
  payload: string;
  title: string | null;
  messageMid: string | null;
} {
  return {
    source: event.source,
    payload: event.payload,
    title: event.title,
    messageMid: event.messageMid,
  };
}
