import type { CloudinaryDestroyResult } from "./cloudinary";

export const MEDIA_PURGE_BATCH_LIMIT = 50;
export const MEDIA_PURGE_CONCURRENCY = 4;
export const MEDIA_PURGE_DEADLINE_MS = 22_000;

type IntentPurgeOutcome =
  | { intentId: string; status: "processed"; destroyedAbandoned: boolean }
  | { intentId: string; status: "deadline_skipped" }
  | { intentId: string; status: "failed"; reason: string };

type PendingDeleteRetryOutcome =
  | { status: "ok"; updated: boolean }
  | { status: "deadline_skipped" }
  | { status: "failed"; dbError: boolean; reason: string };

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
  shouldStop?: () => boolean,
  onSkipped?: (item: T) => R,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const index = nextIndex++;
        if (index >= items.length) break;
        if (shouldStop?.() && onSkipped) {
          results[index] = onSkipped(items[index]);
          continue;
        }
        results[index] = await worker(items[index]);
      }
    }),
  );

  return results;
}

export interface StaleUploadIntentRecord {
  id: string;
  workspace_id: string;
  purpose: string;
  has_media_asset: boolean;
}

export interface PendingDeleteAssetRecord {
  id: string;
  workspace_id: string;
  cloudinary_public_id: string;
}

export interface ExpiredUploadPurgeDeps {
  claimStaleIntents(cutoffIso: string, batchLimit: number): Promise<StaleUploadIntentRecord[]>;
  buildPublicId(intent: StaleUploadIntentRecord): string;
  destroyProviderAsset(publicId: string, deadlineMs?: number): Promise<CloudinaryDestroyResult>;
  deleteProcessedIntents(intentIds: string[]): Promise<number>;
  releaseFailedIntents(intentIds: string[]): Promise<void>;
}

export interface ExpiredUploadPurgeResult {
  ok: boolean;
  lookupError: boolean;
  intentDeleteError: boolean;
  deadlineExceeded: boolean;
  claimedCount: number;
  cleanedAbandonedUploadAssets: number | null;
  deletedIntentReservations: number | null;
  preservedFailedReservations: number;
  providerFailureReasons: string[];
  moreWorkLikely: boolean;
}

export async function purgeExpiredUploadIntentsBatch(
  deps: ExpiredUploadPurgeDeps,
  cutoffIso: string,
  batchLimit = MEDIA_PURGE_BATCH_LIMIT,
  concurrency = MEDIA_PURGE_CONCURRENCY,
  deadlineMs?: number,
): Promise<ExpiredUploadPurgeResult> {
  let claimed: StaleUploadIntentRecord[];
  try {
    claimed = await deps.claimStaleIntents(cutoffIso, batchLimit);
  } catch {
    return {
      ok: false,
      lookupError: true,
      intentDeleteError: false,
      deadlineExceeded: false,
      claimedCount: 0,
      cleanedAbandonedUploadAssets: null,
      deletedIntentReservations: null,
      preservedFailedReservations: 0,
      providerFailureReasons: [],
      moreWorkLikely: false,
    };
  }

  const outcomes = await mapWithConcurrency<StaleUploadIntentRecord, IntentPurgeOutcome>(
    claimed,
    concurrency,
    async (intent): Promise<IntentPurgeOutcome> => {
      // Intents that already produced a media_assets row (finalized, published, pending_delete, or deleted)
      // must never trigger abandoned-upload destruction against Cloudinary.
      if (intent.has_media_asset) {
        return { intentId: intent.id, status: "processed", destroyedAbandoned: false };
      }

      const publicId = deps.buildPublicId(intent);
      const destroyRes = await deps.destroyProviderAsset(publicId, deadlineMs);
      if (destroyRes.ok) {
        return { intentId: intent.id, status: "processed", destroyedAbandoned: true };
      }
      if (destroyRes.reason === "DEADLINE_EXCEEDED") {
        return { intentId: intent.id, status: "deadline_skipped" };
      }

      return {
        intentId: intent.id,
        status: "failed",
        reason: destroyRes.reason || destroyRes.result || "PROVIDER_DESTROY_FAILED",
      };
    },
    deadlineMs !== undefined ? () => Date.now() >= deadlineMs : undefined,
    (intent): IntentPurgeOutcome => ({
      intentId: intent.id,
      status: "deadline_skipped",
    }),
  );

  const processedIntentIds: string[] = [];
  const failedIntentIds: string[] = [];
  const releaseIntentIds: string[] = [];
  const providerFailureReasons: string[] = [];
  let cleanedAbandonedUploadAssets = 0;
  let deadlineExceeded = false;

  for (const item of outcomes) {
    if (item.status === "processed") {
      processedIntentIds.push(item.intentId);
      if (item.destroyedAbandoned) {
        cleanedAbandonedUploadAssets += 1;
      }
    } else if (item.status === "deadline_skipped") {
      deadlineExceeded = true;
      releaseIntentIds.push(item.intentId);
    } else {
      failedIntentIds.push(item.intentId);
      releaseIntentIds.push(item.intentId);
      providerFailureReasons.push(item.reason);
    }
  }

  let releaseFailedError = false;
  if (releaseIntentIds.length > 0) {
    try {
      await deps.releaseFailedIntents(releaseIntentIds);
    } catch {
      releaseFailedError = true;
    }
  }

  let deletedIntentReservations = 0;
  let intentDeleteError = false;
  if (processedIntentIds.length > 0) {
    try {
      deletedIntentReservations = await deps.deleteProcessedIntents(processedIntentIds);
    } catch {
      intentDeleteError = true;
    }
  }

  return {
    ok: failedIntentIds.length === 0 && !intentDeleteError && !releaseFailedError,
    lookupError: false,
    intentDeleteError,
    deadlineExceeded,
    claimedCount: claimed.length,
    cleanedAbandonedUploadAssets,
    deletedIntentReservations: intentDeleteError ? null : deletedIntentReservations,
    preservedFailedReservations: releaseIntentIds.length,
    providerFailureReasons,
    moreWorkLikely: claimed.length >= batchLimit || deadlineExceeded,
  };
}

export interface PendingDeleteRetryDeps {
  listPendingDeleteAssets(batchLimit: number): Promise<PendingDeleteAssetRecord[]>;
  destroyProviderAsset(publicId: string, deadlineMs?: number): Promise<CloudinaryDestroyResult>;
  markAssetDeleted(workspaceId: string, assetId: string): Promise<boolean>;
}

export interface PendingDeleteRetryResult {
  ok: boolean;
  lookupError: boolean;
  deadlineExceeded: boolean;
  moreWorkLikely: boolean;
  attemptedCount: number;
  purgedPendingMediaAssets: number | null;
  preservedPendingMediaAssets: number;
  dbMarkFailures: number;
  providerFailureReasons: string[];
}

export async function retryPendingDeleteMediaAssetsBatch(
  deps: PendingDeleteRetryDeps,
  batchLimit = MEDIA_PURGE_BATCH_LIMIT,
  concurrency = MEDIA_PURGE_CONCURRENCY,
  deadlineMs?: number,
): Promise<PendingDeleteRetryResult> {
  let pendingAssets: PendingDeleteAssetRecord[];
  try {
    pendingAssets = await deps.listPendingDeleteAssets(batchLimit);
  } catch {
    return {
      ok: false,
      lookupError: true,
      deadlineExceeded: false,
      moreWorkLikely: false,
      attemptedCount: 0,
      purgedPendingMediaAssets: null,
      preservedPendingMediaAssets: 0,
      dbMarkFailures: 0,
      providerFailureReasons: [],
    };
  }

  const outcomes = await mapWithConcurrency<PendingDeleteAssetRecord, PendingDeleteRetryOutcome>(
    pendingAssets,
    concurrency,
    async (pending): Promise<PendingDeleteRetryOutcome> => {
      const destroyRes = await deps.destroyProviderAsset(pending.cloudinary_public_id, deadlineMs);
      if (!destroyRes.ok) {
        if (destroyRes.reason === "DEADLINE_EXCEEDED") {
          return { status: "deadline_skipped" };
        }
        return {
          status: "failed",
          dbError: false,
          reason: destroyRes.reason || destroyRes.result || "PROVIDER_DESTROY_FAILED",
        };
      }

      try {
        const updated = await deps.markAssetDeleted(pending.workspace_id, pending.id);
        return { status: "ok", updated };
      } catch {
        return { status: "failed", dbError: true, reason: "DB_MARK_FAILED" };
      }
    },
    deadlineMs !== undefined ? () => Date.now() >= deadlineMs : undefined,
    (): PendingDeleteRetryOutcome => ({ status: "deadline_skipped" }),
  );

  let purgedPendingMediaAssets = 0;
  let preservedPendingMediaAssets = 0;
  let failedPendingMediaAssets = 0;
  let dbMarkFailures = 0;
  let deadlineExceeded = false;
  const providerFailureReasons: string[] = [];

  for (const item of outcomes) {
    if (item.status === "ok") {
      if (item.updated) {
        purgedPendingMediaAssets += 1;
      }
    } else if (item.status === "deadline_skipped") {
      deadlineExceeded = true;
      preservedPendingMediaAssets += 1;
    } else {
      failedPendingMediaAssets += 1;
      preservedPendingMediaAssets += 1;
      if (item.dbError) {
        dbMarkFailures += 1;
      } else {
        providerFailureReasons.push(item.reason);
      }
    }
  }

  return {
    ok: failedPendingMediaAssets === 0 && dbMarkFailures === 0,
    lookupError: false,
    deadlineExceeded,
    moreWorkLikely: pendingAssets.length >= batchLimit || deadlineExceeded,
    attemptedCount: pendingAssets.length,
    purgedPendingMediaAssets,
    preservedPendingMediaAssets,
    dbMarkFailures,
    providerFailureReasons,
  };
}
