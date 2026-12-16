import crypto from "node:crypto";
import type { InstagramMediaItem } from "@/lib/server/instadm/providers/types";

const SANDBOX_POST_TEMPLATES: ReadonlyArray<{
  suffix: string;
  caption: string;
  mediaType: string;
  daysAgo: number;
  accent: string;
}> = [
  {
    suffix: "post_1",
    caption: "Comment LINK and I will send the creator toolkit straight to your DMs.",
    mediaType: "REEL",
    daysAgo: 0,
    accent: "#f36b3f",
  },
  {
    suffix: "post_2",
    caption: "Behind the scenes of our studio workflow. Drop INFO for gear + lighting notes.",
    mediaType: "IMAGE",
    daysAgo: 1,
    accent: "#277a67",
  },
  {
    suffix: "post_3",
    caption: "Free launch CHECKLIST for creators shipping weekly drops.",
    mediaType: "CAROUSEL_ALBUM",
    daysAgo: 2,
    accent: "#5e46b5",
  },
  {
    suffix: "post_4",
    caption: "2026 sponsorship rate card & PRICE breakdown — reply below to grab it.",
    mediaType: "REEL",
    daysAgo: 3,
    accent: "#b55d1a",
  },
  {
    suffix: "post_5",
    caption: "Doors open for our creator critique group — comment JOIN for the invite.",
    mediaType: "IMAGE",
    daysAgo: 4,
    accent: "#211b29",
  },
  {
    suffix: "post_6",
    caption: "Morning espresso, editing timeline, and color LUT notes.",
    mediaType: "IMAGE",
    daysAgo: 5,
    accent: "#775948",
  },
];

function svgThumbnailDataUri(label: string, accent: string): string {
  const safe = label.replace(/[^a-zA-Z0-9 _-]/g, "").slice(0, 18);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320"><rect width="320" height="320" rx="24" fill="${accent}"/><text x="24" y="280" fill="#fffdf8" font-family="system-ui,sans-serif" font-size="22" font-weight="700">${safe}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function normalizeSandboxUsername(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9._]/g, "");
  return cleaned || `visitor_${crypto.randomBytes(2).toString("hex")}`;
}

export function deterministicSandboxUserId(username: string): string {
  const normalized = normalizeSandboxUsername(username);
  const hash = crypto
    .createHash("sha256")
    .update(`biolio-sbx-user:${normalized}`, "utf8")
    .digest("hex")
    .slice(0, 14);
  return `sbx_user_${hash}`;
}

/** Follows Conversa sandbox convention: username containing `nofollow` does NOT follow business. */
export function isSandboxFollower(usernameOrId: string): boolean {
  return !usernameOrId.toLowerCase().includes("nofollow");
}

export function generateSandboxAccountIdentity(preferredUsername?: string): {
  externalId: string;
  username: string;
  displayName: string;
  accountType: "CREATOR" | "BUSINESS";
} {
  const suffix = crypto.randomBytes(3).toString("hex");
  const cleanPref = preferredUsername
    ? preferredUsername
        .trim()
        .replace(/^@+/, "")
        .toLowerCase()
        .replace(/[^a-z0-9._]/g, "")
        .slice(0, 24)
    : "";
  const username = cleanPref || `sandbox_${suffix}`;
  const externalId = `sbx_ig_${crypto.randomBytes(6).toString("hex")}`;
  return {
    externalId,
    username,
    displayName: cleanPref ? `@${cleanPref} (Sandbox)` : `Sandbox Studio ${suffix.toUpperCase()}`,
    accountType: "CREATOR",
  };
}

export function buildDeterministicSandboxMedia(
  connectionId: string,
  accountUsername: string,
  limit = 6
): InstagramMediaItem[] {
  const now = Date.now();
  return SANDBOX_POST_TEMPLATES.slice(0, Math.max(1, Math.min(limit, 6))).map(
    (tpl) => {
      const mediaId = `sbx_media_${connectionId.replace(/-/g, "").slice(0, 8)}_${tpl.suffix}`;
      const thumb = svgThumbnailDataUri(`@${accountUsername}`, tpl.accent);
      return {
        id: mediaId,
        caption: tpl.caption,
        mediaType: tpl.mediaType,
        thumbnailUrl: thumb,
        mediaUrl: thumb,
        permalink: `https://sandbox.biolio.local/instagram/${encodeURIComponent(accountUsername)}/p/${tpl.suffix}`,
        publishedAt: new Date(now - tpl.daysAgo * 86_400_000).toISOString(),
      };
    }
  );
}

export function buildSandboxCommentWebhookPayload(params: {
  accountExternalId: string;
  username: string;
  text: string;
  mediaId: string;
  commentId?: string;
}) {
  const cleanUser = normalizeSandboxUsername(params.username);
  const authorId = deterministicSandboxUserId(cleanUser);
  const commentId =
    params.commentId || `sbx_cmt_${crypto.randomBytes(6).toString("hex")}`;
  return {
    commentId,
    authorId,
    username: cleanUser,
    payload: {
      object: "instagram",
      entry: [
        {
          id: params.accountExternalId,
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: "comments",
              value: {
                id: commentId,
                text: params.text.slice(0, 2_200),
                from: { id: authorId, username: cleanUser },
                media: { id: params.mediaId },
              },
            },
          ],
        },
      ],
    },
  };
}

export function buildSandboxMessageWebhookPayload(params: {
  accountExternalId: string;
  username: string;
  text: string;
  isStoryReply?: boolean;
}) {
  const cleanUser = normalizeSandboxUsername(params.username);
  const senderId = deterministicSandboxUserId(cleanUser);
  const messageId = `sbx_mid_${crypto.randomBytes(6).toString("hex")}`;
  return {
    messageId,
    senderId,
    username: cleanUser,
    payload: {
      object: "instagram",
      entry: [
        {
          id: params.accountExternalId,
          time: Math.floor(Date.now() / 1000),
          messaging: [
            {
              sender: { id: senderId },
              recipient: { id: params.accountExternalId },
              message: {
                mid: messageId,
                text: params.text.slice(0, 2_200),
                ...(params.isStoryReply
                  ? { reply_to: { story: { id: "sbx_story_1" } } }
                  : {}),
              },
            },
          ],
        },
      ],
    },
  };
}

export function buildSandboxPostbackWebhookPayload(params: {
  accountExternalId: string;
  senderExternalId: string;
  payload: string;
}) {
  return {
    object: "instagram",
    entry: [
      {
        id: params.accountExternalId,
        time: Math.floor(Date.now() / 1000),
        messaging: [
          {
            sender: { id: params.senderExternalId },
            recipient: { id: params.accountExternalId },
            postback: { payload: params.payload.slice(0, 1000) },
          },
        ],
      },
    ],
  };
}
