import type {
  NormalizedCommentEvent,
  NormalizedWebhookEvent,
} from "../webhooks/types";

export function isCommentEvent(
  event: NormalizedWebhookEvent
): event is NormalizedCommentEvent {
  return event.kind === "comment";
}

export function isSelfCommentEvent(event: NormalizedCommentEvent): boolean {
  return event.senderExternalId === event.externalAccountId;
}

export function isAdCommentEvent(event: NormalizedCommentEvent): boolean {
  return Boolean(event.adId || event.originalMediaId);
}

/**
 * Resolves the authoritative target media ID for post-scope matching: Meta ad
 * comments include both the promoted post `original_media_id` and ad `media.id`.
 */
export function getEffectiveCommentMediaId(event: NormalizedCommentEvent): string {
  return event.originalMediaId || event.mediaId;
}

export function getCommentMediaCandidates(event: NormalizedCommentEvent): string[] {
  const candidates = new Set<string>();
  if (event.originalMediaId) candidates.add(event.originalMediaId);
  if (event.mediaId) candidates.add(event.mediaId);
  return [...candidates];
}
