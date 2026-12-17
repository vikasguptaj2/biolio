/**
 * Pure outbound rate-limit scope mapping, ceiling bounding, cooldown checks,
 * and strict release-guard helpers (usable directly in Node unit tests).
 */

import type { DeliveryActionKind } from "../../../instadm/automation-schemas";

export type RateLimitScopeKind = "private_reply" | "direct_message" | "public_reply";

export const DEFAULT_HOURLY_PRIVATE_REPLY_CEILING = 750;
export const MAX_RATE_RETRY_AFTER_SECONDS = 3600;

export type AcquireRateSlotV2Result =
  | {
      allowed: true;
      slotId: number;
      used: number;
      ceiling: number;
      scopeKind: RateLimitScopeKind;
    }
  | {
      allowed: false;
      code:
        | "HOURLY_RATE_LIMIT_REACHED"
        | "ACCOUNT_COOLDOWN_ACTIVE"
        | "DISPATCH_KILLSWITCH_ACTIVE"
        | "AUTOMATION_DISABLED"
        | "CONNECTION_NOT_ELIGIBLE";
      used: number;
      ceiling: number;
      retryAfterSeconds: number;
      nextSlotAtIso: string;
      scopeKind: RateLimitScopeKind;
    };

export function resolveRateScopeForAction(
  actionKind: DeliveryActionKind,
  isCommentInitialReply: boolean
): RateLimitScopeKind {
  if (actionKind === "public_reply") {
    return "public_reply";
  }
  if (isCommentInitialReply && actionKind !== "content_dm") {
    return "private_reply";
  }
  return isCommentInitialReply ? "private_reply" : "direct_message";
}

export function clampRateCeiling(requested?: number | null): number {
  const n = typeof requested === "number" && Number.isFinite(requested)
    ? Math.trunc(requested)
    : DEFAULT_HOURLY_PRIVATE_REPLY_CEILING;
  return Math.min(Math.max(n, 1), DEFAULT_HOURLY_PRIVATE_REPLY_CEILING);
}

export function normalizeAcquireRateSlotV2Response(
  raw: unknown,
  scopeKind: RateLimitScopeKind,
  fallbackCeiling: number
): AcquireRateSlotV2Result {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("RATE_SLOT_V2_INVALID_RESPONSE");
  }
  const obj = raw as Record<string, unknown>;
  const used = Number(obj.used || 0);
  const ceiling = Number(obj.ceiling || fallbackCeiling);

  if (obj.allowed === true) {
    const slotId = Number(obj.slot_id);
    if (!Number.isFinite(slotId) || slotId <= 0) {
      throw new Error("RATE_SLOT_V2_MISSING_SLOT_ID");
    }
    return {
      allowed: true,
      slotId,
      used,
      ceiling,
      scopeKind,
    };
  }

  const retryAfterSeconds = Math.min(
    Math.max(1, Number(obj.retry_after_seconds || 60)),
    MAX_RATE_RETRY_AFTER_SECONDS
  );
  const rawNext = typeof obj.next_slot_at === "string" ? Date.parse(obj.next_slot_at) : Number.NaN;
  const nextSlotAtIso = Number.isFinite(rawNext)
    ? new Date(rawNext).toISOString()
    : new Date(Date.now() + retryAfterSeconds * 1000).toISOString();

  const rawCode = String(obj.code || "HOURLY_RATE_LIMIT_REACHED");
  const code =
    rawCode === "ACCOUNT_COOLDOWN_ACTIVE" ||
    rawCode === "DISPATCH_KILLSWITCH_ACTIVE" ||
    rawCode === "AUTOMATION_DISABLED" ||
    rawCode === "CONNECTION_NOT_ELIGIBLE"
      ? rawCode
      : "HOURLY_RATE_LIMIT_REACHED";

  return {
    allowed: false,
    code,
    used,
    ceiling,
    retryAfterSeconds,
    nextSlotAtIso,
    scopeKind,
  };
}

export function canReleaseRateSlot(definitivelyUnsent: boolean): boolean {
  return definitivelyUnsent === true;
}
