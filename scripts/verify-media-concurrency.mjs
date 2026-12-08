import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import {
  assertAppTargetsSameLocalSupabase,
  assertIsolatedCloudinaryTestNamespace,
  assertLocalSupabaseEnv,
} from "./lib/local-env-guard.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

async function run() {
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    checkAppUrl: appUrl,
  });
  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  const testFolderPrefix = assertIsolatedCloudinaryTestNamespace();
  assert.ok(process.env.CRON_SECRET, "CRON_SECRET is required for bounded purge verification.");

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const email = `concurrency-${runId}@biolio.invalid`;
  const handle = `conc_${runId.slice(0, 12)}`;
  const password = "BiolioConcurrency!2026";
  let userId = null;
  let workspaceId = null;
  let profileId = null;

  try {
    console.log("0. Provision isolated local creator workspace for concurrency tests...");
    const { data: userRes, error: userErr } = await adminDb.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: "Concurrency Fixture" },
    });
    assert.ifError(userErr);
    userId = userRes?.user?.id || null;
    assert.ok(userId);

    const authDb = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signInData, error: signInErr } = await authDb.auth.signInWithPassword({ email, password });
    assert.ifError(signInErr);
    const authedClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${signInData.session.access_token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: provData, error: provErr } = await authedClient.rpc("provision_bio_workspace", {
      p_handle: handle,
      p_display_name: "Concurrency Studio",
      p_creator_role: "Photographer",
      p_template_id: "sunday-studio",
    });
    assert.ifError(provErr);
    assert.equal(provData?.status, "provisioned");
    workspaceId = provData.workspace_id;
    profileId = provData.bio_profile_id;

    console.log("1. Parallel Postgres race: 12 rounds of concurrent save_bio_studio vs begin_media_asset_retirement...");
    for (let round = 0; round < 12; round++) {
      const assetId = crypto.randomUUID();
      const publicId = `${testFolderPrefix}/${workspaceId}/gallery/asset_${assetId.replaceAll("-", "")}`;
      const { error: insErr } = await adminDb.from("media_assets").insert({
        id: assetId,
        workspace_id: workspaceId,
        uploaded_by: userId,
        purpose: "gallery",
        cloudinary_asset_id: `cld_conc_${runId}_${round}`,
        cloudinary_public_id: publicId,
        resource_type: "image",
        delivery_type: "authenticated",
        format: "png",
        bytes: 128,
        secure_url: `/api/media/assets/${assetId}`,
        lifecycle_state: "finalized",
      });
      assert.ifError(insErr);

      const { data: prof } = await adminDb
        .from("bio_profiles")
        .select("draft_version")
        .eq("workspace_id", workspaceId)
        .single();
      const expectedVersion = prof.draft_version;

      const [saveRpc, retireRpc] = await Promise.all([
        adminDb.rpc("save_bio_studio", {
          p_workspace_id: workspaceId,
          p_actor_id: userId,
          p_expected_draft_version: expectedVersion,
          p_profile: {},
          p_links: null,
          p_gallery: [
            {
              title: `Race Item ${round}`,
              media_type: "image",
              media_asset_id: assetId,
              external_url: `/api/media/assets/${assetId}`,
              status: "published",
              position: 0,
            },
          ],
          p_collaborations: null,
          p_blog_posts: null,
          p_publish: false,
        }),
        adminDb.rpc("begin_media_asset_retirement", {
          p_workspace_id: workspaceId,
          p_asset_id: assetId,
        }),
      ]);
      assert.ifError(saveRpc.error);
      assert.ifError(retireRpc.error);

      const saveOk = saveRpc.data?.ok === true;
      const retiredOutcome = retireRpc.data?.outcome;
      assert.ok(
        (saveOk && retiredOutcome === "in_use") ||
          (!saveOk && saveRpc.data?.code === "INVALID_MEDIA_REFERENCE" && retiredOutcome === "marked_pending_delete"),
        `Round ${round} violated mutex invariant: save=${JSON.stringify(saveRpc.data)} retire=${JSON.stringify(retireRpc.data)}`,
      );

      const { data: assetAfter } = await adminDb
        .from("media_assets")
        .select("lifecycle_state")
        .eq("id", assetId)
        .single();
      const { data: galleryAfter } = await adminDb
        .from("bio_gallery_items")
        .select("id")
        .eq("workspace_id", workspaceId)
        .eq("media_asset_id", assetId);

      if (saveOk) {
        assert.equal(assetAfter.lifecycle_state, "finalized", "Attached asset must remain finalized");
        assert.equal(galleryAfter.length, 1, "Winning save must attach the asset");
      } else {
        assert.equal(assetAfter.lifecycle_state, "pending_delete", "Winning retire must mark pending_delete");
        assert.equal(galleryAfter.length, 0, "Rejected save must NOT attach retired asset");
      }
    }

    // Clear gallery before testing >1000 row reference scan
    const { data: profClear } = await adminDb.from("bio_profiles").select("draft_version").eq("workspace_id", workspaceId).single();
    const cleared = await adminDb.rpc("save_bio_studio", {
      p_workspace_id: workspaceId,
      p_actor_id: userId,
      p_expected_draft_version: profClear.draft_version,
      p_profile: {},
      p_links: [],
      p_gallery: [],
      p_collaborations: null,
      p_blog_posts: null,
      p_publish: false,
    });
    assert.ifError(cleared.error);
    assert.equal(cleared.data?.ok, true);

    console.log("2. Verify non-truncated >1000-row reference detection inside PostgreSQL...");
    const deepAssetId = crypto.randomUUID();
    const { error: deepAssetErr } = await adminDb.from("media_assets").insert({
      id: deepAssetId,
      workspace_id: workspaceId,
      uploaded_by: userId,
      purpose: "gallery",
      cloudinary_asset_id: `cld_deep_${runId}`,
      cloudinary_public_id: `${testFolderPrefix}/${workspaceId}/gallery/asset_${deepAssetId.replaceAll("-", "")}`,
      resource_type: "image",
      delivery_type: "authenticated",
      format: "png",
      bytes: 128,
      secure_url: `/api/media/assets/${deepAssetId}`,
      lifecycle_state: "finalized",
    });
    assert.ifError(deepAssetErr);

    // Insert 1,100 rows (> PostgREST default max_rows = 1000) with target asset on position 1,099
    const bulkRows = Array.from({ length: 1100 }, (_, i) => ({
      bio_profile_id: profileId,
      workspace_id: workspaceId,
      media_asset_id: i === 1099 ? deepAssetId : null,
      title: `Bulk Row ${i}`,
      media_type: "image",
      external_url: i === 1099 ? `/api/media/assets/${deepAssetId}` : "https://example.org/bulk.jpg",
      status: "draft",
      position: i,
    }));
    const { error: chunk1Err } = await adminDb.from("bio_gallery_items").insert(bulkRows.slice(0, 600));
    assert.ifError(chunk1Err);
    const { error: chunk2Err } = await adminDb.from("bio_gallery_items").insert(bulkRows.slice(600));
    assert.ifError(chunk2Err);

    const { data: deepRefs, error: deepRefsErr } = await adminDb.rpc("get_workspace_media_references", {
      p_workspace_id: workspaceId,
    });
    assert.ifError(deepRefsErr);
    assert.ok(
      Array.isArray(deepRefs?.draftIds) && deepRefs.draftIds.includes(deepAssetId),
      "get_workspace_media_references must find asset at row #1099 beyond 1,000-row limit",
    );
    const { data: deepRetire, error: deepRetireErr } = await adminDb.rpc("begin_media_asset_retirement", {
      p_workspace_id: workspaceId,
      p_asset_id: deepAssetId,
    });
    assert.ifError(deepRetireErr);
    assert.equal(deepRetire?.outcome, "in_use", "begin_media_asset_retirement must block asset at row #1099");
    assert.equal(deepRetire?.scope, "draft");

    // Clean bulk rows
    await adminDb.from("bio_gallery_items").delete().eq("workspace_id", workspaceId);

    console.log("3. Concurrent finalize_media_upload vs claim_stale_media_upload_intents & SKIP LOCKED partitioning...");
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const finalizedExpiredId = crypto.randomUUID();
    const { error: finAssetErr } = await adminDb.from("media_assets").insert({
      id: finalizedExpiredId,
      workspace_id: workspaceId,
      uploaded_by: userId,
      purpose: "gallery",
      cloudinary_asset_id: `cld_fin_exp_${runId}`,
      cloudinary_public_id: `${testFolderPrefix}/${workspaceId}/gallery/asset_${finalizedExpiredId.replaceAll("-", "")}`,
      resource_type: "image",
      delivery_type: "authenticated",
      format: "png",
      bytes: 128,
      secure_url: `/api/media/assets/${finalizedExpiredId}`,
      lifecycle_state: "finalized",
    });
    assert.ifError(finAssetErr);

    const abandonedIds = Array.from({ length: 64 }, () => crypto.randomUUID());
    const allExpiredIntentRows = [
      { id: finalizedExpiredId, workspace_id: workspaceId, actor_id: userId, purpose: "gallery", created_at: twoDaysAgo },
      ...abandonedIds.map((id) => ({
        id,
        workspace_id: workspaceId,
        actor_id: userId,
        purpose: "gallery",
        created_at: twoDaysAgo,
      })),
    ];
    const { error: seedIntentErr } = await adminDb.from("media_upload_intents").insert(allExpiredIntentRows);
    assert.ifError(seedIntentErr);

    // Parallel SKIP LOCKED claim by 2 concurrent workers claiming 30 rows each -> zero intersection
    const [worker1, worker2] = await Promise.all([
      adminDb.rpc("claim_stale_media_upload_intents", { p_older_than: oneDayAgo, p_limit: 30 }),
      adminDb.rpc("claim_stale_media_upload_intents", { p_older_than: oneDayAgo, p_limit: 30 }),
    ]);
    assert.ifError(worker1.error);
    assert.ifError(worker2.error);
    const ids1 = new Set((worker1.data || []).map((r) => r.id));
    const ids2 = new Set((worker2.data || []).map((r) => r.id));
    assert.equal(ids1.size, 30);
    assert.equal(ids2.size, 30);
    for (const id of ids1) {
      assert.equal(ids2.has(id), false, `Concurrent SKIP LOCKED workers both claimed ${id}`);
    }

    // Release claims so live HTTP /api/jobs/purge tests >50 bounded batch processing
    const { error: relErr } = await adminDb.rpc("release_failed_media_upload_intents", {
      p_ids: [...ids1, ...ids2],
    });
    assert.ifError(relErr);

    // Concurrent race between finalize_media_upload and claim on an abandoned expired intent
    const racedIntentId = abandonedIds[0];
    const [raceClaim, raceFin] = await Promise.all([
      adminDb.rpc("claim_stale_media_upload_intents", { p_older_than: oneDayAgo, p_limit: 5 }),
      adminDb.rpc("finalize_media_upload", {
        p_id: racedIntentId,
        p_workspace_id: workspaceId,
        p_actor_id: userId,
        p_purpose: "gallery",
        p_alt_text: "raced",
        p_cloudinary_asset_id: `cld_race_${runId}`,
        p_cloudinary_public_id: `${testFolderPrefix}/${workspaceId}/gallery/asset_${racedIntentId.replaceAll("-", "")}`,
        p_format: "png",
        p_bytes: 100,
        p_width: 1,
        p_height: 1,
      }),
    ]);
    assert.ifError(raceClaim.error);
    assert.ifError(raceFin.error);
    assert.equal(raceFin.data?.ok, false, "Expired intent must never finalize while stale cleanup runs");
    assert.equal(raceFin.data?.code, "ASSET_RETIRED");

    await adminDb.rpc("release_failed_media_upload_intents", {
      p_ids: (raceClaim.data || []).map((r) => r.id),
    });

    // Deterministic SQL batch-50 cap check before bounded live HTTP purge loop
    const { data: cap50Claim, error: cap50Err } = await adminDb.rpc("claim_stale_media_upload_intents", {
      p_older_than: oneDayAgo,
      p_limit: 50,
    });
    assert.ifError(cap50Err);
    assert.equal(cap50Claim?.length, 50, "claim_stale_media_upload_intents must cap at 50 when 65 expired intents exist");
    const claimedFinalizedEntry = cap50Claim.find((r) => r.id === finalizedExpiredId);
    if (claimedFinalizedEntry) {
      assert.equal(claimedFinalizedEntry.has_media_asset, true, "Finalized expired intent must flag has_media_asset=true");
    }
    const { error: rel50Err } = await adminDb.rpc("release_failed_media_upload_intents", {
      p_ids: cap50Claim.map((r) => r.id),
    });
    assert.ifError(rel50Err);

    console.log("4. Bounded HTTP GET /api/jobs/purge over 65 expired intents protects finalized assets & drains within budget...");
    let remaining = 65;
    let cumulativeDeleted = 0;
    let pass = 0;
    let lastJson = null;
    const maxPurgePasses = 6;

    while (remaining > 0 && pass < maxPurgePasses) {
      pass += 1;
      const purgeRes = await fetch(`${appUrl}/api/jobs/purge`, {
        headers: { "x-cron-secret": process.env.CRON_SECRET },
      });
      const purgeJson = await purgeRes.json();
      assert.equal(purgeRes.status, 200, `Purge pass ${pass} must succeed: ${JSON.stringify(purgeJson)}`);
      assert.equal(purgeJson.ok, true);

      const deletedThisPass = purgeJson.purged?.purged_media_upload_intents ?? 0;
      assert.ok(
        deletedThisPass >= 1 && deletedThisPass <= 50,
        `Purge pass ${pass} must process between 1 and 50 intents cleanly (got ${deletedThisPass}, budgetExceeded=${Boolean(purgeJson.budgetExceeded)})`,
      );
      cumulativeDeleted += deletedThisPass;

      const { count: remainingNow, error: remErr } = await adminDb
        .from("media_upload_intents")
        .select("id", { count: "exact", head: true })
        .eq("workspace_id", workspaceId);
      assert.ifError(remErr);
      remaining = remainingNow ?? 0;

      assert.equal(
        cumulativeDeleted + remaining,
        65,
        `Conservation check failed on pass ${pass}: cumulativeDeleted=${cumulativeDeleted}, remaining=${remaining}`,
      );

      if (pass === 1) {
        assert.ok(
          remaining >= 15,
          `Pass 1 over 65 expired intents must leave >= 15 unprocessed/budget-preserved rows (got ${remaining})`,
        );
        assert.equal(purgeJson.moreWorkLikely, true, "First pass over 65 expired intents must signal remaining work");
      }

      const { data: protectedAssetCheck } = await adminDb
        .from("media_assets")
        .select("lifecycle_state")
        .eq("id", finalizedExpiredId)
        .single();
      assert.equal(
        protectedAssetCheck?.lifecycle_state,
        "finalized",
        `Finalized asset with >1d intent must stay finalized after purge pass ${pass}`,
      );
      lastJson = purgeJson;
    }

    assert.equal(remaining, 0, `All 65 expired intents must drain within ${maxPurgePasses} bounded purge runs (remaining=${remaining}, last=${JSON.stringify(lastJson)})`);
    assert.equal(cumulativeDeleted, 65, "Total purged intents across bounded passes must equal all 65 seeded intents");

    const { count: remainingPendingCount } = await adminDb
      .from("media_assets")
      .select("id", { count: "exact", head: true })
      .eq("workspace_id", workspaceId)
      .eq("lifecycle_state", "pending_delete");
    assert.equal(remainingPendingCount, 0, "Cron purge must complete any pending_delete retries");

    console.log("ALL_MEDIA_CONCURRENCY_CHECKS_PASSED");
  } finally {
    if (workspaceId) {
      await adminDb.from("media_upload_intents").delete().eq("workspace_id", workspaceId);
      await adminDb.from("bio_gallery_items").delete().eq("workspace_id", workspaceId);
      await adminDb.from("media_assets").delete().eq("workspace_id", workspaceId);
      await adminDb.from("workspaces").delete().eq("id", workspaceId);
    }
    if (userId) {
      await adminDb.auth.admin.deleteUser(userId).catch(() => undefined);
    }
  }
}

run().catch((err) => {
  console.error("MEDIA_CONCURRENCY_VERIFICATION_FAILED:", err);
  process.exitCode = 1;
});
