import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  canReleaseRateSlot,
  clampRateCeiling,
  normalizeAcquireRateSlotV2Response,
  type AcquireRateSlotV2Result,
  type RateLimitScopeKind,
} from "@/lib/server/instadm/engine/rate-limit-core";

/** Meta Graph API limit for private replies per professional Instagram account. */
export const PRIVATE_REPLIES_PER_HOUR = 750;

export type PrivateReplySlotResult =
  | { taken: true; used: number; ceiling: number; slotId?: number }
  | {
      taken: false;
      used: number;
      ceiling: number;
      retryAfterSeconds: number;
      nextSlotAtIso: string;
      code?: string;
    };

/**
 * Scope-aware Phase 7 rolling 1-hour PostgreSQL rate budget (`private_integrations.instadm_rate_windows`),
 * enforcing account cooldowns and killswitches cleanly across workers without Redis.
 */
export async function takeOutboundRateSlotV2(params: {
  connectionId: string;
  deliveryId?: string;
  actionId?: string;
  scopeKind: RateLimitScopeKind;
  maxPerHour?: number;
}): Promise<AcquireRateSlotV2Result> {
  const adminDb = createAdminClient();
  const limit = clampRateCeiling(params.maxPerHour);

  const { data, error } = await adminDb.rpc("instadm_acquire_account_rate_slot_v2", {
    p_connection_id: params.connectionId,
    p_delivery_id: params.deliveryId ?? undefined,
    p_action_id: params.actionId ?? undefined,
    p_scope_kind: params.scopeKind,
    p_max_per_hour: limit,
  });

  if (error) {
    throw new Error(`RATE_SLOT_ACQUIRE_FAILED: ${error.message}`);
  }

  return normalizeAcquireRateSlotV2Response(data, params.scopeKind, limit);
}

/**
 * Releases an acquired rolling-window slot ONLY when `definitivelyUnsent === true`
 * and the underlying attempt did not start external dispatch or enter outcome_unknown.
 */
export async function releaseOutboundRateSlotV2(params: {
  slotId?: number | null;
  connectionId?: string;
  attemptId?: string;
  definitivelyUnsent: boolean;
}): Promise<boolean> {
  if (!canReleaseRateSlot(params.definitivelyUnsent)) {
    return false;
  }

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_release_account_rate_slot_v2", {
    p_slot_id: params.slotId ?? undefined,
    p_connection_id: params.connectionId ?? undefined,
    p_attempt_id: params.attemptId ?? undefined,
    p_definitively_unsent: true,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }

  return (data as Record<string, unknown>).released === true;
}

/**
 * Backwards-compatible wrapper for legacy private-reply callers.
 */
export async function takePrivateReplySlot(params: {
  connectionId: string;
  deliveryId?: string;
  actionId?: string;
  maxPerHour?: number;
}): Promise<PrivateReplySlotResult> {
  const res = await takeOutboundRateSlotV2({
    connectionId: params.connectionId,
    deliveryId: params.deliveryId,
    actionId: params.actionId,
    scopeKind: "private_reply",
    maxPerHour: params.maxPerHour,
  });

  if (res.allowed) {
    return {
      taken: true,
      used: res.used,
      ceiling: res.ceiling,
      slotId: res.slotId,
    };
  }

  return {
    taken: false,
    used: res.used,
    ceiling: res.ceiling,
    retryAfterSeconds: res.retryAfterSeconds,
    nextSlotAtIso: res.nextSlotAtIso,
    code: res.code,
  };
}

/**
 * Backwards-compatible wrapper for releasing definitively-unsent slots.
 */
export async function releasePrivateReplySlot(params: {
  connectionId: string;
  deliveryId?: string;
  slotId?: number | null;
  attemptId?: string;
  definitivelyUnsent?: boolean;
}): Promise<boolean> {
  return releaseOutboundRateSlotV2({
    slotId: params.slotId,
    connectionId: params.connectionId,
    attemptId: params.attemptId,
    definitivelyUnsent: params.definitivelyUnsent ?? true,
  });
}
