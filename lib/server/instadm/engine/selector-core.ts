/**
 * Pure event-to-candidate adapters for Stage 6.7 automation selection.
 * Keeps zero runtime local `.ts` imports so `node --test` and Next.js share parity.
 */

import type {
  AutomationDto,
  TriggerTypeDto,
} from "../../../instadm/automation-schemas";
import type {
  ConversaCandidateAutomation,
  ConversaMatchMode,
  ConversaPostScope,
} from "../../instagram/conversa-core";
import type {
  NormalizedCommentEvent,
  NormalizedMessageEvent,
  NormalizedStoryReplyEvent,
} from "../webhooks/types";

export interface SelectableAutomationCandidate
  extends ConversaCandidateAutomation {
  automation: AutomationDto;
}

export function mapWebhookEventKindToTriggerType(
  kind: "comment" | "message" | "story_reply"
): TriggerTypeDto {
  return kind === "comment" ? "COMMENT" : "MESSAGE";
}

export function extractCommentMediaCandidatesForSelection(
  event: Pick<NormalizedCommentEvent, "mediaId" | "originalMediaId">
): string[] {
  const candidates = new Set<string>();
  const orig =
    typeof event.originalMediaId === "string" ? event.originalMediaId.trim() : "";
  const media = typeof event.mediaId === "string" ? event.mediaId.trim() : "";
  if (orig) candidates.add(orig);
  if (media) candidates.add(media);
  return [...candidates];
}

export function extractEffectiveMediaIdForScopeResolution(
  event: Pick<NormalizedCommentEvent, "mediaId" | "originalMediaId">
): string {
  const orig =
    typeof event.originalMediaId === "string" ? event.originalMediaId.trim() : "";
  const media = typeof event.mediaId === "string" ? event.mediaId.trim() : "";
  return orig || media;
}

export function toSelectableAutomationCandidate(
  automation: AutomationDto
): SelectableAutomationCandidate {
  const mediaIds =
    automation.targetMediaIds.length > 0
      ? automation.targetMediaIds
      : automation.mediaIds;

  return {
    id: automation.id,
    postScope: automation.postScope as ConversaPostScope,
    mediaIds: [...mediaIds],
    scopeResolvedAt: automation.scopeResolvedAt
      ? new Date(automation.scopeResolvedAt)
      : null,
    matchMode: automation.matchMode as ConversaMatchMode,
    keywords: [...automation.keywords],
    wholeWord: automation.wholeWord,
    createdAt: new Date(automation.createdAt),
    automation,
  };
}

export function buildSelectorEventInput(
  event:
    | NormalizedCommentEvent
    | NormalizedMessageEvent
    | NormalizedStoryReplyEvent
): {
  triggerType: TriggerTypeDto;
  text: string;
  mediaIds?: string[];
  preferredScopeMediaId: string | null;
} {
  if (event.kind === "comment") {
    return {
      triggerType: "COMMENT",
      text: event.text,
      mediaIds: extractCommentMediaCandidatesForSelection(event),
      preferredScopeMediaId: extractEffectiveMediaIdForScopeResolution(event),
    };
  }
  return {
    triggerType: "MESSAGE",
    text: event.text,
    mediaIds: undefined,
    preferredScopeMediaId: null,
  };
}
