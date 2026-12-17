export const WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
export const WEBHOOK_MAX_ENTRIES = 50;
export const WEBHOOK_MAX_ITEMS_PER_ENTRY = 200;
export const WEBHOOK_MAX_TOTAL_ENTRIES = 1000;
export const WEBHOOK_MAX_TOTAL_ITEMS = 2500;
export const WEBHOOK_ID_MAX_LENGTH = 256;
export const WEBHOOK_USERNAME_MAX_LENGTH = 64;
export const WEBHOOK_TEXT_MAX_LENGTH = 2200;
export const WEBHOOK_POSTBACK_PAYLOAD_MAX_LENGTH = 1000;
export const WEBHOOK_TITLE_MAX_LENGTH = 256;
export const WEBHOOK_RETENTION_DAYS = 30;

export type WebhookChannelType = "instagram";
export type WebhookProviderMode = "live" | "sandbox";
export type WebhookEventKind = "comment" | "message" | "story_reply" | "postback";

export interface NormalizedEventBase {
  channel: WebhookChannelType;
  kind: WebhookEventKind;
  externalAccountId: string;
  externalEventId: string | null;
  senderExternalId: string;
  senderUsername: string | null;
  eventOccurredAt: string | null;
}

export interface NormalizedCommentEvent extends NormalizedEventBase {
  kind: "comment";
  externalEventId: string;
  commentId: string;
  parentId: string | null;
  mediaId: string;
  mediaProductType: string | null;
  adId: string | null;
  originalMediaId: string | null;
  text: string;
}

export interface NormalizedMessageEvent extends NormalizedEventBase {
  kind: "message";
  messageMid: string | null;
  recipientExternalId: string;
  text: string;
  hasAttachments: boolean;
  attachmentTypes: string[];
}

export interface NormalizedStoryReplyEvent extends NormalizedEventBase {
  kind: "story_reply";
  messageMid: string | null;
  recipientExternalId: string;
  storyId: string;
  storyUrl: string | null;
  text: string;
  hasAttachments: boolean;
  attachmentTypes: string[];
}

export interface NormalizedPostbackEvent extends NormalizedEventBase {
  kind: "postback";
  source: "postback" | "quick_reply";
  messageMid: string | null;
  recipientExternalId: string;
  payload: string;
  title: string | null;
}

export type NormalizedWebhookEvent =
  | NormalizedCommentEvent
  | NormalizedMessageEvent
  | NormalizedStoryReplyEvent
  | NormalizedPostbackEvent;

export type WebhookIgnoreReason =
  | "unknown_object"
  | "unsupported_field"
  | "malformed_entry"
  | "malformed_item"
  | "missing_account_id"
  | "self_comment"
  | "account_echo_sender"
  | "message_echo"
  | "deleted_message"
  | "unsupported_message"
  | "attachment_only"
  | "empty_content"
  | "missing_identifier"
  | "batch_limit_exceeded"
  | "in_batch_duplicate"
  | "stale_event"
  | "unknown_account"
  | "connection_inactive"
  | "workspace_inactive"
  | "mode_mismatch"
  | "live_ingestion_paused"
  | "killswitch_active";

export interface IgnoredWebhookItem {
  reason: WebhookIgnoreReason;
  channelField: string | null;
  externalAccountId: string | null;
  externalEventId: string | null;
  eventKindHint: WebhookEventKind | null;
  summary: Record<string, unknown>;
}

export interface WebhookNormalizationResult {
  ok: boolean;
  object: string | null;
  events: NormalizedWebhookEvent[];
  ignored: IgnoredWebhookItem[];
  rawEntryCount: number;
  rawItemCount: number;
  batchTruncated: boolean;
}

export interface WebhookNormalizationOptions {
  maxEntries?: number;
  maxItemsPerEntry?: number;
  maxTotalEntries?: number;
  maxTotalItems?: number;
  maxAgeMs?: number;
  nowMs?: number;
}
