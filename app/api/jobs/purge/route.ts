import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { runMaintenanceSuite } from "@/lib/server/instadm/maintenance/runner";
import {
  cloudinaryAssetPublicId,
  destroyCloudinaryAuthenticatedAsset,
} from "@/lib/server/media/cloudinary";
import {
  MEDIA_PURGE_BATCH_LIMIT,
  MEDIA_PURGE_CONCURRENCY,
  MEDIA_PURGE_DEADLINE_MS,
  purgeExpiredUploadIntentsBatch,
  retryPendingDeleteMediaAssetsBatch,
} from "@/lib/server/media/purge";
import { createAdminClient } from "@/lib/supabase/admin";

function verifyCronAuth(request: NextRequest, envSecret?: string): boolean {
  if (!envSecret) return false;

  const xSecret = request.headers.get("x-cron-secret");
  if (xSecret && constantTimeCompare(xSecret, envSecret)) {
    return true;
  }

  const authHeader = request.headers.get("authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (constantTimeCompare(token, envSecret)) {
      return true;
    }
  }

  return false;
}

/**
 * DPDP RETENTION & BOUNDED MEDIA PURGE WORKER (`GET /api/jobs/purge`)
 * Reference: SECURITY.md §10, DATABASE.md §8, ROUTES_AND_ACCESS.md §4
 *
 * Runs daily to enforce strict privacy & storage hygiene:
 * - Purges Instagram comment webhooks older than 30 days.
 * - Purges raw analytics click/view events older than 90 days.
 * - Purges stale admin login attempts and expired admin sessions older than 30 days.
 * - Cleans abandoned pending checkout sessions older than 7 days.
 * - Claims and destroys bounded batches (max 50) of abandoned Cloudinary upload intents
 *   older than 1 day, deleting ONLY successfully processed reservations.
 * - Retries bounded batches (max 50) of `pending_delete` Cloudinary media deletions.
 * - Purges expired rate-limit buckets.
 */
export async function GET(request: NextRequest) {
  const env = getServerEnv();

  if (!verifyCronAuth(request, env.CRON_SECRET)) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Invalid cron secret." } },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const db = createAdminClient();
  const nowIso = new Date().toISOString();
  const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const oneDayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const results: Record<string, number | null> = {};
  const failedSteps: string[] = [];

  // 1. Purge Instagram webhook events & orchestrate InstaDM retention/cleanup tasks
  const [webhookPurge, maintSuite] = await Promise.all([
    db
      .from("instagram_webhook_events")
      .delete({ count: "exact" })
      .lte("retention_expires_at", nowIso),
    runMaintenanceSuite(
      {
        taskKeys: [
          "privacy_retention_cleanup",
          "expired_invite_oauth_cleanup",
          "abandoned_instadm_asset_cleanup",
        ],
        triggerSource: "cron_purge",
        force: true,
        budgetMs: 12_000,
      },
      db
    ),
  ]);
  if (webhookPurge.error) {
    console.error("[jobs/purge] instagram_webhook_events failed", { code: webhookPurge.error.code });
    failedSteps.push("purged_webhook_events");
    results.purged_webhook_events = null;
  } else {
    results.purged_webhook_events = webhookPurge.count ?? 0;
  }

  const privacyTask = maintSuite.results.privacy_retention_cleanup;
  if (!privacyTask || (privacyTask.claimed && privacyTask.status === "failed")) {
    console.error("[jobs/purge] instadm_inbound_events failed", { code: privacyTask?.errorCode ?? "PURGE_FAILED" });
    failedSteps.push("purged_instadm_inbound_events");
    results.purged_instadm_inbound_events = null;
  } else {
    results.purged_instadm_inbound_events = Number(
      privacyTask.metrics.purged_instadm_inbound_events ?? 0
    );
  }

  const authCleanupTask = maintSuite.results.expired_invite_oauth_cleanup;
  if (authCleanupTask?.claimed && authCleanupTask.status === "failed") {
    console.error("[jobs/purge] expired_invite_oauth_cleanup failed", { code: authCleanupTask.errorCode });
    failedSteps.push("purged_expired_auth_and_invites");
    results.deleted_oauth_nonces = null;
    results.deleted_mfa_used_codes = null;
    results.deleted_invitations = null;
    results.deleted_maintenance_runs = null;
  } else {
    results.deleted_oauth_nonces = Number(authCleanupTask?.metrics.deletedOauthNonces ?? 0);
    results.deleted_mfa_used_codes = Number(authCleanupTask?.metrics.deletedMfaUsedCodes ?? 0);
    results.deleted_invitations = Number(authCleanupTask?.metrics.deletedInvitations ?? 0);
    results.deleted_maintenance_runs = Number(authCleanupTask?.metrics.deletedMaintenanceRuns ?? 0);
  }

  const assetCleanupTask = maintSuite.results.abandoned_instadm_asset_cleanup;
  if (assetCleanupTask?.claimed && assetCleanupTask.status === "failed") {
    console.error("[jobs/purge] abandoned_instadm_asset_cleanup failed", { code: assetCleanupTask.errorCode });
    failedSteps.push("abandoned_instadm_asset_cleanup");
  }
  const skippedMaintenanceTasks = [
    privacyTask && !privacyTask.claimed ? "privacy_retention_cleanup" : null,
    authCleanupTask && !authCleanupTask.claimed ? "expired_invite_oauth_cleanup" : null,
    assetCleanupTask && !assetCleanupTask.claimed ? "abandoned_instadm_asset_cleanup" : null,
  ].filter((v): v is string => v !== null);

  // 2. Purge expired raw analytics events via authoritative DB RPC (retention_expires_at < now())
  const analyticsPurge = await db.rpc("purge_expired_analytics");
  if (analyticsPurge.error) {
    console.error("[jobs/purge] purge_expired_analytics failed", { code: analyticsPurge.error.code });
    failedSteps.push("purged_analytics_events");
    results.purged_analytics_events = null;
  } else {
    results.purged_analytics_events = Number(analyticsPurge.data ?? 0);
  }

  // 3. Purge admin login attempts and long-expired admin sessions older than 30 days
  const [loginAttemptsPurge, adminSessionsPurge] = await Promise.all([
    db.from("admin_login_attempts").delete({ count: "exact" }).lte("attempted_at", thirtyDaysAgoIso),
    db.from("admin_sessions").delete({ count: "exact" }).lt("expires_at", thirtyDaysAgoIso),
  ]);
  if (loginAttemptsPurge.error) {
    console.error("[jobs/purge] admin_login_attempts failed", { code: loginAttemptsPurge.error.code });
    failedSteps.push("purged_login_attempts");
    results.purged_login_attempts = null;
  } else {
    results.purged_login_attempts = loginAttemptsPurge.count ?? 0;
  }
  if (adminSessionsPurge.error) {
    console.error("[jobs/purge] admin_sessions failed", { code: adminSessionsPurge.error.code });
    failedSteps.push("purged_expired_admin_sessions");
    results.purged_expired_admin_sessions = null;
  } else {
    results.purged_expired_admin_sessions = adminSessionsPurge.count ?? 0;
  }

  // 4. Purge stale uncompleted checkout sessions older than 7 days
  const checkoutPurge = await db
    .from("checkout_sessions")
    .delete({ count: "exact" })
    .eq("status", "pending")
    .lte("created_at", sevenDaysAgoIso);
  if (checkoutPurge.error) {
    console.error("[jobs/purge] checkout_sessions failed", { code: checkoutPurge.error.code });
    failedSteps.push("purged_stale_checkouts");
    results.purged_stale_checkouts = null;
  } else {
    results.purged_stale_checkouts = checkoutPurge.count ?? 0;
  }

  // 5. Reconcile bounded batch of abandoned upload intents & retry pending Cloudinary deletions
  const mediaPurgeDeadlineMs = Date.now() + MEDIA_PURGE_DEADLINE_MS;
  const intentCleanup = await purgeExpiredUploadIntentsBatch(
    {
      async claimStaleIntents(cutoff, limit) {
        const { data, error } = await db.rpc("claim_stale_media_upload_intents", {
          p_older_than: cutoff,
          p_limit: limit,
        });
        if (error) {
          console.error("[jobs/purge] claim_stale_media_upload_intents failed", { code: error.code });
          throw error;
        }
        return data || [];
      },
      buildPublicId(intent) {
        return cloudinaryAssetPublicId(intent.workspace_id, intent.purpose, intent.id);
      },
      destroyProviderAsset(publicId, deadlineMs) {
        return destroyCloudinaryAuthenticatedAsset(publicId, { deadlineMs });
      },
      async deleteProcessedIntents(intentIds) {
        const { count, error } = await db
          .from("media_upload_intents")
          .delete({ count: "exact" })
          .in("id", intentIds);
        if (error) {
          console.error("[jobs/purge] delete processed media_upload_intents failed", { code: error.code });
          throw error;
        }
        return count ?? 0;
      },
      async releaseFailedIntents(intentIds) {
        const { error } = await db.rpc("release_failed_media_upload_intents", {
          p_ids: intentIds,
        });
        if (error) {
          console.error("[jobs/purge] release_failed_media_upload_intents failed", { code: error.code });
          throw error;
        }
      },
    },
    oneDayAgoIso,
    MEDIA_PURGE_BATCH_LIMIT,
    MEDIA_PURGE_CONCURRENCY,
    mediaPurgeDeadlineMs,
  );

  const [pendingDeleteRetry, rateLimitsPurge] = await Promise.all([
    retryPendingDeleteMediaAssetsBatch(
      {
        async listPendingDeleteAssets(limit) {
          const { data, error } = await db
            .from("media_assets")
            .select("id,workspace_id,cloudinary_public_id")
            .eq("lifecycle_state", "pending_delete")
            .order("updated_at", { ascending: true })
            .order("id", { ascending: true })
            .limit(limit);
          if (error) {
            console.error("[jobs/purge] pending_delete media_assets lookup failed", { code: error.code });
            throw error;
          }
          return data || [];
        },
        destroyProviderAsset(publicId, deadlineMs) {
          return destroyCloudinaryAuthenticatedAsset(publicId, { deadlineMs });
        },
        async markAssetDeleted(wsId, assetId) {
          const { data, error } = await db.rpc("complete_media_asset_retirement", {
            p_workspace_id: wsId,
            p_asset_id: assetId,
          });
          if (error) {
            console.error("[jobs/purge] complete_media_asset_retirement failed", { code: error.code });
            throw error;
          }
          const outcome = data && typeof data === "object" && !Array.isArray(data)
            ? (data as Record<string, unknown>)
            : null;
          return outcome?.transitioned === true;
        },
      },
      MEDIA_PURGE_BATCH_LIMIT,
      MEDIA_PURGE_CONCURRENCY,
      mediaPurgeDeadlineMs,
    ),
    db.from("rate_limits").delete({ count: "exact" }).lt("reset_at", oneDayAgoIso),
  ]);

  results.cleaned_abandoned_upload_assets = intentCleanup.cleanedAbandonedUploadAssets;
  results.purged_media_upload_intents = intentCleanup.deletedIntentReservations;
  results.preserved_abandoned_upload_intents = intentCleanup.preservedFailedReservations;

  if (intentCleanup.lookupError || intentCleanup.providerFailureReasons.length > 0) {
    failedSteps.push("cleaned_abandoned_upload_assets");
  }
  if (intentCleanup.intentDeleteError) {
    failedSteps.push("purged_media_upload_intents");
  }

  results.purged_pending_media_assets = pendingDeleteRetry.purgedPendingMediaAssets;
  results.preserved_pending_media_assets = pendingDeleteRetry.preservedPendingMediaAssets;
  if (!pendingDeleteRetry.ok) {
    failedSteps.push("purged_pending_media_assets");
  }

  if (rateLimitsPurge.error) {
    console.error("[jobs/purge] rate_limits failed", { code: rateLimitsPurge.error.code });
    failedSteps.push("purged_rate_limits");
    results.purged_rate_limits = null;
  } else {
    results.purged_rate_limits = rateLimitsPurge.count ?? 0;
  }

  const budgetExceeded =
    intentCleanup.deadlineExceeded ||
    pendingDeleteRetry.deadlineExceeded ||
    maintSuite.budgetExceeded;
  const moreWorkLikely = intentCleanup.moreWorkLikely || pendingDeleteRetry.moreWorkLikely;
  const maintenanceSummary = {
    ok: maintSuite.ok,
    completedTasks: maintSuite.completedTasks,
    failedTasks: maintSuite.failedTasks,
    skippedTasks: maintSuite.skippedTasks,
    skippedTaskKeys: skippedMaintenanceTasks,
    budgetExceeded: maintSuite.budgetExceeded,
  };

  if (failedSteps.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        failedSteps,
        providerFailureReasons: [
          ...intentCleanup.providerFailureReasons,
          ...pendingDeleteRetry.providerFailureReasons,
        ],
        purged: results,
        maintenance: maintenanceSummary,
        budgetExceeded,
        moreWorkLikely,
        completed_at: new Date().toISOString(),
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      purged: results,
      maintenance: maintenanceSummary,
      budgetExceeded,
      moreWorkLikely,
      completed_at: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
