/**
 * Pure Biolio InstaDM Inbox validation, filtering, sorting, and error mapping helpers.
 * Strictly zero `server-only`, zero Node builtins, zero runtime `@/` imports.
 */

import type {
  InstagramConversationMessage,
  InstagramConversationSummary,
  ProviderDispatchResult,
} from "../providers/types";

export const INBOX_REPLY_TEXT_MAX = 640;

export type ValidatedInboxReplyResult =
  | {
      ok: true;
      conversationId: string;
      recipientId: string;
      text: string;
    }
  | {
      ok: false;
      code: "VALIDATION_FAILED";
      message: string;
      fields: Record<string, string[]>;
    };

export function validateInboxReplyInput(input: {
  conversationId?: unknown;
  recipientId?: unknown;
  text?: unknown;
}): ValidatedInboxReplyResult {
  const cleanConv =
    typeof input.conversationId === "string" ? input.conversationId.trim() : "";
  const cleanRecipient =
    typeof input.recipientId === "string" ? input.recipientId.trim() : "";
  const cleanText =
    typeof input.text === "string" ? input.text.trim() : "";

  const fields: Record<string, string[]> = {};
  if (!cleanConv || cleanConv.length > 128) {
    fields.conversationId = ["Invalid conversation ID."];
  }
  if (!cleanRecipient || cleanRecipient.length > 128) {
    fields.recipientId = ["Recipient ID is required."];
  }
  if (!cleanText) {
    fields.text = ["Enter a reply message."];
  } else if (cleanText.length > INBOX_REPLY_TEXT_MAX) {
    fields.text = [
      `Message text must be at most ${INBOX_REPLY_TEXT_MAX} characters.`,
    ];
  }

  if (Object.keys(fields).length > 0) {
    const firstMsg =
      fields.text?.[0] ||
      fields.recipientId?.[0] ||
      fields.conversationId?.[0] ||
      "Invalid inbox reply payload.";
    return {
      ok: false,
      code: "VALIDATION_FAILED",
      message: firstMsg,
      fields,
    };
  }

  return {
    ok: true,
    conversationId: cleanConv,
    recipientId: cleanRecipient,
    text: cleanText,
  };
}

export function getActiveAccountCooldownSeconds(
  cooldownUntilIso: string | null | undefined,
  nowMs = Date.now()
): number | null {
  if (!cooldownUntilIso) return null;
  const ms = Date.parse(cooldownUntilIso);
  if (!Number.isFinite(ms) || ms <= nowMs) return null;
  return Math.max(1, Math.min(Math.ceil((ms - nowMs) / 1000), 3600));
}

export function mapInboxDispatchFailure(result: ProviderDispatchResult): {
  status: number;
  code: string;
  message: string;
} {
  switch (result.outcome) {
    case "window_closed":
      return {
        status: 409,
        code: "MESSAGING_WINDOW_CLOSED",
        message:
          result.sanitizedSummary ||
          "Instagram's 24-hour customer service messaging window is closed for this recipient.",
      };
    case "auth_failure":
      return {
        status: 401,
        code: "CHANNEL_NEEDS_REAUTH",
        message:
          result.sanitizedSummary ||
          "Instagram authorization expired. Reconnect this account before replying.",
      };
    case "permission_failure":
      return {
        status: 403,
        code: "CHANNEL_PERMISSION_DENIED",
        message:
          result.sanitizedSummary ||
          "Missing required Instagram messaging permissions.",
      };
    case "rate_limited":
      return {
        status: 429,
        code: "RATE_LIMITED",
        message:
          result.sanitizedSummary ||
          "Hourly messaging limit reached. Try again later.",
      };
    case "outcome_unknown":
      return {
        status: 504,
        code: result.errorCode || "OUTCOME_UNKNOWN",
        message:
          "Instagram did not confirm whether this reply was accepted. Check the thread in Instagram before resending.",
      };
    default:
      return {
        status: result.httpStatus && result.httpStatus >= 400 ? result.httpStatus : 502,
        code: result.errorCode || "PROVIDER_ERROR",
        message: result.sanitizedSummary || "Instagram rejected this message.",
      };
  }
}

export function filterInboxConversations(
  items: InstagramConversationSummary[],
  query: string
): InstagramConversationSummary[] {
  const q = String(query || "").trim().replace(/^@+/, "").toLowerCase();
  if (!q) return items;
  return items.filter((conv) => {
    const username = (conv.participant.username || "").toLowerCase();
    const externalId = (conv.participant.id || "").toLowerCase();
    const lastMessage = (conv.lastMessage || "").toLowerCase();
    return (
      username.includes(q) || externalId.includes(q) || lastMessage.includes(q)
    );
  });
}

export function sortMessagesOldestFirst(
  messages: InstagramConversationMessage[]
): InstagramConversationMessage[] {
  return [...messages].sort((a, b) => {
    const ta = Date.parse(a.createdAt || "");
    const tb = Date.parse(b.createdAt || "");
    const na = Number.isFinite(ta) ? ta : 0;
    const nb = Number.isFinite(tb) ? tb : 0;
    if (na !== nb) return na - nb;
    return a.id.localeCompare(b.id);
  });
}
