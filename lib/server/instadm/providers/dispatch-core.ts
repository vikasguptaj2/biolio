import crypto from "node:crypto";
import type { ConversaChannelCapabilities } from "../../instagram/conversa-core";
import type {
  ChannelProvider,
  ChannelSession,
  OutboundMessagePayload,
  ProviderDispatchActionKind,
  ProviderDispatchOutcome,
  ProviderDispatchResult,
  SendActionResult,
  SendMessageOptions,
} from "./types";

export interface DispatchViaProviderInput {
  actionKind: ProviderDispatchActionKind;
  targetId: string;
  stepTag?: string;
  message?: OutboundMessagePayload;
  publicReplyText?: string;
  sendOptions?: SendMessageOptions;
  isLiveComment?: boolean;
}

export function resolveEffectiveSessionCapabilities(
  provider: Pick<ChannelProvider, "capabilities">,
  session: Pick<ChannelSession, "capabilities">
): ConversaChannelCapabilities {
  return {
    commentTriggers:
      session.capabilities?.commentTriggers ?? provider.capabilities.commentTriggers,
    linkButtons:
      session.capabilities?.linkButtons ?? provider.capabilities.linkButtons,
    postbackPayloadLength:
      session.capabilities?.postbackPayloadLength ??
      provider.capabilities.postbackPayloadLength,
    followStatus:
      session.capabilities?.followStatus ?? provider.capabilities.followStatus,
  };
}

export const META_DM_TEXT_LIMIT = 640;
export const META_PUBLIC_REPLY_LIMIT = 300;
export const META_MAX_BUTTONS = 3;
export const META_BUTTON_LABEL_LIMIT = 20;
export const META_POSTBACK_PAYLOAD_LIMIT = 1000;
export const META_MAX_URL_LENGTH = 2000;

export const SANDBOX_FAULT_MARKERS = {
  windowClosed: "windowclosed",
  outcomeUnknown: "sbx_fail_unknown",
  simulateTimeout: "simulate_timeout",
  rateLimited: "sbx_fail_ratelimit",
  transient: "sbx_fail_transient",
  authFailure: "sbx_fail_auth",
  permissionFailure: "sbx_fail_permission",
  commentHidden: "sbx_fail_comment_hidden",
  privateReplyUsed: "sbx_fail_private_used",
} as const;

export function redactProviderSecrets(input: string): string {
  return String(input || "")
    .replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]")
    .replace(/client_secret=[^&\s"']+/gi, "client_secret=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .slice(0, 500);
}

export function isDefinitivelyUnsentOutcome(
  outcome: ProviderDispatchOutcome
): boolean {
  return outcome !== "confirmed_acceptance" && outcome !== "outcome_unknown";
}

export function computeOutboundRequestDigest(input: {
  providerMode: "live" | "sandbox";
  connectionId: string;
  actionKind: ProviderDispatchActionKind;
  targetId: string;
  stepTag: string;
  payload: Record<string, unknown>;
}): string {
  const canonical = JSON.stringify({
    providerMode: input.providerMode,
    connectionId: input.connectionId,
    actionKind: input.actionKind,
    targetId: input.targetId,
    stepTag: input.stepTag,
    payload: input.payload,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export function evaluateSandboxSimulatedFault(
  providerMode: "live" | "sandbox",
  subjects: Array<string | null | undefined>
): {
  kind:
    | "window_closed"
    | "outcome_unknown"
    | "rate_limit"
    | "transient"
    | "auth"
    | "permission"
    | "comment_ineligible"
    | "private_reply_used";
  code: string;
  message: string;
  subcode?: number;
  httpStatus: number;
  retryAfterSeconds?: number;
} | null {
  if (providerMode !== "sandbox") {
    return null;
  }

  const combined = subjects
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .join(" ")
    .toLowerCase();

  if (!combined) return null;

  if (
    combined.includes(SANDBOX_FAULT_MARKERS.outcomeUnknown) ||
    combined.includes(SANDBOX_FAULT_MARKERS.simulateTimeout)
  ) {
    return {
      kind: "outcome_unknown",
      code: "SANDBOX_SIMULATED_TIMEOUT",
      message: "Simulated post-dispatch timeout in sandbox mode.",
      httpStatus: 504,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.rateLimited)) {
    return {
      kind: "rate_limit",
      code: "META_RATE_LIMITED",
      message: "Simulated Meta rate limit in sandbox mode.",
      httpStatus: 429,
      retryAfterSeconds: 15,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.transient)) {
    return {
      kind: "transient",
      code: "HTTP_503",
      message: "Simulated upstream 503 error in sandbox mode.",
      httpStatus: 503,
      retryAfterSeconds: 10,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.authFailure)) {
    return {
      kind: "auth",
      code: "META_AUTH_190",
      message: "Simulated expired token in sandbox mode.",
      httpStatus: 401,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.permissionFailure)) {
    return {
      kind: "permission",
      code: "META_PERMISSION_200",
      message: "Simulated missing messaging permission in sandbox mode.",
      httpStatus: 403,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.privateReplyUsed)) {
    return {
      kind: "private_reply_used",
      code: "PRIVATE_REPLY_ALREADY_SENT",
      message: "A private reply was already sent for this sandbox comment.",
      subcode: 2534014,
      httpStatus: 400,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.commentHidden)) {
    return {
      kind: "comment_ineligible",
      code: "COMMENT_INELIGIBLE",
      message: "Simulated hidden or deleted comment in sandbox mode.",
      subcode: 2534015,
      httpStatus: 400,
    };
  }

  if (combined.includes(SANDBOX_FAULT_MARKERS.windowClosed)) {
    return {
      kind: "window_closed",
      code: "MESSAGING_WINDOW_CLOSED",
      message: "Instagram 24-hour messaging window is closed for this sandbox recipient.",
      subcode: 2534022,
      httpStatus: 400,
    };
  }

  return null;
}

export function validateOutboundActionBeforeSend(input: {
  providerMode: "live" | "sandbox";
  actionKind: ProviderDispatchActionKind;
  targetId: string;
  capabilities: ConversaChannelCapabilities;
  grantedScopes?: readonly string[];
  accessToken?: string | null;
  message?: OutboundMessagePayload;
  publicReplyText?: string;
  sendOptions?: SendMessageOptions;
  isLiveComment?: boolean;
}): ProviderDispatchResult | null {
  const target = (input.targetId || "").trim();
  const baseFailure = (
    outcome: Exclude<ProviderDispatchOutcome, "confirmed_acceptance" | "outcome_unknown">,
    code: string,
    summary: string,
    httpStatus = 400
  ): ProviderDispatchResult => ({
    ok: false,
    outcome,
    providerMode: input.providerMode,
    confirmationSemantics: "provider_accepted_not_read_receipt",
    providerMessageId: null,
    httpStatus,
    errorCode: code,
    errorSubcode: null,
    sanitizedSummary: redactProviderSecrets(summary),
    retryAfterSeconds: null,
    cooldownSeconds: null,
    definitivelyUnsent: true,
    rateLimited: outcome === "rate_limited",
  });

  if (input.providerMode === "live" && !(input.accessToken || "").trim()) {
    return baseFailure(
      "auth_failure",
      "MISSING_PROVIDER_TOKEN",
      "Live provider access token is missing or expired.",
      401
    );
  }

  if (!target) {
    return baseFailure(
      "invalid_recipient_or_media",
      "MISSING_TARGET_ID",
      "Target comment ID or recipient IGSID is missing.",
      400
    );
  }

  if (input.grantedScopes && input.grantedScopes.length > 0 && input.providerMode === "live") {
    const scopeSet = new Set(input.grantedScopes.map((s) => s.trim()));
    const hasCommentsScope =
      scopeSet.has("instagram_business_manage_comments") ||
      scopeSet.has("instagram_manage_comments");
    const hasMessagesScope =
      scopeSet.has("instagram_business_manage_messages") ||
      scopeSet.has("instagram_manage_messages");

    if (input.actionKind === "public_reply" && !hasCommentsScope) {
      return baseFailure(
        "permission_failure",
        "MISSING_COMMENTS_PERMISSION",
        "Connection lacks instagram_business_manage_comments scope for public comment replies.",
        403
      );
    }

    if (
      (input.actionKind === "private_reply" || input.actionKind === "direct_message") &&
      !hasMessagesScope
    ) {
      return baseFailure(
        "permission_failure",
        "MISSING_MESSAGES_PERMISSION",
        "Connection lacks instagram_business_manage_messages scope for Instagram DM dispatch.",
        403
      );
    }
  }

  if (input.actionKind === "public_reply") {
    if (!input.capabilities.commentTriggers) {
      return baseFailure(
        "unsupported_action",
        "COMMENT_TRIGGERS_UNSUPPORTED",
        "Connected channel capabilities do not support comment replies.",
        422
      );
    }
    if (input.isLiveComment) {
      return baseFailure(
        "unsupported_action",
        "LIVE_COMMENT_PUBLIC_REPLY_UNSUPPORTED",
        "Meta Graph API does not support public /{comment_id}/replies on Instagram Live video comments.",
        422
      );
    }
    const text = (input.publicReplyText || "").trim();
    if (!text) {
      return baseFailure(
        "definitive_rejection",
        "EMPTY_PUBLIC_REPLY",
        "Public reply message cannot be empty.",
        400
      );
    }
    if (text.length > META_PUBLIC_REPLY_LIMIT) {
      return baseFailure(
        "definitive_rejection",
        "PUBLIC_REPLY_TOO_LONG",
        `Public reply exceeds ${META_PUBLIC_REPLY_LIMIT} character Meta limit.`,
        400
      );
    }
    return null;
  }

  if (input.actionKind === "private_reply" && !input.capabilities.commentTriggers) {
    return baseFailure(
      "unsupported_action",
      "PRIVATE_REPLY_UNSUPPORTED",
      "Connected channel capabilities do not support comment private replies.",
      422
    );
  }

  const msg = input.message;
  const dmText = (msg?.text || "").trim();
  if (!dmText) {
    return baseFailure(
      "definitive_rejection",
      "EMPTY_DM_TEXT",
      "Direct message text cannot be empty.",
      400
    );
  }
  if (dmText.length > META_DM_TEXT_LIMIT) {
    return baseFailure(
      "definitive_rejection",
      "DM_TEXT_TOO_LONG",
      `Direct message text exceeds ${META_DM_TEXT_LIMIT} character Meta limit.`,
      400
    );
  }

  const buttons = msg?.buttons || [];
  if (buttons.length > META_MAX_BUTTONS) {
    return baseFailure(
      "definitive_rejection",
      "TOO_MANY_BUTTONS",
      `Instagram button templates allow at most ${META_MAX_BUTTONS} buttons.`,
      400
    );
  }

  const maxPayloadLen = input.capabilities.postbackPayloadLength || META_POSTBACK_PAYLOAD_LIMIT;
  for (const btn of buttons) {
    const label = (btn.label || "").trim();
    if (!label || label.length > META_BUTTON_LABEL_LIMIT) {
      return baseFailure(
        "definitive_rejection",
        "INVALID_BUTTON_LABEL",
        `Button label must be between 1 and ${META_BUTTON_LABEL_LIMIT} characters.`,
        400
      );
    }
    if (btn.type === "web_url") {
      if (!input.capabilities.linkButtons) {
        return baseFailure(
          "unsupported_action",
          "CAPABILITY_LINK_BUTTONS_UNSUPPORTED",
          "Connected channel capabilities do not permit URL buttons.",
          422
        );
      }
      const rawUrl = (btn.url || "").trim();
      if (
        rawUrl.length > META_MAX_URL_LENGTH ||
        !/^https?:\/\//i.test(rawUrl)
      ) {
        return baseFailure(
          "definitive_rejection",
          "INVALID_BUTTON_URL",
          "URL button destination must be a valid http(s) URL within Meta limits.",
          400
        );
      }
    } else if (btn.type === "postback") {
      if (!btn.payload || btn.payload.length > maxPayloadLen) {
        return baseFailure(
          "definitive_rejection",
          "INVALID_POSTBACK_PAYLOAD",
          `Postback payload must be non-empty and <= ${maxPayloadLen} characters.`,
          400
        );
      }
    }
  }

  if (input.sendOptions?.quickReplies && input.actionKind === "private_reply") {
    return baseFailure(
      "unsupported_action",
      "QUICK_REPLIES_ON_PRIVATE_REPLY_UNSUPPORTED",
      "Meta Private Replies to comments do not support quick replies.",
      422
    );
  }

  return null;
}

export interface ProviderErrorLike {
  name?: string;
  kind?: string;
  code?: string;
  subcode?: number | null;
  httpStatus?: number | null;
  retryAfterSeconds?: number | null;
  message?: string;
}

export function isProviderErrorLike(err: unknown): err is ProviderErrorLike {
  return (
    typeof err === "object" &&
    err !== null &&
    ((err as { name?: string }).name === "ProviderError" ||
      typeof (err as { kind?: unknown }).kind === "string")
  );
}

export function normalizeSendSuccessResult(
  res: SendActionResult,
  providerMode: "live" | "sandbox",
  requestDigest?: string
): ProviderDispatchResult {
  const cleanId = (res.providerMessageId || "").trim();
  if (!cleanId) {
    return {
      ok: false,
      outcome: "outcome_unknown",
      providerMode,
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: null,
      httpStatus: 200,
      errorCode: "META_EMPTY_MESSAGE_ID",
      errorSubcode: null,
      sanitizedSummary:
        "Provider returned HTTP 200 without an authoritative message_id; manual reconciliation required.",
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: false,
      requestDigest,
    };
  }

  return {
    ok: true,
    outcome: "confirmed_acceptance",
    providerMode,
    confirmationSemantics: "provider_accepted_not_read_receipt",
    providerMessageId: cleanId,
    httpStatus: 200,
    errorCode: null,
    errorSubcode: null,
    sanitizedSummary: "Provider confirmed outbound acceptance.",
    retryAfterSeconds: null,
    cooldownSeconds: null,
    definitivelyUnsent: false,
    requestDigest,
  };
}

export function mapProviderErrorToDispatchResult(
  error: unknown,
  providerMode: "live" | "sandbox",
  requestDigest?: string
): ProviderDispatchResult {
  if (!isProviderErrorLike(error)) {
    const msg = error instanceof Error ? error.message : String(error ?? "Unknown error");
    return {
      ok: false,
      outcome: "outcome_unknown",
      providerMode,
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: null,
      httpStatus: null,
      errorCode: "UNEXPECTED_DISPATCH_ERROR",
      errorSubcode: null,
      sanitizedSummary: redactProviderSecrets(
        msg || "Unexpected dispatch exception; treating outcome as unknown."
      ),
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: false,
      requestDigest,
    };
  }

  const kind = error.kind || "rejected";
  const code = error.code || "PROVIDER_ERROR";
  const subcode = error.subcode != null ? String(error.subcode) : null;
  const httpStatus = error.httpStatus ?? null;
  const retryAfterSeconds = error.retryAfterSeconds ?? null;
  const summary = redactProviderSecrets(error.message || code);

  let outcome: ProviderDispatchOutcome = "definitive_rejection";
  switch (kind) {
    case "outcome_unknown":
      outcome = "outcome_unknown";
      break;
    case "rate_limit":
      outcome = "rate_limited";
      break;
    case "transient":
      outcome = "retryable_rejection";
      break;
    case "auth":
      outcome = "auth_failure";
      break;
    case "permission":
      outcome = "permission_failure";
      break;
    case "window_closed":
      outcome = "window_closed";
      break;
    case "private_reply_used":
    case "comment_ineligible":
      outcome = "invalid_recipient_or_media";
      break;
    case "unsupported_account":
      outcome = "unsupported_action";
      break;
    case "rejected":
    default: {
      const lower = `${code} ${summary}`.toLowerCase();
      if (
        lower.includes("recipient") ||
        lower.includes("matching user") ||
        lower.includes("not found") ||
        lower.includes("deleted") ||
        lower.includes("hidden") ||
        lower.includes("does not exist")
      ) {
        outcome = "invalid_recipient_or_media";
      } else if (lower.includes("unsupported")) {
        outcome = "unsupported_action";
      } else {
        outcome = "definitive_rejection";
      }
      break;
    }
  }

  return {
    ok: false,
    outcome,
    providerMode,
    confirmationSemantics: "provider_accepted_not_read_receipt",
    providerMessageId: null,
    httpStatus,
    errorCode: code,
    errorSubcode: subcode,
    sanitizedSummary: summary,
    retryAfterSeconds:
      outcome === "retryable_rejection" || outcome === "rate_limited"
        ? retryAfterSeconds ?? (outcome === "rate_limited" ? 60 : 30)
        : null,
    cooldownSeconds:
      outcome === "rate_limited" ? Math.max(retryAfterSeconds ?? 60, 15) : null,
    definitivelyUnsent: isDefinitivelyUnsentOutcome(outcome),
    rateLimited: outcome === "rate_limited",
    requestDigest,
  };
}

/**
 * Authoritative normalized provider outbound dispatch adapter.
 *
 * Enforces capability and payload checks before touching external APIs, computes a
 * canonical request digest, calls the underlying provider, and classifies every
 * possible outcome (including uncertain post-dispatch failures) deterministically.
 */
export async function dispatchOutboundViaProvider(
  provider: Pick<
    ChannelProvider,
    "providerMode" | "capabilities" | "sendPrivateReply" | "sendMessage" | "replyToComment"
  >,
  session: ChannelSession,
  input: DispatchViaProviderInput
): Promise<ProviderDispatchResult> {
  const effectiveCapabilities = resolveEffectiveSessionCapabilities(provider, session);
  const digest = computeOutboundRequestDigest({
    providerMode: provider.providerMode,
    connectionId: session.connectionId,
    actionKind: input.actionKind,
    targetId: input.targetId.trim(),
    stepTag: input.stepTag || "default",
    payload:
      input.actionKind === "public_reply"
        ? { commentId: input.targetId.trim(), text: input.publicReplyText || "" }
        : {
            recipientOrCommentId: input.targetId.trim(),
            message: input.message || {},
            options: input.sendOptions || {},
          },
  });

  const preflightRejection = validateOutboundActionBeforeSend({
    providerMode: provider.providerMode,
    actionKind: input.actionKind,
    targetId: input.targetId,
    capabilities: effectiveCapabilities,
    grantedScopes: session.grantedScopes,
    accessToken: session.accessToken,
    message: input.message,
    publicReplyText: input.publicReplyText,
    sendOptions: input.sendOptions,
    isLiveComment: input.isLiveComment,
  });

  if (preflightRejection) {
    return { ...preflightRejection, requestDigest: digest };
  }

  try {
    let result: SendActionResult;
    if (input.actionKind === "public_reply") {
      result = await provider.replyToComment(
        session,
        input.targetId.trim(),
        (input.publicReplyText || "").trim()
      );
    } else if (input.actionKind === "private_reply") {
      result = await provider.sendPrivateReply(
        session,
        input.targetId.trim(),
        input.message!
      );
    } else {
      result = await provider.sendMessage(
        session,
        input.targetId.trim(),
        input.message!,
        input.sendOptions
      );
    }

    return normalizeSendSuccessResult(result, provider.providerMode, digest);
  } catch (err) {
    return mapProviderErrorToDispatchResult(err, provider.providerMode, digest);
  }
}
