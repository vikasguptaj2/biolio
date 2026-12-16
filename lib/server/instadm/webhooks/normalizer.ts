import type {
  IgnoredWebhookItem,
  NormalizedCommentEvent,
  NormalizedMessageEvent,
  NormalizedPostbackEvent,
  NormalizedStoryReplyEvent,
  NormalizedWebhookEvent,
  WEBHOOK_ID_MAX_LENGTH,
  WEBHOOK_MAX_ENTRIES,
  WEBHOOK_MAX_ITEMS_PER_ENTRY,
  WEBHOOK_POSTBACK_PAYLOAD_MAX_LENGTH,
  WEBHOOK_TEXT_MAX_LENGTH,
  WEBHOOK_TITLE_MAX_LENGTH,
  WEBHOOK_USERNAME_MAX_LENGTH,
  WebhookNormalizationOptions,
  WebhookNormalizationResult,
} from "./types";

const LIMITS: {
  maxEntries: typeof WEBHOOK_MAX_ENTRIES;
  maxItemsPerEntry: typeof WEBHOOK_MAX_ITEMS_PER_ENTRY;
  idMaxLength: typeof WEBHOOK_ID_MAX_LENGTH;
  usernameMaxLength: typeof WEBHOOK_USERNAME_MAX_LENGTH;
  textMaxLength: typeof WEBHOOK_TEXT_MAX_LENGTH;
  postbackPayloadMaxLength: typeof WEBHOOK_POSTBACK_PAYLOAD_MAX_LENGTH;
  titleMaxLength: typeof WEBHOOK_TITLE_MAX_LENGTH;
} = {
  maxEntries: 50,
  maxItemsPerEntry: 200,
  idMaxLength: 256,
  usernameMaxLength: 64,
  textMaxLength: 2200,
  postbackPayloadMaxLength: 1000,
  titleMaxLength: 256,
};

function asPlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asBoundedString(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

function parseMetaTimestampIso(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // Meta comment timestamps (`created_time`) and `entry.time` use Unix seconds
    // (~1e9), while `messaging.timestamp` uses milliseconds (~1e12).
    const ms = raw < 10_000_000_000 ? raw * 1000 : raw;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      return parseMetaTimestampIso(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }
  return null;
}

function isStaleEvent(
  eventOccurredAt: string | null,
  options?: WebhookNormalizationOptions
): boolean {
  if (!eventOccurredAt || !options?.maxAgeMs || options.maxAgeMs <= 0) {
    return false;
  }
  const occurredMs = Date.parse(eventOccurredAt);
  if (Number.isNaN(occurredMs)) return false;
  const nowMs = options.nowMs ?? Date.now();
  return nowMs - occurredMs > options.maxAgeMs;
}

function buildCommentEvent(
  accountId: string,
  entryTimeIso: string | null,
  changeValue: Record<string, unknown>,
  ignored: IgnoredWebhookItem[]
): NormalizedCommentEvent | null {
  const commentId = asBoundedString(changeValue.id, LIMITS.idMaxLength);
  const fromObj = asPlainObject(changeValue.from);
  const senderId = asBoundedString(fromObj?.id, LIMITS.idMaxLength);
  const senderUsername = asBoundedString(fromObj?.username, LIMITS.usernameMaxLength);
  const text = asBoundedString(changeValue.text, LIMITS.textMaxLength);
  const mediaObj = asPlainObject(changeValue.media);
  const mediaId = asBoundedString(mediaObj?.id, LIMITS.idMaxLength);

  if (!commentId || !senderId || !mediaId) {
    ignored.push({
      reason: "malformed_item",
      channelField: "comments",
      externalAccountId: accountId,
      externalEventId: commentId,
      eventKindHint: "comment",
      summary: {
        hasCommentId: Boolean(commentId),
        hasSenderId: Boolean(senderId),
        hasMediaId: Boolean(mediaId),
      },
    });
    return null;
  }

  if (senderId === accountId) {
    ignored.push({
      reason: "self_comment",
      channelField: "comments",
      externalAccountId: accountId,
      externalEventId: commentId,
      eventKindHint: "comment",
      summary: { commentId, mediaId },
    });
    return null;
  }

  if (!text) {
    ignored.push({
      reason: "empty_content",
      channelField: "comments",
      externalAccountId: accountId,
      externalEventId: commentId,
      eventKindHint: "comment",
      summary: { commentId, mediaId },
    });
    return null;
  }

  return {
    channel: "instagram",
    kind: "comment",
    externalAccountId: accountId,
    externalEventId: commentId,
    commentId,
    parentId: asBoundedString(changeValue.parent_id, LIMITS.idMaxLength),
    mediaId,
    mediaProductType: asBoundedString(mediaObj?.media_product_type, 64),
    adId: asBoundedString(mediaObj?.ad_id, LIMITS.idMaxLength),
    originalMediaId: asBoundedString(mediaObj?.original_media_id, LIMITS.idMaxLength),
    senderExternalId: senderId,
    senderUsername,
    text,
    eventOccurredAt:
      parseMetaTimestampIso(changeValue.created_time) ?? entryTimeIso,
  };
}

function extractAttachmentTypes(msgObj: Record<string, unknown>): string[] {
  const raw = msgObj.attachments;
  if (!Array.isArray(raw)) return [];
  const types: string[] = [];
  for (const att of raw) {
    const rec = asPlainObject(att);
    const t = asBoundedString(rec?.type, 40);
    if (t) types.push(t);
    else if (rec) types.push("unknown");
  }
  return types;
}

function buildMessagingEvent(
  accountId: string,
  entryTimeIso: string | null,
  item: Record<string, unknown>,
  ignored: IgnoredWebhookItem[]
):
  | NormalizedMessageEvent
  | NormalizedStoryReplyEvent
  | NormalizedPostbackEvent
  | null {
  const senderObj = asPlainObject(item.sender);
  const recipientObj = asPlainObject(item.recipient);
  const senderId = asBoundedString(senderObj?.id, LIMITS.idMaxLength);
  const recipientId = asBoundedString(recipientObj?.id, LIMITS.idMaxLength) || accountId;
  const senderUsername = asBoundedString(senderObj?.username, LIMITS.usernameMaxLength);
  const eventOccurredAt = parseMetaTimestampIso(item.timestamp) ?? entryTimeIso;

  if (!senderId) {
    ignored.push({
      reason: "malformed_item",
      channelField: "messages",
      externalAccountId: accountId,
      externalEventId: null,
      eventKindHint: null,
      summary: { missingSender: true },
    });
    return null;
  }

  if (senderId === accountId) {
    ignored.push({
      reason: "account_echo_sender",
      channelField: "messages",
      externalAccountId: accountId,
      externalEventId: asBoundedString(
        asPlainObject(item.message)?.mid ?? asPlainObject(item.postback)?.mid,
        LIMITS.idMaxLength
      ),
      eventKindHint: null,
      summary: { recipientId },
    });
    return null;
  }

  // 1. Direct button postback
  const postbackObj = asPlainObject(item.postback);
  if (postbackObj) {
    const mid = asBoundedString(postbackObj.mid, LIMITS.idMaxLength);
    const payload = asBoundedString(
      postbackObj.payload,
      LIMITS.postbackPayloadMaxLength
    );
    const title = asBoundedString(postbackObj.title, LIMITS.titleMaxLength);
    if (!payload) {
      ignored.push({
        reason: "malformed_item",
        channelField: "messaging_postbacks",
        externalAccountId: accountId,
        externalEventId: mid,
        eventKindHint: "postback",
        summary: { missingPostbackPayload: true },
      });
      return null;
    }
    return {
      channel: "instagram",
      kind: "postback",
      source: "postback",
      externalAccountId: accountId,
      externalEventId: mid,
      messageMid: mid,
      senderExternalId: senderId,
      senderUsername,
      recipientExternalId: recipientId,
      payload,
      title,
      eventOccurredAt,
    };
  }

  // 2. Incoming DM, Story Reply, or Quick Reply Tap
  const msgObj = asPlainObject(item.message);
  if (!msgObj) {
    return null;
  }

  const messageMid = asBoundedString(msgObj.mid, LIMITS.idMaxLength);

  if (msgObj.is_echo === true) {
    ignored.push({
      reason: "message_echo",
      channelField: "messages",
      externalAccountId: accountId,
      externalEventId: messageMid,
      eventKindHint: "message",
      summary: { senderIdSuffix: senderId.slice(-6) },
    });
    return null;
  }

  if (msgObj.is_deleted === true) {
    ignored.push({
      reason: "deleted_message",
      channelField: "messages",
      externalAccountId: accountId,
      externalEventId: messageMid,
      eventKindHint: "message",
      summary: { messageMid },
    });
    return null;
  }

  if (msgObj.is_unsupported === true) {
    ignored.push({
      reason: "unsupported_message",
      channelField: "messages",
      externalAccountId: accountId,
      externalEventId: messageMid,
      eventKindHint: "message",
      summary: { messageMid },
    });
    return null;
  }

  // Quick reply taps arrive inside `message.quick_reply.payload`. Emit strictly as
  // `postback` so downstream rule matching never double-triggers regular DM rules.
  const quickReplyObj = asPlainObject(msgObj.quick_reply);
  if (quickReplyObj) {
    const qrPayload = asBoundedString(
      quickReplyObj.payload,
      LIMITS.postbackPayloadMaxLength
    );
    if (qrPayload) {
      return {
        channel: "instagram",
        kind: "postback",
        source: "quick_reply",
        externalAccountId: accountId,
        externalEventId: messageMid,
        messageMid,
        senderExternalId: senderId,
        senderUsername,
        recipientExternalId: recipientId,
        payload: qrPayload,
        title: asBoundedString(msgObj.text, LIMITS.titleMaxLength),
        eventOccurredAt,
      };
    }
  }

  const text = asBoundedString(msgObj.text, LIMITS.textMaxLength);
  const attachmentTypes = extractAttachmentTypes(msgObj);
  const hasAttachments = attachmentTypes.length > 0;
  const replyToObj = asPlainObject(msgObj.reply_to);
  const storyObj = asPlainObject(replyToObj?.story);
  const storyId = asBoundedString(storyObj?.id, LIMITS.idMaxLength);
  const storyUrl = asBoundedString(storyObj?.url, 1024);

  if (!text) {
    ignored.push({
      reason: hasAttachments ? "attachment_only" : "empty_content",
      channelField: "messages",
      externalAccountId: accountId,
      externalEventId: messageMid,
      eventKindHint: storyId ? "story_reply" : "message",
      summary: {
        hasAttachments,
        attachmentTypes: attachmentTypes.slice(0, 5),
        hasStoryId: Boolean(storyId),
      },
    });
    return null;
  }

  if (storyId) {
    return {
      channel: "instagram",
      kind: "story_reply",
      externalAccountId: accountId,
      externalEventId: messageMid,
      messageMid,
      senderExternalId: senderId,
      senderUsername,
      recipientExternalId: recipientId,
      storyId,
      storyUrl,
      text,
      hasAttachments,
      attachmentTypes,
      eventOccurredAt,
    };
  }

  return {
    channel: "instagram",
    kind: "message",
    externalAccountId: accountId,
    externalEventId: messageMid,
    messageMid,
    senderExternalId: senderId,
    senderUsername,
    recipientExternalId: recipientId,
    text,
    hasAttachments,
    attachmentTypes,
    eventOccurredAt,
  };
}

/**
 * Canonical Phase 5 Instagram webhook normalizer shared by Meta live webhook
 * ingress and Postgres-backed Sandbox simulation. Handles comments (incl. reels
 * and ad comments), DMs, story replies, button postbacks, quick replies without
 * double-firing DM triggers, and structured ignore/diagnostic accounting.
 */
export function normalizeInstagramWebhookPayload(
  rawPayload: unknown,
  options?: WebhookNormalizationOptions
): WebhookNormalizationResult {
  const root = asPlainObject(rawPayload);
  if (!root) {
    return {
      ok: false,
      object: null,
      events: [],
      ignored: [
        {
          reason: "malformed_entry",
          channelField: null,
          externalAccountId: null,
          externalEventId: null,
          eventKindHint: null,
          summary: { invalidRoot: true },
        },
      ],
      rawEntryCount: 0,
      rawItemCount: 0,
      batchTruncated: false,
    };
  }

  const objectName = asBoundedString(root.object, 64)?.toLowerCase() ?? null;
  if (objectName !== "instagram") {
    return {
      ok: false,
      object: objectName,
      events: [],
      ignored: [
        {
          reason: "unknown_object",
          channelField: null,
          externalAccountId: null,
          externalEventId: null,
          eventKindHint: null,
          summary: { object: objectName },
        },
      ],
      rawEntryCount: 0,
      rawItemCount: 0,
      batchTruncated: false,
    };
  }

  const rawEntries = Array.isArray(root.entry) ? root.entry : [];
  const maxEntries = Math.min(
    Math.max(options?.maxEntries ?? LIMITS.maxEntries, 1),
    200
  );
  const maxItemsPerEntry = Math.min(
    Math.max(options?.maxItemsPerEntry ?? LIMITS.maxItemsPerEntry, 1),
    500
  );

  const events: NormalizedWebhookEvent[] = [];
  const ignored: IgnoredWebhookItem[] = [];
  const seenBatchKeys = new Set<string>();
  let rawItemCount = 0;
  let batchTruncated = false;

  const entrySlice = rawEntries.slice(0, maxEntries);
  if (rawEntries.length > maxEntries) {
    batchTruncated = true;
    ignored.push({
      reason: "batch_limit_exceeded",
      channelField: null,
      externalAccountId: null,
      externalEventId: null,
      eventKindHint: null,
      summary: { totalEntries: rawEntries.length, limit: maxEntries },
    });
  }

  for (const rawEntry of entrySlice) {
    const entry = asPlainObject(rawEntry);
    if (!entry) {
      ignored.push({
        reason: "malformed_entry",
        channelField: null,
        externalAccountId: null,
        externalEventId: null,
        eventKindHint: null,
        summary: { nonObjectEntry: true },
      });
      continue;
    }

    const accountId = asBoundedString(entry.id, LIMITS.idMaxLength);
    if (!accountId) {
      ignored.push({
        reason: "missing_account_id",
        channelField: null,
        externalAccountId: null,
        externalEventId: null,
        eventKindHint: null,
        summary: { missingEntryId: true },
      });
      continue;
    }

    const entryTimeIso = parseMetaTimestampIso(entry.time);

    const pushIfAccepted = (
      candidate: NormalizedWebhookEvent | null,
      channelField: string
    ) => {
      if (!candidate) return;
      if (isStaleEvent(candidate.eventOccurredAt, options)) {
        ignored.push({
          reason: "stale_event",
          channelField,
          externalAccountId: candidate.externalAccountId,
          externalEventId: candidate.externalEventId,
          eventKindHint: candidate.kind,
          summary: { eventOccurredAt: candidate.eventOccurredAt },
        });
        return;
      }
      if (candidate.externalEventId) {
        const batchKey = `${candidate.externalAccountId}:${candidate.kind}:${candidate.externalEventId}`;
        if (seenBatchKeys.has(batchKey)) {
          ignored.push({
            reason: "in_batch_duplicate",
            channelField,
            externalAccountId: candidate.externalAccountId,
            externalEventId: candidate.externalEventId,
            eventKindHint: candidate.kind,
            summary: { batchKey },
          });
          return;
        }
        seenBatchKeys.add(batchKey);
      }
      events.push(candidate);
    };

    const changes = Array.isArray(entry.changes) ? entry.changes : [];
    const changesSlice = changes.slice(0, maxItemsPerEntry);
    if (changes.length > maxItemsPerEntry) {
      batchTruncated = true;
      ignored.push({
        reason: "batch_limit_exceeded",
        channelField: "changes",
        externalAccountId: accountId,
        externalEventId: null,
        eventKindHint: null,
        summary: { count: changes.length, limit: maxItemsPerEntry },
      });
    }

    for (const rawChange of changesSlice) {
      rawItemCount += 1;
      const change = asPlainObject(rawChange);
      if (!change) {
        ignored.push({
          reason: "malformed_item",
          channelField: "changes",
          externalAccountId: accountId,
          externalEventId: null,
          eventKindHint: null,
          summary: { nonObjectChange: true },
        });
        continue;
      }
      const field = asBoundedString(change.field, 64);
      if (field === "comments" || field === "live_comments") {
        const val = asPlainObject(change.value);
        if (!val) {
          ignored.push({
            reason: "malformed_item",
            channelField: field,
            externalAccountId: accountId,
            externalEventId: null,
            eventKindHint: "comment",
            summary: { missingValue: true },
          });
          continue;
        }
        pushIfAccepted(buildCommentEvent(accountId, entryTimeIso, val, ignored), field);
      } else {
        ignored.push({
          reason: "unsupported_field",
          channelField: field,
          externalAccountId: accountId,
          externalEventId: null,
          eventKindHint: null,
          summary: { field },
        });
      }
    }

    const messaging = Array.isArray(entry.messaging) ? entry.messaging : [];
    const messagingSlice = messaging.slice(0, maxItemsPerEntry);
    if (messaging.length > maxItemsPerEntry) {
      batchTruncated = true;
      ignored.push({
        reason: "batch_limit_exceeded",
        channelField: "messaging",
        externalAccountId: accountId,
        externalEventId: null,
        eventKindHint: null,
        summary: { count: messaging.length, limit: maxItemsPerEntry },
      });
    }

    for (const rawMsg of messagingSlice) {
      rawItemCount += 1;
      const msgItem = asPlainObject(rawMsg);
      if (!msgItem) {
        ignored.push({
          reason: "malformed_item",
          channelField: "messages",
          externalAccountId: accountId,
          externalEventId: null,
          eventKindHint: null,
          summary: { nonObjectMessaging: true },
        });
        continue;
      }
      pushIfAccepted(
        buildMessagingEvent(accountId, entryTimeIso, msgItem, ignored),
        "messages"
      );
    }
  }

  return {
    ok: true,
    object: objectName,
    events,
    ignored,
    rawEntryCount: rawEntries.length,
    rawItemCount,
    batchTruncated,
  };
}
