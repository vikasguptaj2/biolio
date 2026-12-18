import crypto from "node:crypto";

export type SandboxSimulatedEventKind =
  | "comment"
  | "reel_comment"
  | "ad_comment"
  | "message"
  | "story_reply"
  | "postback"
  | "quick_reply";

function sanitizeHandle(raw: string): string {
  const cleaned = raw.trim().replace(/^@+/, "").toLowerCase();
  const safe = cleaned.replace(/[^a-z0-9._]/g, "");
  return safe || "sandbox_fan";
}

function deterministicSenderId(username: string): string {
  const hex = crypto
    .createHash("sha256")
    .update(`sbx_fan:${username}`)
    .digest("hex")
    .slice(0, 12);
  return `sbx_user_${hex}`;
}

export interface BuiltSandboxWebhookPayload {
  payload: Record<string, unknown>;
  externalEventId: string;
  senderExternalId: string;
  senderUsername: string;
  conversationId: string;
  mediaId: string | null;
  storyId: string | null;
  postbackPayload: string | null;
}

/**
 * Generates realistic Meta Instagram webhook envelopes for Sandbox Simulator
 * execution so Sandbox testing exercises the canonical Phase 5 normalizer,
 * identity, and persistent Postgres queue path identically to live webhooks.
 */
export function buildSandboxWebhookEnvelope(input: {
  accountExternalId: string;
  kind: SandboxSimulatedEventKind;
  username: string;
  text: string;
  senderExternalIdOverride?: string | null;
  mediaId?: string | null;
  postbackPayload?: string | null;
  postbackTitle?: string | null;
  eventIdOverride?: string;
  timestampMs?: number;
}): BuiltSandboxWebhookPayload {
  const cleanUsername = sanitizeHandle(input.username);
  const senderId =
    (typeof input.senderExternalIdOverride === "string"
      ? input.senderExternalIdOverride.trim()
      : "") || deterministicSenderId(cleanUsername);
  const tsMs = input.timestampMs ?? Date.now();
  const tsSec = Math.floor(tsMs / 1000);
  const uniqueSuffix = `${tsMs.toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
  const cleanText = input.text.trim().slice(0, 2200);
  const cleanPayload = (input.postbackPayload || cleanText || "ACTION_TAP")
    .trim()
    .slice(0, 1000);
  const conversationId = `sbx_conv_${senderId}`;

  if (
    input.kind === "comment" ||
    input.kind === "reel_comment" ||
    input.kind === "ad_comment"
  ) {
    const commentId =
      input.eventIdOverride?.trim() || `sbx_cmt_${uniqueSuffix}`;
    const mediaId =
      input.mediaId?.trim() || `sbx_media_${input.accountExternalId}_post_1`;
    const mediaPayload: Record<string, unknown> = {
      id: mediaId,
      media_product_type: input.kind === "reel_comment" ? "REELS" : "FEED",
    };
    if (input.kind === "ad_comment") {
      mediaPayload.media_product_type = "AD";
      mediaPayload.ad_id = `sbx_ad_${uniqueSuffix}`;
      mediaPayload.original_media_id = mediaId;
    }

    return {
      payload: {
        object: "instagram",
        entry: [
          {
            id: input.accountExternalId,
            time: tsSec,
            changes: [
              {
                field: "comments",
                value: {
                  id: commentId,
                  text: cleanText,
                  created_time: tsSec,
                  from: {
                    id: senderId,
                    username: cleanUsername,
                  },
                  media: mediaPayload,
                },
              },
            ],
          },
        ],
      },
      externalEventId: commentId,
      senderExternalId: senderId,
      senderUsername: cleanUsername,
      conversationId,
      mediaId,
      storyId: null,
      postbackPayload: null,
    };
  }

  if (input.kind === "postback") {
    const mid = input.eventIdOverride?.trim() || `sbx_pb_${uniqueSuffix}`;
    return {
      payload: {
        object: "instagram",
        entry: [
          {
            id: input.accountExternalId,
            time: tsSec,
            messaging: [
              {
                sender: { id: senderId, username: cleanUsername },
                recipient: { id: input.accountExternalId },
                timestamp: tsMs,
                postback: {
                  mid,
                  title: (input.postbackTitle || cleanText || "Continue").slice(0, 256),
                  payload: cleanPayload,
                },
              },
            ],
          },
        ],
      },
      externalEventId: mid,
      senderExternalId: senderId,
      senderUsername: cleanUsername,
      conversationId,
      mediaId: null,
      storyId: null,
      postbackPayload: cleanPayload,
    };
  }

  if (input.kind === "quick_reply") {
    const mid = input.eventIdOverride?.trim() || `sbx_qr_${uniqueSuffix}`;
    return {
      payload: {
        object: "instagram",
        entry: [
          {
            id: input.accountExternalId,
            time: tsSec,
            messaging: [
              {
                sender: { id: senderId, username: cleanUsername },
                recipient: { id: input.accountExternalId },
                timestamp: tsMs,
                message: {
                  mid,
                  text: (input.postbackTitle || cleanText || "Yes, send it").slice(0, 256),
                  quick_reply: {
                    payload: cleanPayload,
                  },
                },
              },
            ],
          },
        ],
      },
      externalEventId: mid,
      senderExternalId: senderId,
      senderUsername: cleanUsername,
      conversationId,
      mediaId: null,
      storyId: null,
      postbackPayload: cleanPayload,
    };
  }

  const mid = input.eventIdOverride?.trim() || `sbx_msg_${uniqueSuffix}`;
  const isStoryReply = input.kind === "story_reply";
  const storyId = isStoryReply
    ? `sbx_story_${input.accountExternalId}_1`
    : null;

  return {
    payload: {
      object: "instagram",
      entry: [
        {
          id: input.accountExternalId,
          time: tsSec,
          messaging: [
            {
              sender: { id: senderId, username: cleanUsername },
              recipient: { id: input.accountExternalId },
              timestamp: tsMs,
              message: {
                mid,
                text: cleanText,
                ...(storyId
                  ? {
                      reply_to: {
                        story: {
                          id: storyId,
                          url: `https://sandbox.biolio.local/stories/${storyId}`,
                        },
                      },
                    }
                  : {}),
              },
            },
          ],
        },
      ],
    },
    externalEventId: mid,
    senderExternalId: senderId,
    senderUsername: cleanUsername,
    conversationId,
    mediaId: null,
    storyId,
    postbackPayload: null,
  };
}
