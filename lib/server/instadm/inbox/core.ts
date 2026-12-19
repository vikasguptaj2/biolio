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

export const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9:._-]{8,128}$/;
export const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;

export class InboxOperationError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly fields?: Record<string, string[]>;

  constructor(
    status: number,
    code: string,
    message: string,
    fields?: Record<string, string[]>
  ) {
    super(message);
    this.name = "InboxOperationError";
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export type ValidatedManualMessageSendResult =
  | {
      ok: true;
      conversationId: string;
      clientRecipientId: string | null;
      idempotencyKey: string;
      text: string;
    }
  | {
      ok: false;
      code: "VALIDATION_FAILED" | "IDEMPOTENCY_KEY_REQUIRED";
      message: string;
      fields: Record<string, string[]>;
    };

export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!IDEMPOTENCY_KEY_REGEX.test(trimmed)) return null;
  return trimmed;
}

/**
 * Validates manual DM send input without requiring client-supplied recipientId.
 * Recipient authority MUST come strictly from the server-resolved conversation.
 */
export function validateManualMessageSendInput(input: {
  conversationId?: unknown;
  recipientId?: unknown;
  idempotencyKey?: unknown;
  text?: unknown;
}): ValidatedManualMessageSendResult {
  const cleanConv =
    typeof input.conversationId === "string" ? input.conversationId.trim() : "";
  const rawRecipient =
    typeof input.recipientId === "string" ? input.recipientId.trim() : "";
  const rawKey =
    typeof input.idempotencyKey === "string" ? input.idempotencyKey.trim() : "";
  const cleanText = typeof input.text === "string" ? input.text.trim() : "";

  const fields: Record<string, string[]> = {};
  if (!cleanConv || cleanConv.length > 128) {
    fields.conversationId = ["Invalid conversation ID."];
  }
  if (rawRecipient.length > 128) {
    fields.recipientId = ["Invalid recipient ID."];
  }
  if (!cleanText) {
    fields.text = ["Enter a reply message."];
  } else if (cleanText.length > INBOX_REPLY_TEXT_MAX) {
    fields.text = [
      `Message text must be at most ${INBOX_REPLY_TEXT_MAX} characters.`,
    ];
  }

  if (!rawKey) {
    fields.idempotencyKey = ["Idempotency-Key header is required."];
    return {
      ok: false,
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "Idempotency-Key header is required.",
      fields,
    };
  }
  if (!IDEMPOTENCY_KEY_REGEX.test(rawKey)) {
    fields.idempotencyKey = [
      "Idempotency key must be 8-128 characters using letters, numbers, :, ., _, or -.",
    ];
  }

  if (Object.keys(fields).length > 0) {
    const firstMsg =
      fields.text?.[0] ||
      fields.idempotencyKey?.[0] ||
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
    clientRecipientId: rawRecipient || null,
    idempotencyKey: rawKey,
    text: cleanText,
  };
}

export function evaluateInboundMessagingWindow(
  latestInboundIso: string | null | undefined,
  nowMs = Date.now()
):
  | { open: true; lastInboundAt: string }
  | { open: false; reason: "NO_INBOUND_MESSAGE" | "WINDOW_EXPIRED" } {
  if (!latestInboundIso || typeof latestInboundIso !== "string") {
    return { open: false, reason: "NO_INBOUND_MESSAGE" };
  }
  const inboundMs = Date.parse(latestInboundIso);
  if (!Number.isFinite(inboundMs)) {
    return { open: false, reason: "NO_INBOUND_MESSAGE" };
  }
  if (nowMs - inboundMs > MESSAGING_WINDOW_MS) {
    return { open: false, reason: "WINDOW_EXPIRED" };
  }
  return { open: true, lastInboundAt: latestInboundIso };
}

export interface ManualMessageSendRecord {
  id: string;
  status: "sending" | "sent" | "failed_unsent" | "outcome_unknown";
  attemptCount: number;
  providerMessageId: string | null;
  sentAt: string | null;
  errorCode: string | null;
  errorSummary: string | null;
  createdAt: string;
}

export type ClaimManualMessageResult =
  | { ok: true; action: "dispatch"; send: ManualMessageSendRecord }
  | { ok: true; action: "replay_sent"; send: ManualMessageSendRecord }
  | { ok: true; action: "replay_unknown"; send: ManualMessageSendRecord }
  | { ok: true; action: "in_flight"; send: ManualMessageSendRecord }
  | { ok: false; status: number; code: string; message: string };

export interface RateSlotAttemptResult {
  allowed: boolean;
  code: string | null;
  slotId?: string | null;
  used?: number;
  ceiling?: number;
  retryAfterSeconds?: number;
}

export interface DurableManualMessageDeps {
  workspaceId: string;
  connectionId: string;
  providerMode: "sandbox" | "live";
  isPaused: boolean;
  status: string;
  cooldownUntilIso: string | null | undefined;
  nowMs?: () => number;
  sha256Hex: (canonical: string) => string;
  resolveConversation: (conversationId: string) => Promise<{
    conversationId: string;
    participantId: string;
    latestInboundAt: string | null;
  } | null>;
  claimSend: (intent: {
    conversationId: string;
    recipientId: string;
    idempotencyKey: string;
    requestDigest: string;
    text: string;
  }) => Promise<ClaimManualMessageResult>;
  finalizeSend: (update: {
    sendId: string;
    status: "sent" | "failed_unsent" | "outcome_unknown";
    providerMessageId?: string | null;
    httpStatus?: number | null;
    errorCode?: string | null;
    errorSummary?: string | null;
    definitivelyUnsent?: boolean;
  }) => Promise<{ ok: true; send: ManualMessageSendRecord } | { ok: false; message: string }>;
  takeRateSlot: () => Promise<RateSlotAttemptResult>;
  releaseRateSlot: (slotId: string) => Promise<void>;
  dispatchOutbound: (params: {
    recipientId: string;
    text: string;
  }) => Promise<ProviderDispatchResult>;
  onAuthFailure: (res: ProviderDispatchResult) => Promise<void>;
  onRateLimited: (res: ProviderDispatchResult) => Promise<void>;
}

export async function executeDurableManualMessageSend(
  deps: DurableManualMessageDeps,
  rawInput: {
    conversationId: unknown;
    recipientId?: unknown;
    idempotencyKey?: unknown;
    text: unknown;
  }
): Promise<{
  providerMessageId: string;
  replayed: boolean;
  sendIntentId: string;
  message: InstagramConversationMessage;
}> {
  const validated = validateManualMessageSendInput(rawInput);
  if (!validated.ok) {
    throw new InboxOperationError(
      400,
      validated.code,
      validated.message,
      validated.fields
    );
  }

  if (deps.status !== "connected") {
    throw new InboxOperationError(
      409,
      "CHANNEL_NEEDS_REAUTH",
      "Reconnect this Instagram account before sending messages."
    );
  }
  if (deps.isPaused) {
    throw new InboxOperationError(
      409,
      "CHANNEL_PAUSED",
      "Resume this Instagram account before sending messages."
    );
  }

  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const activeCooldown = getActiveAccountCooldownSeconds(deps.cooldownUntilIso, nowMs);
  if (activeCooldown !== null) {
    throw new InboxOperationError(
      429,
      "ACCOUNT_COOLDOWN_ACTIVE",
      `Instagram account is cooling down. Try again in ${activeCooldown}s.`
    );
  }

  const conversation = await deps.resolveConversation(validated.conversationId);
  const authoritativeRecipientId = conversation?.participantId?.trim() || "";
  if (!conversation || !authoritativeRecipientId) {
    throw new InboxOperationError(
      404,
      "CONVERSATION_NOT_FOUND",
      "Conversation not found for this Instagram account."
    );
  }

  if (
    validated.clientRecipientId &&
    validated.clientRecipientId !== authoritativeRecipientId
  ) {
    throw new InboxOperationError(
      403,
      "RECIPIENT_MISMATCH",
      "Recipient does not match the authorized conversation."
    );
  }

  const windowCheck = evaluateInboundMessagingWindow(
    conversation.latestInboundAt,
    nowMs
  );
  if (!windowCheck.open) {
    throw new InboxOperationError(
      409,
      "MESSAGING_WINDOW_CLOSED",
      "Instagram's 24-hour customer service messaging window is closed for this recipient."
    );
  }

  const requestDigest = deps.sha256Hex(
    JSON.stringify({
      providerMode: deps.providerMode,
      workspaceId: deps.workspaceId,
      connectionId: deps.connectionId,
      conversationId: validated.conversationId,
      recipientId: authoritativeRecipientId,
      text: validated.text,
    })
  );

  const claim = await deps.claimSend({
    conversationId: validated.conversationId,
    recipientId: authoritativeRecipientId,
    idempotencyKey: validated.idempotencyKey,
    requestDigest,
    text: validated.text,
  });

  if (!claim.ok) {
    throw new InboxOperationError(claim.status, claim.code, claim.message);
  }

  if (claim.action === "replay_sent") {
    const replayId = (claim.send.providerMessageId || "").trim();
    if (!replayId) {
      throw new InboxOperationError(
        504,
        "OUTCOME_UNKNOWN",
        "Instagram did not confirm an authoritative message ID. Check the thread in Instagram before resending."
      );
    }
    return {
      providerMessageId: replayId,
      replayed: true,
      sendIntentId: claim.send.id,
      message: {
        id: replayId,
        text: validated.text,
        fromSelf: true,
        createdAt: claim.send.sentAt || claim.send.createdAt,
      },
    };
  }

  if (claim.action === "replay_unknown") {
    throw new InboxOperationError(
      504,
      claim.send.errorCode || "OUTCOME_UNKNOWN",
      claim.send.errorSummary ||
        "Instagram did not confirm whether this reply was accepted. Check the thread in Instagram before resending."
    );
  }

  if (claim.action === "in_flight") {
    throw new InboxOperationError(
      409,
      "MESSAGE_SEND_IN_FLIGHT",
      "This reply is already being sent. Wait a moment before retrying."
    );
  }

  const sendId = claim.send.id;
  const rateSlot = await deps.takeRateSlot();
  if (!rateSlot.allowed) {
    const code = rateSlot.code || "RATE_LIMITED";
    let status = 429;
    let message = `Hourly DM limit reached (${rateSlot.used ?? 0}/${rateSlot.ceiling ?? 0}). Retry in ${rateSlot.retryAfterSeconds ?? 60}s.`;
    if (code === "AUTOMATION_DISABLED") {
      status = 423;
      message = "Live outbound Instagram messaging is paused in this environment.";
    } else if (code === "DISPATCH_KILLSWITCH_ACTIVE") {
      status = 503;
      message = "Instagram outbound dispatch is temporarily paused.";
    } else if (code === "CONNECTION_NOT_ELIGIBLE") {
      status = 409;
      message = "Instagram channel is disconnected, paused, or requires reauthentication.";
    } else if (code === "ACCOUNT_COOLDOWN_ACTIVE") {
      status = 429;
      message = `Instagram account is cooling down. Try again in ${rateSlot.retryAfterSeconds ?? 60}s.`;
    }
    await deps.finalizeSend({
      sendId,
      status: "failed_unsent",
      httpStatus: status,
      errorCode: code,
      errorSummary: message,
      definitivelyUnsent: true,
    });
    throw new InboxOperationError(status, code, message);
  }

  let dispatchRes: ProviderDispatchResult;
  try {
    dispatchRes = await deps.dispatchOutbound({
      recipientId: authoritativeRecipientId,
      text: validated.text,
    });
  } catch (err) {
    const summary =
      err instanceof Error ? err.message : "Unexpected provider dispatch failure.";
    await deps.finalizeSend({
      sendId,
      status: "outcome_unknown",
      errorCode: "UNEXPECTED_DISPATCH_ERROR",
      errorSummary: summary,
      definitivelyUnsent: false,
    });
    throw new InboxOperationError(
      504,
      "OUTCOME_UNKNOWN",
      "Instagram did not confirm whether this reply was accepted. Check the thread in Instagram before resending."
    );
  }

  if (!dispatchRes.ok) {
    const unsent =
      dispatchRes.outcome !== "confirmed_acceptance" &&
      dispatchRes.outcome !== "outcome_unknown";
    if (unsent && rateSlot.slotId) {
      await deps.releaseRateSlot(rateSlot.slotId);
    }

    const mapped = mapInboxDispatchFailure(dispatchRes);
    await deps.finalizeSend({
      sendId,
      status: unsent ? "failed_unsent" : "outcome_unknown",
      httpStatus: dispatchRes.httpStatus,
      errorCode: mapped.code,
      errorSummary: mapped.message,
      definitivelyUnsent: unsent,
    });

    if (dispatchRes.outcome === "auth_failure") {
      await deps.onAuthFailure(dispatchRes);
    } else if (
      dispatchRes.outcome === "rate_limited" &&
      dispatchRes.cooldownSeconds
    ) {
      await deps.onRateLimited(dispatchRes);
    }

    throw new InboxOperationError(mapped.status, mapped.code, mapped.message);
  }

  const providerMessageId = (dispatchRes.providerMessageId || "").trim();
  if (!providerMessageId) {
    await deps.finalizeSend({
      sendId,
      status: "outcome_unknown",
      httpStatus: dispatchRes.httpStatus ?? 200,
      errorCode: "MISSING_PROVIDER_MESSAGE_ID",
      errorSummary:
        "Provider returned acceptance without an authoritative message ID; check Instagram before resending.",
      definitivelyUnsent: false,
    });
    throw new InboxOperationError(
      504,
      "OUTCOME_UNKNOWN",
      "Instagram did not return an authoritative message ID. Check the thread in Instagram before resending."
    );
  }

  const finalized = await deps.finalizeSend({
    sendId,
    status: "sent",
    providerMessageId,
    httpStatus: dispatchRes.httpStatus ?? 200,
    definitivelyUnsent: false,
  });

  if (!finalized.ok) {
    throw new InboxOperationError(
      503,
      "MESSAGE_PERSISTENCE_FAILED",
      `Instagram accepted this message (${providerMessageId}), but saving the delivery record failed. Check the thread before resending.`
    );
  }

  return {
    providerMessageId,
    replayed: false,
    sendIntentId: sendId,
    message: {
      id: providerMessageId,
      text: validated.text,
      fromSelf: true,
      createdAt: finalized.send.sentAt || new Date(nowMs).toISOString(),
    },
  };
}
