import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

/** Meta Graph API limit for private replies per professional Instagram account. */
export const PRIVATE_REPLIES_PER_HOUR = 750;

export type PrivateReplySlotResult =
  | { taken: true; used: number; ceiling: number }
  | {
      taken: false;
      used: number;
      ceiling: number;
      retryAfterSeconds: number;
      nextSlotAtIso: string;
    };

/**
 * Per-connection rolling 1-hour PostgreSQL rate budget (`private_integrations.instadm_rate_windows`),
 * keeping Stage 6 free of Redis while preserving strict multi-worker serialization.
 */
export async function takePrivateReplySlot(params: {
  connectionId: string;
  deliveryId?: string;
  maxPerHour?: number;
}): Promise<PrivateReplySlotResult> {
  const adminDb = createAdminClient();
  const limit = Math.min(
    Math.max(params.maxPerHour ?? PRIVATE_REPLIES_PER_HOUR, 1),
    PRIVATE_REPLIES_PER_HOUR
  );

  const { data, error } = await adminDb.rpc("instadm_acquire_account_rate_slot", {
    p_connection_id: params.connectionId,
    p_delivery_id: params.deliveryId ?? undefined,
    p_max_per_hour: limit,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(
      `RATE_SLOT_ACQUIRE_FAILED: ${error?.message || "Unexpected rate limiter response."}`
    );
  }

  const obj = data as Record<string, unknown>;
  const used = Number(obj.used || 0);
  const ceiling = Number(obj.ceiling || limit);

  if (obj.allowed === true) {
    return { taken: true, used, ceiling };
  }

  const retryAfterSeconds = Math.max(1, Number(obj.retry_after_seconds || 60));
  const rawNext = typeof obj.next_slot_at === "string" ? Date.parse(obj.next_slot_at) : Number.NaN;
  const nextSlotAtIso = Number.isFinite(rawNext)
    ? new Date(rawNext).toISOString()
    : new Date(Date.now() + retryAfterSeconds * 1000).toISOString();

  return {
    taken: false,
    used,
    ceiling,
    retryAfterSeconds,
    nextSlotAtIso,
  };
}

/**
 * Releases the acquired rolling-window slot when a private-reply request is
 * definitively rejected before delivery (never called on transient or outcome_unknown).
 */
export async function releasePrivateReplySlot(params: {
  connectionId: string;
  deliveryId?: string;
}): Promise<boolean> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_release_account_rate_slot", {
    p_connection_id: params.connectionId,
    p_delivery_id: params.deliveryId ?? undefined,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return false;
  }

  return (data as Record<string, unknown>).released === true;
}
