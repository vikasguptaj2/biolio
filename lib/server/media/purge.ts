import type { CloudinaryDestroyResult } from "./cloudinary";

export const MEDIA_PURGE_BATCH_LIMIT = 50;
export const MEDIA_PURGE_CONCURRENCY = 4;

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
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
  destroyProviderAsset(publicId: string): Promise<CloudinaryDestroyResult>;
  deleteProcessedIntents(intentIds: string[]): Promise<number>;
  releaseFailedIntents(intentIds: string[]): Promise<void>;
}

export interface ExpiredUploadPurgeResult {
  ok: boolean;
  lookupError: boolean;
  intentDeleteError: boolean;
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
): Promise<ExpiredUploadPurgeResult> {
  let claimed: StaleUploadIntentRecord[];
  try {
    claimed = await deps.claimStaleIntents(cutoffIso, batchLimit);
  } catch {
    return {
      ok: false,
      lookupError: true,
      intentDeleteError: false,
      claimedCount: 0,
      cleanedAbandonedUploadAssets: null,
      deletedIntentReservations: null,
      preservedFailedReservations: 0,
      providerFailureReasons: [],
      moreWorkLikely: false,
    };
  }

  const outcomes = await mapWithConcurrency(claimed, concurrency, async (intent) => {
    // Intents that already produced a media_assets row (finalized, published, pending_delete, or deleted)
    // must never trigger abandoned-upload destruction against Cloudinary.
    if (intent.has_media_asset) {
      return { intentId: intent.id, processed: true as const, destroyedAbandoned: false };
    }

    const publicId = deps.buildPublicId(intent);
    const destroyRes = await deps.destroyProviderAsset(publicId);
    if (destroyRes.ok) {
      return { intentId: intent.id, processed: true as const, destroyedAbandoned: true };
    }

    return {
      intentId: intent.id,
      processed: false as const,
      reason: destroyRes.reason || destroyRes.result || "PROVIDER_DESTROY_FAILED",
    };
  });

  const processedIntentIds: string[] = [];
  const failedIntentIds: string[] = [];
  const providerFailureReasons: string[] = [];
  let cleanedAbandonedUploadAssets = 0;

  for (const item of outcomes) {
    if (item.processed) {
      processedIntentIds.push(item.intentId);
      if (item.destroyedAbandoned) {
        cleanedAbandonedUploadAssets += 1;
      }
    } else {
      failedIntentIds.push(item.intentId);
      providerFailureReasons.push(item.reason);
    }
  }

  let releaseFailedError = false;
  if (failedIntentIds.length > 0) {
    try {
      await deps.releaseFailedIntents(failedIntentIds);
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
    claimedCount: claimed.length,
    cleanedAbandonedUploadAssets,
    deletedIntentReservations: intentDeleteError ? null : deletedIntentReservations,
    preservedFailedReservations: failedIntentIds.length,
    providerFailureReasons,
    moreWorkLikely: claimed.length >= batchLimit,
  };
}

export interface PendingDeleteRetryDeps {
  listPendingDeleteAssets(batchLimit: number): Promise<PendingDeleteAssetRecord[]>;
  destroyProviderAsset(publicId: string): Promise<CloudinaryDestroyResult>;
  markAssetDeleted(workspaceId: string, assetId: string): Promise<boolean>;
}

export interface PendingDeleteRetryResult {
  ok: boolean;
  lookupError: boolean;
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
): Promise<PendingDeleteRetryResult> {
  let pendingAssets: PendingDeleteAssetRecord[];
  try {
    pendingAssets = await deps.listPendingDeleteAssets(batchLimit);
  } catch {
    return {
      ok: false,
      lookupError: true,
      attemptedCount: 0,
      purgedPendingMediaAssets: null,
      preservedPendingMediaAssets: 0,
      dbMarkFailures: 0,
      providerFailureReasons: [],
    };
  }

  const outcomes = await mapWithConcurrency(pendingAssets, concurrency, async (pending) => {
    const destroyRes = await deps.destroyProviderAsset(pending.cloudinary_public_id);
    if (!destroyRes.ok) {
      return {
        ok: false as const,
        dbError: false,
        reason: destroyRes.reason || destroyRes.result || "PROVIDER_DESTROY_FAILED",
      };
    }

    try {
      const updated = await deps.markAssetDeleted(pending.workspace_id, pending.id);
      return { ok: true as const, updated };
    } catch {
      return { ok: false as const, dbError: true, reason: "DB_MARK_FAILED" };
    }
  });

  let purgedPendingMediaAssets = 0;
  let preservedPendingMediaAssets = 0;
  let dbMarkFailures = 0;
  const providerFailureReasons: string[] = [];

  for (const item of outcomes) {
    if (item.ok) {
      if (item.updated) {
        purgedPendingMediaAssets += 1;
      }
    } else {
      preservedPendingMediaAssets += 1;
      if (item.dbError) {
        dbMarkFailures += 1;
      } else {
        providerFailureReasons.push(item.reason);
      }
    }
  }

  return {
    ok: preservedPendingMediaAssets === 0 && dbMarkFailures === 0,
    lookupError: false,
    attemptedCount: pendingAssets.length,
    purgedPendingMediaAssets,
    preservedPendingMediaAssets,
    dbMarkFailures,
    providerFailureReasons,
  };
}
