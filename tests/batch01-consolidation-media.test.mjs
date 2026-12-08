import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildCloudinaryAuthenticatedDeliveryUrl,
  cloudinaryAssetPublicId,
  destroyCloudinaryAuthenticatedAsset,
  getCloudinaryConfig,
  resolveCloudinaryFolderPrefix,
  signCloudinaryParams,
} from "../lib/server/media/cloudinary.ts";
import {
  MEDIA_PURGE_BATCH_LIMIT,
  purgeExpiredUploadIntentsBatch,
  retryPendingDeleteMediaAssetsBatch,
} from "../lib/server/media/purge.ts";
import { retireWorkspaceMediaAsset } from "../lib/server/media/retire.ts";

const root = process.cwd();
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("Cloudinary signing sorts parameters alphabetically and appends secret verbatim", () => {
  const secret = "test_secret_123";
  const sig = signCloudinaryParams(
    {
      type: "authenticated",
      public_id: "biolio/workspaces/ws1/gallery/asset_1",
      invalidate: "true",
      timestamp: 1700000000,
    },
    secret,
  );
  const expected = crypto
    .createHash("sha1")
    .update(`invalidate=true&public_id=biolio/workspaces/ws1/gallery/asset_1&timestamp=1700000000&type=authenticated${secret}`)
    .digest("hex");
  assert.equal(sig, expected);

  const deliveryUrl = buildCloudinaryAuthenticatedDeliveryUrl(
    "demo-cloud",
    secret,
    "biolio/workspaces/ws 1/gallery/asset_1",
    "webp",
  );
  assert.match(
    deliveryUrl,
    /^https:\/\/res\.cloudinary\.com\/demo-cloud\/image\/authenticated\/s--[A-Za-z0-9_-]{8}--\/biolio\/workspaces\/ws%201\/gallery\/asset_1\.webp$/,
  );

  assert.equal(resolveCloudinaryFolderPrefix({}), "biolio/workspaces");
  assert.equal(
    cloudinaryAssetPublicId("ws1", "gallery", "11111111-1111-4111-8111-111111111111", {
      CLOUDINARY_FOLDER_PREFIX: "biolio-e2e-test/workspaces/",
    }),
    "biolio-e2e-test/workspaces/ws1/gallery/asset_11111111111141118111111111111111",
  );
});

test("destroyCloudinaryAuthenticatedAsset enforces config, validates public_id, and handles ok/not-found/errors", async () => {
  assert.deepEqual(
    await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/a", { env: {} }),
    { ok: false, skipped: true, reason: "CLOUDINARY_NOT_CONFIGURED" },
  );

  const validEnv = {
    CLOUDINARY_CLOUD_NAME: "cloud-test",
    CLOUDINARY_API_KEY: "key-test",
    CLOUDINARY_API_SECRET: "secret-test",
  };
  assert.deepEqual(getCloudinaryConfig(validEnv), {
    cloudName: "cloud-test",
    apiKey: "key-test",
    apiSecret: "secret-test",
  });
  assert.deepEqual(
    await destroyCloudinaryAuthenticatedAsset("../escape", { env: validEnv }),
    { ok: false, reason: "INVALID_PUBLIC_ID" },
  );

  const calls = [];
  const okRes = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/asset_1", {
    env: validEnv,
    nowSeconds: 1700000001,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: String(init.body) });
      return new Response(JSON.stringify({ result: "ok" }), { status: 200 });
    },
  });
  assert.deepEqual(okRes, { ok: true, result: "ok" });
  assert.equal(calls[0].url, "https://api.cloudinary.com/v1_1/cloud-test/image/destroy");
  const params = new URLSearchParams(calls[0].body);
  assert.equal(params.get("public_id"), "biolio/workspaces/w/asset_1");
  assert.equal(params.get("type"), "authenticated");
  assert.equal(params.get("invalidate"), "true");
  assert.equal(params.get("api_key"), "key-test");

  const notFoundRes = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/asset_1", {
    env: validEnv,
    fetchImpl: async () => new Response(JSON.stringify({ result: "not found" }), { status: 200 }),
  });
  assert.deepEqual(notFoundRes, { ok: true, result: "not found" });

  const serverErr = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/asset_1", {
    env: validEnv,
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 }),
  });
  assert.equal(serverErr.ok, false);
  assert.equal(serverErr.reason, "CLOUDINARY_DESTROY_REJECTED");

  let flakyAttempts = 0;
  const recoveredRes = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/asset_retry", {
    env: validEnv,
    maxAttempts: 4,
    retryDelayMs: 0,
    fetchImpl: async () => {
      flakyAttempts += 1;
      if (flakyAttempts === 1) {
        throw new Error("socket reset");
      }
      if (flakyAttempts === 2) {
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 420 });
      }
      if (flakyAttempts === 3) {
        return new Response(JSON.stringify({ error: { message: "transient 503" } }), { status: 503 });
      }
      return new Response(JSON.stringify({ result: "ok" }), { status: 200 });
    },
  });
  assert.deepEqual(recoveredRes, { ok: true, result: "ok" });
  assert.equal(flakyAttempts, 4);

  let badClientCalls = 0;
  const nonRetryableErr = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/asset_400", {
    env: validEnv,
    maxAttempts: 3,
    retryDelayMs: 0,
    fetchImpl: async () => {
      badClientCalls += 1;
      return new Response(JSON.stringify({ error: { message: "bad request" } }), { status: 400 });
    },
  });
  assert.equal(nonRetryableErr.ok, false);
  assert.equal(nonRetryableErr.reason, "CLOUDINARY_DESTROY_REJECTED");
  assert.equal(badClientCalls, 1);
});

test("retireWorkspaceMediaAsset protects live/draft assets and distinguishes pending_delete vs confirmed deletion", async () => {
  const wsId = "ws-111";
  const assetId = "11111111-1111-4111-8111-111111111111";
  const publicId = `biolio-e2e-test/workspaces/${wsId}/gallery/asset_test`;

  let destroyCalls = 0;
  let state = "finalized";
  const makeDeps = (refScope = null, destroyOk = true) => ({
    async beginRetirement(_ws, id) {
      if (id !== assetId) return { outcome: "not_found" };
      if (state === "deleted") {
        return { outcome: "deleted", alreadyDeleted: true, providerDeleted: true };
      }
      if (refScope === "live") {
        return { outcome: "in_use", scope: "live", message: "In use on live site" };
      }
      if (refScope === "draft") {
        return { outcome: "in_use", scope: "draft", message: "In use in draft" };
      }
      if (state === "finalized" || state === "published") {
        state = "pending_delete";
      }
      return { outcome: "marked_pending_delete", id: assetId, cloudinary_public_id: publicId };
    },
    async completeRetirement() {
      state = "deleted";
    },
    async destroyProviderAsset() {
      destroyCalls++;
      return destroyOk ? { ok: true, result: "ok" } : { ok: false, reason: "CLOUDINARY_NETWORK_ERROR" };
    },
  });

  // Missing / cross-workspace asset
  assert.deepEqual(
    await retireWorkspaceMediaAsset(makeDeps(), wsId, "22222222-2222-4222-8222-222222222222"),
    { outcome: "not_found" },
  );

  // Protected live & draft assets must NOT mark pending_delete or hit provider
  const liveBlocked = await retireWorkspaceMediaAsset(makeDeps("live"), wsId, assetId);
  assert.equal(liveBlocked.outcome, "in_use");
  assert.equal(liveBlocked.scope, "live");
  assert.equal(destroyCalls, 0);
  assert.equal(state, "finalized");

  const draftBlocked = await retireWorkspaceMediaAsset(makeDeps("draft"), wsId, assetId);
  assert.equal(draftBlocked.outcome, "in_use");
  assert.equal(draftBlocked.scope, "draft");
  assert.equal(destroyCalls, 0);
  assert.equal(state, "finalized");

  // Transient provider failure keeps pending_delete with removedFromLibrary=true, providerDeleted=false
  const pendingResult = await retireWorkspaceMediaAsset(makeDeps(null, false), wsId, assetId);
  assert.deepEqual(pendingResult, {
    outcome: "pending_delete",
    removedFromLibrary: true,
    providerDeleted: false,
    reason: "CLOUDINARY_NETWORK_ERROR",
  });
  assert.equal(state, "pending_delete");
  assert.equal(destroyCalls, 1);

  // Retry succeeds -> transitions pending_delete -> deleted
  const retriedResult = await retireWorkspaceMediaAsset(makeDeps(null, true), wsId, assetId);
  assert.deepEqual(retriedResult, {
    outcome: "deleted",
    removedFromLibrary: true,
    alreadyDeleted: false,
    providerDeleted: true,
  });
  assert.equal(state, "deleted");
  assert.equal(destroyCalls, 2);

  // Idempotent repeat DELETE returns alreadyDeleted without hitting Cloudinary again
  const repeatResult = await retireWorkspaceMediaAsset(makeDeps(null, true), wsId, assetId);
  assert.deepEqual(repeatResult, {
    outcome: "deleted",
    removedFromLibrary: true,
    alreadyDeleted: true,
    providerDeleted: true,
  });
  assert.equal(destroyCalls, 2);
});

test("purgeExpiredUploadIntentsBatch bounds >50 expired intents, protects finalized assets, and preserves failed retries", async () => {
  // Seed 65 expired intents: first 10 already have finalized media_assets; remaining 55 are unfinalized abandoned.
  const store = Array.from({ length: 65 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    workspace_id: "ws-batch",
    purpose: "gallery",
    has_media_asset: index < 10,
    claimed: false,
  }));

  let providerFailsLeft = 2; // Simulate 2 transient Cloudinary errors in Run 1
  const destroyedIds = [];

  const deps = {
    async claimStaleIntents(_cutoff, limit) {
      const batch = store.filter((r) => !r.claimed).slice(0, limit);
      for (const item of batch) item.claimed = true;
      return batch.map(({ id, workspace_id, purpose, has_media_asset }) => ({
        id,
        workspace_id,
        purpose,
        has_media_asset,
      }));
    },
    buildPublicId(intent) {
      return `biolio-e2e-test/workspaces/${intent.workspace_id}/${intent.purpose}/asset_${intent.id.replaceAll("-", "")}`;
    },
    async destroyProviderAsset(publicId) {
      if (providerFailsLeft > 0) {
        providerFailsLeft--;
        return { ok: false, reason: "CLOUDINARY_NETWORK_ERROR" };
      }
      destroyedIds.push(publicId);
      return { ok: true, result: "ok" };
    },
    async deleteProcessedIntents(ids) {
      const idSet = new Set(ids);
      let removed = 0;
      for (let i = store.length - 1; i >= 0; i--) {
        if (idSet.has(store[i].id)) {
          store.splice(i, 1);
          removed++;
        }
      }
      return removed;
    },
    async releaseFailedIntents(ids) {
      const idSet = new Set(ids);
      for (const row of store) {
        if (idSet.has(row.id)) row.claimed = false;
      }
    },
  };

  // Run 1: Claims 50 (10 finalized protected + 40 abandoned: 38 succeed, 2 fail).
  // Must delete ONLY the 48 processed records and preserve BOTH the 2 failed records AND the 15 unprocessed records (>50).
  const run1 = await purgeExpiredUploadIntentsBatch(deps, "2026-12-05T00:00:00.000Z", MEDIA_PURGE_BATCH_LIMIT);
  assert.equal(run1.ok, false);
  assert.equal(run1.claimedCount, 50);
  assert.equal(run1.cleanedAbandonedUploadAssets, 38);
  assert.equal(run1.deletedIntentReservations, 48);
  assert.equal(run1.preservedFailedReservations, 2);
  assert.equal(run1.moreWorkLikely, true);
  assert.equal(store.length, 17, "Must keep 2 failed + 15 unprocessed reservations");
  assert.equal(destroyedIds.length, 38, "Must NEVER destroy the 10 finalized assets");

  // Run 2 (retry): Picks up all 17 remaining (the 2 released failures + 15 older unprocessed intents) and drains cleanly.
  const run2 = await purgeExpiredUploadIntentsBatch(deps, "2026-12-05T00:00:00.000Z", MEDIA_PURGE_BATCH_LIMIT);
  assert.equal(run2.ok, true);
  assert.equal(run2.claimedCount, 17);
  assert.equal(run2.cleanedAbandonedUploadAssets, 17);
  assert.equal(run2.deletedIntentReservations, 17);
  assert.equal(run2.preservedFailedReservations, 0);
  assert.equal(run2.moreWorkLikely, false);
  assert.equal(store.length, 0);

  // Partial DB failure when deleting processed intents must report intentDeleteError accurately
  store.push({
    id: "00000000-0000-4000-8000-000000000099",
    workspace_id: "ws-batch",
    purpose: "gallery",
    has_media_asset: false,
    claimed: false,
  });
  const dbFailRun = await purgeExpiredUploadIntentsBatch(
    {
      ...deps,
      async deleteProcessedIntents() {
        throw new Error("DB connection drop");
      },
    },
    "2026-12-05T00:00:00.000Z",
    MEDIA_PURGE_BATCH_LIMIT,
  );
  assert.equal(dbFailRun.ok, false);
  assert.equal(dbFailRun.intentDeleteError, true);
  assert.equal(dbFailRun.deletedIntentReservations, null);

  // Pending-delete retry helper preserves failures and transitions successes
  let pendingRow = { id: "a1", workspace_id: "ws1", cloudinary_public_id: "pid/a1", state: "pending_delete" };
  const retryFail = await retryPendingDeleteMediaAssetsBatch({
    async listPendingDeleteAssets() {
      return pendingRow.state === "pending_delete" ? [pendingRow] : [];
    },
    async destroyProviderAsset() {
      return { ok: false, reason: "CLOUDINARY_TIMEOUT" };
    },
    async markAssetDeleted() {
      pendingRow.state = "deleted";
      return true;
    },
  });
  assert.equal(retryFail.ok, false);
  assert.equal(retryFail.preservedPendingMediaAssets, 1);
  assert.equal(pendingRow.state, "pending_delete");

  const retryPass = await retryPendingDeleteMediaAssetsBatch({
    async listPendingDeleteAssets() {
      return pendingRow.state === "pending_delete" ? [pendingRow] : [];
    },
    async destroyProviderAsset() {
      return { ok: true, result: "ok" };
    },
    async markAssetDeleted() {
      pendingRow.state = "deleted";
      return true;
    },
  });
  assert.equal(retryPass.ok, true);
  assert.equal(retryPass.purgedPendingMediaAssets, 1);
  assert.equal(pendingRow.state, "deleted");

  // Overall deadline stops remaining items gracefully and releases skipped claims
  const deadlineStore = Array.from({ length: 6 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 201).padStart(12, "0")}`,
    workspace_id: "ws-deadline",
    purpose: "gallery",
    has_media_asset: false,
    claimed: false,
  }));
  let destroyedDuringDeadline = 0;
  const deadlineRun = await purgeExpiredUploadIntentsBatch(
    {
      async claimStaleIntents(_cutoff, limit) {
        const batch = deadlineStore.filter((r) => !r.claimed).slice(0, limit);
        for (const row of batch) row.claimed = true;
        return batch;
      },
      buildPublicId(intent) {
        return `biolio-e2e-test/workspaces/${intent.workspace_id}/${intent.purpose}/asset_${intent.id.replaceAll("-", "")}`;
      },
      async destroyProviderAsset() {
        destroyedDuringDeadline += 1;
        return { ok: true, result: "ok" };
      },
      async deleteProcessedIntents() {
        return 0;
      },
      async releaseFailedIntents(ids) {
        const idSet = new Set(ids);
        for (const row of deadlineStore) {
          if (idSet.has(row.id)) row.claimed = false;
        }
      },
    },
    "2026-12-05T00:00:00.000Z",
    MEDIA_PURGE_BATCH_LIMIT,
    2,
    Date.now() - 10,
  );
  assert.equal(deadlineRun.deadlineExceeded, true);
  assert.equal(deadlineRun.moreWorkLikely, true);
  assert.equal(deadlineRun.preservedFailedReservations, 6);
  assert.equal(destroyedDuringDeadline, 0);
  assert.equal(deadlineStore.every((row) => row.claimed === false), true);
});

test("destroyCloudinaryAuthenticatedAsset aborts retries cleanly on deadlineMs and purge treats DEADLINE_EXCEEDED as budgetExceeded", async () => {
  const validEnv = {
    CLOUDINARY_CLOUD_NAME: "cloud-test",
    CLOUDINARY_API_KEY: "key-test",
    CLOUDINARY_API_SECRET: "secret-test",
  };

  // Already-expired deadline exits immediately without invoking fetch
  let expiredCalls = 0;
  const alreadyExpired = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/expired", {
    env: validEnv,
    deadlineMs: Date.now() - 25,
    fetchImpl: async () => {
      expiredCalls += 1;
      return new Response(JSON.stringify({ result: "ok" }), { status: 200 });
    },
  });
  assert.deepEqual(alreadyExpired, { ok: false, reason: "DEADLINE_EXCEEDED" });
  assert.equal(expiredCalls, 0);

  // Transient 503 with insufficient budget for retry backoff stops immediately instead of sleeping
  const startMs = Date.now();
  let retryCalls = 0;
  const skippedSleep = await destroyCloudinaryAuthenticatedAsset("biolio/workspaces/w/no-sleep", {
    env: validEnv,
    maxAttempts: 4,
    retryDelayMs: 500,
    deadlineMs: startMs + 150,
    fetchImpl: async () => {
      retryCalls += 1;
      return new Response(JSON.stringify({ error: { message: "transient" } }), { status: 503 });
    },
  });
  assert.deepEqual(skippedSleep, { ok: false, reason: "DEADLINE_EXCEEDED" });
  assert.equal(retryCalls, 1);
  assert.ok(Date.now() - startMs < 400, "Must abort retry loop promptly before backoff sleep exceeds deadlineMs");

  // Clean 65-intent multi-pass bounded batch: pass 1 deletes 50, pass 2 deletes remaining 15
  const store65 = Array.from({ length: 65 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 501).padStart(12, "0")}`,
    workspace_id: "ws-65",
    purpose: "gallery",
    has_media_asset: false,
    claimed: false,
  }));
  const deps65 = {
    async claimStaleIntents(_cutoff, limit) {
      const batch = store65.filter((r) => !r.claimed).slice(0, limit);
      for (const item of batch) item.claimed = true;
      return batch;
    },
    buildPublicId(intent) {
      return `biolio-e2e-test/workspaces/${intent.workspace_id}/${intent.purpose}/asset_${intent.id.replaceAll("-", "")}`;
    },
    async destroyProviderAsset() {
      return { ok: true, result: "ok" };
    },
    async deleteProcessedIntents(ids) {
      const idSet = new Set(ids);
      let removed = 0;
      for (let i = store65.length - 1; i >= 0; i--) {
        if (idSet.has(store65[i].id)) {
          store65.splice(i, 1);
          removed++;
        }
      }
      return removed;
    },
    async releaseFailedIntents(ids) {
      const idSet = new Set(ids);
      for (const row of store65) {
        if (idSet.has(row.id)) row.claimed = false;
      }
    },
  };
  const cleanPass1 = await purgeExpiredUploadIntentsBatch(deps65, "2026-12-08T00:00:00.000Z", MEDIA_PURGE_BATCH_LIMIT);
  assert.equal(cleanPass1.ok, true);
  assert.equal(cleanPass1.deletedIntentReservations, 50);
  assert.equal(cleanPass1.moreWorkLikely, true);
  assert.equal(store65.length, 15);
  const cleanPass2 = await purgeExpiredUploadIntentsBatch(deps65, "2026-12-08T00:00:00.000Z", MEDIA_PURGE_BATCH_LIMIT);
  assert.equal(cleanPass2.ok, true);
  assert.equal(cleanPass2.deletedIntentReservations, 15);
  assert.equal(cleanPass2.moreWorkLikely, false);
  assert.equal(store65.length, 0);

  // In-flight DEADLINE_EXCEEDED from destroyProviderAsset releases claims cleanly without flagging provider error
  const inFlightStore = [
    { id: "00000000-0000-4000-8000-000000000901", workspace_id: "ws-inf", purpose: "gallery", has_media_asset: false, claimed: false },
  ];
  const inFlightRes = await purgeExpiredUploadIntentsBatch(
    {
      async claimStaleIntents() {
        inFlightStore[0].claimed = true;
        return [{ ...inFlightStore[0] }];
      },
      buildPublicId: () => "biolio-e2e-test/workspaces/ws-inf/gallery/asset_1",
      async destroyProviderAsset() {
        return { ok: false, reason: "DEADLINE_EXCEEDED" };
      },
      async deleteProcessedIntents() {
        return 0;
      },
      async releaseFailedIntents() {
        inFlightStore[0].claimed = false;
      },
    },
    "2026-12-08T00:00:00.000Z",
    MEDIA_PURGE_BATCH_LIMIT,
    1,
    Date.now() + 5_000,
  );
  assert.equal(inFlightRes.ok, true);
  assert.equal(inFlightRes.deadlineExceeded, true);
  assert.equal(inFlightRes.moreWorkLikely, true);
  assert.deepEqual(inFlightRes.providerFailureReasons, []);
  assert.equal(inFlightStore[0].claimed, false);
});

test("Phase 03 simplification: creator nav focuses on core Bio workflows and admin retains isolated single-admin mode", () => {
  const dashboardLayout = read("app/dashboard/layout.tsx");
  assert.doesNotMatch(dashboardLayout, /href:\s*"\/dashboard\/billing"/, "Primary creator sidebar must not promote deferred billing");
  for (const href of [
    "/dashboard",
    "/dashboard/bio",
    "/dashboard/content",
    "/dashboard/media",
    "/dashboard/inquiries",
    "/dashboard/analytics",
    "/dashboard/settings",
  ]) {
    assert.ok(dashboardLayout.includes(`"${href}"`), `Creator sidebar must retain ${href}`);
  }

  const settingsForm = read("app/dashboard/settings/settings-form.tsx");
  assert.match(settingsForm, /href="\/dashboard\/billing"/, "Settings must keep historical payment history accessible");

  const dashboardHome = read("app/dashboard/page.tsx");
  assert.match(dashboardHome, /\.in\("lifecycle_state",\s*\["finalized",\s*"published"\]\)/);

  const adminLayout = read("app/admin/layout.tsx");
  assert.match(adminLayout, /Single Admin/);
  assert.match(adminLayout, /Commercial records/);

  const adminHome = read("app/admin/page.tsx");
  assert.match(adminHome, /\/admin\/moderation/);
  assert.doesNotMatch(adminHome, /href="\/admin\/coupons"/);

  const privacy = read("app/privacy/page.tsx");
  const terms = read("app/terms/page.tsx");
  const contact = read("app/contact/page.tsx");
  assert.doesNotMatch(privacy, /\/api\/webhooks\/instagram\/deletion/, "Broken deletion webhook path must be removed from privacy copy");
  assert.doesNotMatch(privacy, /\/dashboard\/automation/, "Paused automation redirect path must not appear as active setting in privacy copy");
  assert.match(privacy, /\/api\/media\/assets\/\[id\]/);
  assert.match(terms, /Biolio Bio \(Active Creator Pilot\)/);
  assert.doesNotMatch(contact, /Meta review questions/);
});

test("Phase 04 & 05 hardening: transactional locking, deletion semantics, purge safety, and local test guards", () => {
  const inquiriesRoute = read("app/api/bio/inquiries/route.ts");
  assert.match(inquiriesRoute, /readBoundedJson/);
  assert.match(inquiriesRoute, /UUID_REGEX\.test\(inquiryId\)/);
  assert.match(inquiriesRoute, /Cache-Control": "no-store"/);

  const handleCheckRoute = read("app/api/bio/handle/check/route.ts");
  assert.match(handleCheckRoute, /readBoundedText\(request, 2_048\)/);
  assert.match(handleCheckRoute, /RouteAccessError/);
  assert.match(handleCheckRoute, /NO_STORE/);

  const studioLib = read("lib/server/bio/studio.ts");
  assert.match(studioLib, /allMediaIds/);
  assert.match(studioLib, /shouldFetchPublic \? getPublishedBio/);

  const assetRoute = read("app/api/media/assets/[id]/route.ts");
  assert.match(assetRoute, /export async function DELETE/);
  assert.match(assetRoute, /retireMediaAssetForWorkspace/);
  assert.match(assetRoute, /ASSET_IN_USE/);
  assert.match(assetRoute, /removedFromLibrary:\s*true/);
  assert.match(assetRoute, /status:\s*202/);
  assert.match(assetRoute, /deleted:\s*false/);
  assert.match(assetRoute, /providerDeleted:\s*false/);

  const deleteButton = read("components/media/media-asset-delete-button.tsx");
  assert.match(deleteButton, /pending_delete/);
  const mediaGrid = read("components/media/media-library-grid.tsx");
  assert.match(mediaGrid, /Storage cleanup pending/);

  const finalizeRoute = read("app/api/media/cloudinary/finalize/route.ts");
  assert.match(finalizeRoute, /ASSET_RETIRED/);
  assert.match(finalizeRoute, /RESERVATION_NOT_FOUND/);
  assert.match(finalizeRoute, /finalize_media_upload/);

  const signRoute = read("app/api/media/cloudinary/sign/route.ts");
  assert.match(signRoute, /UPLOAD_UNAVAILABLE/);
  assert.match(signRoute, /RATE_LIMITED/);

  const purgeRoute = read("app/api/jobs/purge/route.ts");
  assert.match(purgeRoute, /cleaned_abandoned_upload_assets/);
  assert.match(purgeRoute, /purged_pending_media_assets/);
  assert.match(purgeRoute, /claim_stale_media_upload_intents/);
  assert.match(purgeRoute, /\.in\("id",\s*intentIds\)/);
  assert.doesNotMatch(purgeRoute, /media_upload_intents[\s\S]*?\.lt\("created_at",\s*oneDayAgoIso\)/, "Purge must never delete unverified >1d intent rows blindly");

  const analyticsPage = read("app/dashboard/analytics/page.tsx");
  assert.match(analyticsPage, /export const instant = false/);
  assert.doesNotMatch(analyticsPage, /<title>\{point\.date\}: \{point\.page_views\}/);

  const mediaPage = read("app/dashboard/media/page.tsx");
  assert.match(mediaPage, /export const instant = false/);

  for (const scriptPath of [
    "scripts/verify-data-api.mjs",
    "scripts/verify-auth-e2e.mjs",
    "scripts/verify-bio-media-e2e.mjs",
    "scripts/verify-media-concurrency.mjs",
  ]) {
    const src = read(scriptPath);
    assert.match(src, /assertLocalSupabaseEnv/, `${scriptPath} must enforce isolated local Supabase guard`);
  }
  assert.match(read("scripts/verify-bio-media-e2e.mjs"), /assertIsolatedCloudinaryTestNamespace/);
});
