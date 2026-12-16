import type {
  NormalizedStoryReplyEvent,
  NormalizedWebhookEvent,
} from "../webhooks/types";

export function isStoryReplyEvent(
  event: NormalizedWebhookEvent
): event is NormalizedStoryReplyEvent {
  return event.kind === "story_reply";
}

export function extractStoryReplyContext(event: NormalizedStoryReplyEvent): {
  storyId: string;
  storyUrl: string | null;
  senderId: string;
  senderUsername: string | null;
  text: string;
} {
  return {
    storyId: event.storyId,
    storyUrl: event.storyUrl,
    senderId: event.senderExternalId,
    senderUsername: event.senderUsername,
    text: event.text,
  };
}
