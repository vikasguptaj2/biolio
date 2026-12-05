import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildCloudinaryAuthenticatedDeliveryUrl,
  destroyCloudinaryAuthenticatedAsset,
  getCloudinaryConfig,
  signCloudinaryParams,
} from "../lib/server/media/cloudinary.ts";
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
});

test("retireWorkspaceMediaAsset protects live/draft assets and completes safe deletion lifecycle", async () => {
  const wsId = "ws-111";
  const assetId = "11111111-1111-4111-8111-111111111111";
  const baseAsset = {
    id: assetId,
    workspace_id: wsId,
    cloudinary_public_id: `biolio/workspaces/${wsId}/gallery/asset_test`,
    resource_type: "image",
    lifecycle_state: "finalized",
  };

  let destroyCalls = 0;
  let state = "finalized";
  const makeDeps = (liveIds = new Set(), draftIds = new Set(), destroyOk = true) => ({
    async findAsset(_ws, id) {
      return id === assetId ? { ...baseAsset, lifecycle_state: state } : null;
    },
    async findReferences() {
      return { liveIds, draftIds };
    },
    async markPendingDelete() {
      if (!["finalized", "published"].includes(state)) return false;
      state = "pending_delete";
      return true;
    },
    async markDeleted() {
      state = "deleted";
    },
    async destroyProviderAsset() {
      destroyCalls++;
      return destroyOk ? { ok: true, result: "ok" } : { ok: false, reason: "CLOUDINARY_NETWORK_ERROR" };
    },
  });

  // Missing / cross-workspace asset
  assert.deepEqual(await retireWorkspaceMediaAsset(makeDeps(), wsId, "22222222-2222-4222-8222-222222222222"), {
    outcome: "not_found",
  });

  // Protected live asset must NOT trigger provider deletion
  const liveBlocked = await retireWorkspaceMediaAsset(makeDeps(new Set([assetId]), new Set()), wsId, assetId);
  assert.equal(liveBlocked.outcome, "in_use");
  assert.equal(liveBlocked.scope, "live");
  assert.equal(destroyCalls, 0);

  // Protected draft asset must NOT trigger provider deletion
  const draftBlocked = await retireWorkspaceMediaAsset(makeDeps(new Set(), new Set([assetId])), wsId, assetId);
  assert.equal(draftBlocked.outcome, "in_use");
  assert.equal(draftBlocked.scope, "draft");
  assert.equal(destroyCalls, 0);

  // Transient provider failure keeps pending_delete so cron purge can retry safely
  const pendingResult = await retireWorkspaceMediaAsset(makeDeps(new Set(), new Set(), false), wsId, assetId);
  assert.equal(pendingResult.outcome, "pending_delete");
  assert.equal(state, "pending_delete");
  assert.equal(destroyCalls, 1);

  // Retry succeeds -> transitions pending_delete -> deleted
  const retriedResult = await retireWorkspaceMediaAsset(makeDeps(new Set(), new Set(), true), wsId, assetId);
  assert.deepEqual(retriedResult, { outcome: "deleted", alreadyDeleted: false, providerDeleted: true });
  assert.equal(state, "deleted");
  assert.equal(destroyCalls, 2);

  // Idempotent repeat DELETE returns alreadyDeleted without hitting Cloudinary again
  const repeatResult = await retireWorkspaceMediaAsset(makeDeps(new Set(), new Set(), true), wsId, assetId);
  assert.deepEqual(repeatResult, { outcome: "deleted", alreadyDeleted: true, providerDeleted: true });
  assert.equal(destroyCalls, 2);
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

test("Phase 04 & 05 hardening: active APIs, Studio query batching, and Cloudinary lifecycle routes", () => {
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

  const finalizeRoute = read("app/api/media/cloudinary/finalize/route.ts");
  assert.match(finalizeRoute, /ASSET_RETIRED/);
  assert.match(finalizeRoute, /RESERVATION_NOT_FOUND/);

  const signRoute = read("app/api/media/cloudinary/sign/route.ts");
  assert.match(signRoute, /UPLOAD_UNAVAILABLE/);
  assert.match(signRoute, /RATE_LIMITED/);

  const purgeRoute = read("app/api/jobs/purge/route.ts");
  assert.match(purgeRoute, /cleaned_abandoned_upload_assets/);
  assert.match(purgeRoute, /purged_pending_media_assets/);

  const analyticsPage = read("app/dashboard/analytics/page.tsx");
  assert.match(analyticsPage, /export const instant = false/);
  assert.doesNotMatch(analyticsPage, /<title>\{point\.date\}: \{point\.page_views\}/);

  const mediaPage = read("app/dashboard/media/page.tsx");
  assert.match(mediaPage, /export const instant = false/);
});
