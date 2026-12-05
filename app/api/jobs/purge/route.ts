import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { destroyCloudinaryAuthenticatedAsset } from "@/lib/server/media/cloudinary";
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
 * DPDP RETENTION PURGE CRON WORKER (`GET /api/jobs/purge`)
 * Reference: SECURITY.md §10, DATABASE.md §8, ROUTES_AND_ACCESS.md §4
 *
 * Runs daily to enforce strict privacy compliance:
 * - Purges Instagram comment webhooks older than 30 days (Meta & DPDP contract).
 * - Purges raw analytics click/view events older than 90 days.
 * - Purges stale admin login attempts older than 30 days.
 * - Cleans abandoned pending checkout sessions older than 7 days.
 */
export async function GET(request: NextRequest) {
  const env = getServerEnv();

  if (!verifyCronAuth(request, env.CRON_SECRET)) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Invalid cron secret." } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const db = createAdminClient();
  const nowIso = new Date().toISOString();
  const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const oneDayAgoIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const results: Record<string, number | null> = {};
  const failedSteps: string[] = [];

  // 1. Purge Instagram webhook events where retention has expired
  const webhookPurge = await db
    .from("instagram_webhook_events")
    .delete({ count: "exact" })
    .lte("retention_expires_at", nowIso);
  if (webhookPurge.error) {
    console.error("[jobs/purge] instagram_webhook_events failed", { code: webhookPurge.error.code });
    failedSteps.push("purged_webhook_events");
    results.purged_webhook_events = null;
  } else {
    results.purged_webhook_events = webhookPurge.count ?? 0;
  }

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

  // 5. Reconcile abandoned Cloudinary upload intents & retry pending media deletions before purging
  const [staleIntents, pendingDeletes] = await Promise.all([
    db
      .from("media_upload_intents")
      .select("id,workspace_id,purpose")
      .lt("created_at", oneDayAgoIso)
      .limit(50),
    db
      .from("media_assets")
      .select("id,workspace_id,cloudinary_public_id")
      .eq("lifecycle_state", "pending_delete")
      .limit(50),
  ]);

  if (staleIntents.error) {
    console.error("[jobs/purge] stale media_upload_intents lookup failed", { code: staleIntents.error.code });
    failedSteps.push("cleaned_abandoned_upload_assets");
    results.cleaned_abandoned_upload_assets = null;
  } else {
    let cleanedAbandonedUploadAssets = 0;
    const expiredIntentIds = (staleIntents.data || []).map((intent) => intent.id);
    let finalizedIntentIds = new Set<string>();
    if (expiredIntentIds.length) {
      const existingAssets = await db
        .from("media_assets")
        .select("id")
        .in("id", expiredIntentIds);
      if (existingAssets.error) {
        console.error("[jobs/purge] finalized media_assets lookup failed", { code: existingAssets.error.code });
        failedSteps.push("cleaned_abandoned_upload_assets");
        results.cleaned_abandoned_upload_assets = null;
      } else {
        finalizedIntentIds = new Set((existingAssets.data || []).map((row) => row.id));
      }
    }

    if (!failedSteps.includes("cleaned_abandoned_upload_assets")) {
      for (const intent of staleIntents.data || []) {
        if (finalizedIntentIds.has(intent.id)) continue;
        const publicId = `biolio/workspaces/${intent.workspace_id}/${intent.purpose}/asset_${intent.id.replaceAll("-", "")}`;
        const res = await destroyCloudinaryAuthenticatedAsset(publicId);
        if (res.ok) cleanedAbandonedUploadAssets++;
      }
      results.cleaned_abandoned_upload_assets = cleanedAbandonedUploadAssets;
    }
  }

  if (pendingDeletes.error) {
    console.error("[jobs/purge] pending_delete media_assets lookup failed", { code: pendingDeletes.error.code });
    failedSteps.push("purged_pending_media_assets");
    results.purged_pending_media_assets = null;
  } else {
    let purgedPendingMediaAssets = 0;
    for (const pending of pendingDeletes.data || []) {
      const res = await destroyCloudinaryAuthenticatedAsset(pending.cloudinary_public_id);
      if (res.ok) {
        const { error: markErr } = await db
          .from("media_assets")
          .update({ lifecycle_state: "deleted", updated_at: nowIso })
          .eq("id", pending.id)
          .eq("workspace_id", pending.workspace_id)
          .eq("lifecycle_state", "pending_delete");
        if (!markErr) purgedPendingMediaAssets++;
      }
    }
    results.purged_pending_media_assets = purgedPendingMediaAssets;
  }

  // 6. Purge expired rate-limit buckets and stale media upload intents (> 1 day old)
  const [rateLimitsPurge, uploadIntentsPurge] = await Promise.all([
    db.from("rate_limits").delete({ count: "exact" }).lt("reset_at", oneDayAgoIso),
    db.from("media_upload_intents").delete({ count: "exact" }).lt("created_at", oneDayAgoIso),
  ]);
  if (rateLimitsPurge.error) {
    console.error("[jobs/purge] rate_limits failed", { code: rateLimitsPurge.error.code });
    failedSteps.push("purged_rate_limits");
    results.purged_rate_limits = null;
  } else {
    results.purged_rate_limits = rateLimitsPurge.count ?? 0;
  }
  if (uploadIntentsPurge.error) {
    console.error("[jobs/purge] media_upload_intents failed", { code: uploadIntentsPurge.error.code });
    failedSteps.push("purged_media_upload_intents");
    results.purged_media_upload_intents = null;
  } else {
    results.purged_media_upload_intents = uploadIntentsPurge.count ?? 0;
  }

  if (failedSteps.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        failedSteps,
        purged: results,
        completed_at: new Date().toISOString(),
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }

  return NextResponse.json(
    {
      ok: true,
      purged: results,
      completed_at: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

