import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import {
  assertAppTargetsSameLocalSupabase,
  assertIsolatedCloudinaryTestNamespace,
  assertLocalSupabaseEnv,
  destroyIsolatedCloudinaryTestAsset,
} from "./lib/local-env-guard.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE_PATH,
    path.join(process.cwd(), "node_modules", "playwright"),
    path.join(process.env.TEMP || "/tmp", "biolio-pw", "node_modules", "playwright"),
  ].filter(Boolean);

  for (const modPath of candidates) {
    if (fs.existsSync(modPath)) {
      return require(modPath);
    }
  }
  throw new Error(
    "Playwright package not found. Install playwright in node_modules or TEMP/biolio-pw.",
  );
}

function findCachedChromiumExecutable() {
  if (
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE &&
    fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE)
  ) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  }
  const cacheRoot = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (!fs.existsSync(cacheRoot)) return undefined;
  const dirs = fs
    .readdirSync(cacheRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^chromium-\d+$/.test(d.name))
    .sort((a, b) => Number(b.name.split("-")[1]) - Number(a.name.split("-")[1]));
  for (const dir of dirs) {
    const exe = path.join(cacheRoot, dir.name, "chrome-win64", "chrome.exe");
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

function attachDiagnostics(page, runtimeErrors) {
  page.on("pageerror", (err) => runtimeErrors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const txt = msg.text();
    const locUrl = msg.location()?.url || "";
    if (
      !txt.includes("status of 400") &&
      !txt.includes("status of 401") &&
      !txt.includes("status of 403") &&
      !txt.includes("status of 404") &&
      !txt.includes("status of 409") &&
      !txt.includes("status of 422")
    ) {
      runtimeErrors.push(`console.error: ${txt} (${locUrl || "no-url"})`);
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      runtimeErrors.push(`HTTP ${res.status()} from ${res.url()}`);
    }
  });
}

async function createConfirmedCreator(adminClient, email, password, fullName) {
  const { data, error } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  assert.ifError(error);
  assert.ok(data?.user?.id, "Created user must have an ID");
  return data.user.id;
}

async function run() {
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    checkAppUrl: appUrl,
  });
  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  const testFolderPrefix = assertIsolatedCloudinaryTestNamespace();

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const emailA = `e2e-bio-a-${runId}@biolio.invalid`;
  const emailB = `e2e-bio-b-${runId}@biolio.invalid`;
  const handleA = `b01a_${runId.slice(0, 11)}`;
  const handleB = `b01b_${runId.slice(0, 11)}`;
  const password = "BiolioStudioBatch01!2026";

  const createdUserIds = [];
  const trackedCloudinaryPublicIds = new Set();
  const uploadedAssetIds = [];
  let tmpPng = "";
  let browser = null;
  let contextA = null;
  let contextB = null;
  let anonContext = null;
  const runtimeErrors = [];

  try {
    createdUserIds.push(await createConfirmedCreator(adminDb, emailA, password, "Studio E2E Creator A"));
    createdUserIds.push(await createConfirmedCreator(adminDb, emailB, password, "Studio E2E Creator B"));

    tmpPng = path.join(os.tmpdir(), `biolio-e2e-${runId}.png`);
    // 1x1 transparent PNG bytes
    fs.writeFileSync(
      tmpPng,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );

    const { chromium } = loadPlaywright();
    const executablePath = findCachedChromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    contextA = await browser.newContext();
    const page = await contextA.newPage();
    page.setDefaultTimeout(45000);
    page.setDefaultNavigationTimeout(60000);
    attachDiagnostics(page, runtimeErrors);
    page.on("response", async (res) => {
      if (res.url().includes("/api/media/cloudinary/sign") && res.request().method() === "POST" && res.status() === 200) {
        const body = await res.json().catch(() => null);
        if (body?.folder && body?.publicId) {
          assert.ok(
            String(body.folder).startsWith(`${testFolderPrefix}/`),
            `Signed upload folder "${body.folder}" must reside in isolated test prefix "${testFolderPrefix}/"`,
          );
          trackedCloudinaryPublicIds.add(`${body.folder}/${body.publicId}`);
        }
      }
    });

    console.log("1. Creator sign-in & onboarding...");
    await page.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
    await page.fill("#signin-email", emailA);
    await page.fill("#signin-password", password);
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/onboarding", { timeout: 90000 }),
      page.click('button[type="submit"]'),
    ]);

    await page.fill("#onboarding-handle", handleA);
    await page.waitForSelector(`text=@${handleA} is available`, { timeout: 25000 });
    await page.fill("#onboarding-display-name", "Aria Studio E2E");
    await page.click('button:has-text("Choose a template")');
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/dashboard/bio", { timeout: 90000 }),
      page.click('button:has-text("Create private portfolio")'),
    ]);
    await page.waitForSelector('h1:has-text("Website studio")', { timeout: 25000 });

    console.log("2. Verify simplified creator navigation & paused API gates...");
    const navHrefs = await page.locator('nav[aria-label="Creator navigation"] a').evaluateAll((els) =>
      els.map((el) => el.getAttribute("href")),
    );
    assert.deepEqual(navHrefs, [
      "/dashboard",
      "/dashboard/bio",
      "/dashboard/content",
      "/dashboard/media",
      "/dashboard/inquiries",
      "/dashboard/analytics",
      "/dashboard/settings",
    ]);

    const gateResults = await page.evaluate(async () => {
      const checkout = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planId: "bio_pro", billingInterval: "monthly" }),
      });
      const workflows = await fetch("/api/automation/workflows", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const badInquiry = await fetch("/api/bio/inquiries", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "not-a-uuid", status: "read" }),
      });
      return {
        checkoutStatus: checkout.status,
        checkoutCode: (await checkout.json().catch(() => ({})))?.error?.code,
        workflowsStatus: workflows.status,
        workflowsCode: (await workflows.json().catch(() => ({})))?.error?.code,
        badInquiryStatus: badInquiry.status,
        badInquiryCode: (await badInquiry.json().catch(() => ({})))?.error?.code,
      };
    });
    assert.equal(gateResults.checkoutStatus, 409);
    assert.equal(gateResults.checkoutCode, "FEATURE_PAUSED");
    assert.equal(gateResults.workflowsStatus, 409);
    assert.equal(gateResults.workflowsCode, "FEATURE_PAUSED");
    assert.equal(gateResults.badInquiryStatus, 422);
    assert.equal(gateResults.badInquiryCode, "VALIDATION_ERROR");

    console.log("3. Studio draft edits, template switch, reload persistence & conflict detection...");
    await page.fill('label:has-text("Display name") input', "Aria Revised Studio");
    await page.click('nav[aria-label="Website editor sections"] button:has-text("Appearance")');
    await page.click('label:has-text("Night Signal")');
    await page.click('nav[aria-label="Website editor sections"] button:has-text("Links")');
    await page.click('button:has-text("Add link")');
    await page.fill('label:has-text("Link title") input', "Portfolio Reel");
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
        { timeout: 25000 },
      ),
      page.fill('label:has-text("Destination") input', "https://example.org/reel"),
    ]);
    await page.waitForSelector('text=Draft saved', { timeout: 25000 });

    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector('text=@' + handleA + ' · Night Signal', { timeout: 20000 });
    const persistedTitle = await page.inputValue('label:has-text("Display name") input');
    assert.equal(persistedTitle, "Aria Revised Studio");

    const conflictStatus = await page.evaluate(async () => {
      const res = await fetch("/api/bio/studio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedDraftVersion: 1,
          displayName: "Stale Client Edit",
        }),
      });
      return res.status;
    });
    assert.equal(conflictStatus, 409, "Stale expectedDraftVersion must return 409 conflict");

    console.log("4. Journal article creation in /dashboard/content...");
    await page.goto(`${appUrl}/dashboard/content`, { waitUntil: "networkidle" });
    await page.click('button:has-text("Write article")');
    await page.fill('label:has-text("Title") input', "Batch01 Field Notes");
    await page.fill('label:has-text("Article slug") input', "batch01-field-notes");
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
        { timeout: 25000 },
      ),
      page.check('label:has-text("Include in next website publication") input[type="checkbox"]'),
    ]);
    await page.waitForSelector('text=Draft saved', { timeout: 25000 });

    console.log("5. Cloudinary media upload, finalize, attachment & publication...");
    await page.goto(`${appUrl}/dashboard/media`, { waitUntil: "networkidle" });
    await page.fill('label:has-text("Image description") input', "E2E isolated gallery frame");
    const [finalizeRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/media/cloudinary/finalize") && res.request().method() === "POST",
        { timeout: 30000 },
      ),
      page.setInputFiles('input[type="file"]', tmpPng),
    ]);
    assert.equal(finalizeRes.status(), 200, "Media finalization must succeed");
    const finalizeJson = await finalizeRes.json();
    const assetId = finalizeJson?.mediaAsset?.id;
    assert.ok(assetId, "Finalized response must include mediaAsset.id");
    uploadedAssetIds.push(assetId);

    await page.waitForSelector('text=Unused', { timeout: 15000 });
    await page.click(`a[href="/dashboard/bio?asset=${assetId}"]`);
    await page.waitForURL((url) => url.pathname === "/dashboard/bio", { timeout: 25000 });
    await page.waitForSelector('button:has-text("Create project with selected image")', { timeout: 20000 });
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
        { timeout: 25000 },
      ),
      page.click('button:has-text("Create project with selected image")'),
    ]);
    await page.waitForSelector('text=Draft saved', { timeout: 25000 });

    const [publishRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Publish website")'),
    ]);
    assert.equal(publishRes.status(), 200, "Publication must succeed");
    await page.waitForSelector('text=Published. Your link is ready to share.', { timeout: 15000 });

    console.log("6. Public site rendering, private/live image auth, and inquiry submission...");
    anonContext = await browser.newContext();
    const anonPage = await anonContext.newPage();
    attachDiagnostics(anonPage, runtimeErrors);
    await anonPage.goto(`${appUrl}/${handleA}`, { waitUntil: "networkidle" });
    await anonPage.waitForSelector('h1:has-text("Aria Revised Studio")', { timeout: 20000 });
    assert.ok((await anonPage.locator('text=Batch01 Field Notes').count()) >= 1);

    const anonAssetRes = await anonContext.request.get(`${appUrl}/api/media/assets/${assetId}`);
    assert.equal(anonAssetRes.status(), 200, "Published snapshot image must be accessible anonymously");
    assert.equal(anonAssetRes.headers()["content-type"], "image/png");
    assert.match(anonAssetRes.headers()["cache-control"] || "", /private,\s*no-store/);

    await anonPage.fill('#inquiry-name', "Jamie Client");
    await anonPage.fill('#inquiry-email', "jamie@client.invalid");
    await anonPage.fill(
      '#inquiry-message',
      "Hello Aria, looking to commission an editorial shoot next month.",
    );
    const [inquiryRes] = await Promise.all([
      anonPage.waitForResponse(
        (res) => res.url().includes("/api/bio/contact") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      anonPage.click('#contact button[type="submit"]'),
    ]);
    assert.equal(inquiryRes.status(), 200, "Public contact inquiry must succeed");
    await anonPage.waitForSelector('text=Message Delivered', { timeout: 15000 });

    console.log("7. Verify cross-workspace isolation & in-use deletion protection...");
    contextB = await browser.newContext();
    const pageB = await contextB.newPage();
    await pageB.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
    await pageB.fill("#signin-email", emailB);
    await pageB.fill("#signin-password", password);
    await Promise.all([
      pageB.waitForURL((url) => url.pathname === "/onboarding", { timeout: 30000 }),
      pageB.click('button[type="submit"]'),
    ]);
    await pageB.fill("#onboarding-handle", handleB);
    await pageB.waitForSelector(`text=@${handleB} is available`, { timeout: 20000 });
    await pageB.fill("#onboarding-display-name", "Creator B Isolation");
    await pageB.click('button:has-text("Choose a template")');
    await Promise.all([
      pageB.waitForURL((url) => url.pathname === "/dashboard/bio", { timeout: 30000 }),
      pageB.click('button:has-text("Create private portfolio")'),
    ]);
    const crossDeleteStatus = await pageB.evaluate(async (targetId) => {
      const res = await fetch(`/api/media/assets/${targetId}`, { method: "DELETE" });
      return res.status;
    }, assetId);
    assert.equal(crossDeleteStatus, 404, "Creator B must receive 404 deleting Creator A asset");

    const liveDeleteAttempt = await page.evaluate(async (targetId) => {
      const res = await fetch(`/api/media/assets/${targetId}`, { method: "DELETE" });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    }, assetId);
    assert.equal(liveDeleteAttempt.status, 409, "Deleting an asset on live site must be rejected");
    assert.equal(liveDeleteAttempt.body?.error?.code, "ASSET_IN_USE");

    console.log("8. Verify replacement -> republish revocation -> Media Library UI delete -> retired finalize...");
    await page.click('nav[aria-label="Website editor sections"] button:has-text("Projects")');
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
        { timeout: 25000 },
      ),
      page.click('button[aria-label^="Remove E2E isolated"]'),
    ]);
    await page.waitForSelector('text=Draft saved', { timeout: 25000 });

    // Still referenced in live published snapshot before republish
    const stillLiveAttempt = await page.evaluate(async (targetId) => {
      const res = await fetch(`/api/media/assets/${targetId}`, { method: "DELETE" });
      return { status: res.status, code: (await res.json().catch(() => ({})))?.error?.code };
    }, assetId);
    assert.equal(stillLiveAttempt.status, 409);
    assert.equal(stillLiveAttempt.code, "ASSET_IN_USE");

    const [republishRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Publish edits")'),
    ]);
    assert.equal(republishRes.status(), 200);

    const revokedAnonAsset = await anonContext.request.get(`${appUrl}/api/media/assets/${assetId}`);
    assert.equal(
      revokedAnonAsset.status(),
      404,
      "Unreferenced asset in updated published snapshot must return 404 anonymously",
    );

    const creatorStillReadsUnused = await contextA.request.get(`${appUrl}/api/media/assets/${assetId}`);
    assert.equal(
      creatorStillReadsUnused.status(),
      200,
      "Creator must still be able to view their unused library asset prior to deletion",
    );

    await page.goto(`${appUrl}/dashboard/media`, { waitUntil: "networkidle" });
    await page.waitForSelector('text=Unused', { timeout: 15000 });
    page.once("dialog", (dialog) => void dialog.accept());
    const [uiDeleteRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes(`/api/media/assets/${assetId}`) && res.request().method() === "DELETE",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Delete")'),
    ]);
    assert.equal(uiDeleteRes.status(), 200, "Deleting unused media via UI must return 200");
    const uiDeleteJson = await uiDeleteRes.json();
    assert.equal(uiDeleteJson.removedFromLibrary, true);
    assert.equal(uiDeleteJson.deleted, true);
    assert.equal(uiDeleteJson.status, "deleted");
    assert.equal(uiDeleteJson.providerDeleted, true);
    await page.waitForSelector('text=Deleted permanently:', { timeout: 15000 });
    uploadedAssetIds.length = 0;

    const afterDeleteCreator = await contextA.request.get(`${appUrl}/api/media/assets/${assetId}`);
    assert.equal(afterDeleteCreator.status(), 404, "Deleted media asset must return 404 for creator");

    const retiredFinalize = await page.evaluate(async ({ prefix, wsId, targetId }) => {
      const publicId = `${prefix}/${wsId}/gallery/asset_${targetId.replaceAll("-", "")}`;
      const res = await fetch("/api/media/cloudinary/finalize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purpose: "gallery",
          resourceType: "image",
          cloudinaryPublicId: publicId,
        }),
      });
      return { status: res.status, code: (await res.json().catch(() => ({})))?.error?.code };
    }, {
      prefix: testFolderPrefix,
      wsId: (await adminDb.from("media_assets").select("workspace_id").eq("id", assetId).single()).data.workspace_id,
      targetId: assetId,
    });
    assert.equal(retiredFinalize.status, 409, "Re-finalizing deleted asset must return 409");
    assert.equal(retiredFinalize.code, "ASSET_RETIRED");

    console.log("9. Verify unpublish revocation, inquiries UI, analytics UI, settings billing link & cron purge...");
    await page.goto(`${appUrl}/dashboard/bio`, { waitUntil: "networkidle" });
    page.once("dialog", (dialog) => void dialog.accept());
    const [unpublishRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Unpublish")'),
    ]);
    assert.equal(unpublishRes.status(), 200);
    await page.waitForSelector('text=Your website is now private.', { timeout: 15000 });
    const unpublishedPublic = await anonContext.request.get(`${appUrl}/${handleA}`);
    assert.equal(unpublishedPublic.status(), 404, "Unpublished handle must immediately return 404");

    await page.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    await page.waitForSelector('h1:has-text("Aria Revised Studio")', { timeout: 15000 });
    await page.goto(`${appUrl}/dashboard/inquiries`, { waitUntil: "networkidle" });
    await page.waitForSelector('text=Jamie Client', { timeout: 20000 });
    await page.goto(`${appUrl}/dashboard/analytics`, { waitUntil: "networkidle" });
    await page.waitForSelector('h1:has-text("Analytics")', { timeout: 20000 });
    await page.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await page.waitForSelector('a[href="/dashboard/billing"]', { timeout: 15000 });
    await page.click('a[href="/dashboard/billing"]');
    await page.waitForURL((url) => url.pathname === "/dashboard/billing", { timeout: 20000 });
    await page.waitForSelector('h1:has-text("Payment history")', { timeout: 15000 });

    assert.ok(
      process.env.CRON_SECRET,
      "BLOCKED_MISSING_ENV: CRON_SECRET is required to verify /api/jobs/purge (no silent skip)."
    );
    const purgeRes = await fetch(`${appUrl}/api/jobs/purge`, {
      headers: { "x-cron-secret": process.env.CRON_SECRET },
    });
    assert.equal(purgeRes.status, 200, "Cron purge endpoint must execute cleanly");
    const purgeJson = await purgeRes.json();
    assert.equal(purgeJson.ok, true);

    assert.deepEqual(runtimeErrors, [], `Unexpected browser errors: ${runtimeErrors.join(" | ")}`);
    console.log("ALL_BIO_MEDIA_E2E_SCENARIOS_PASSED");
  } finally {
    if (uploadedAssetIds.length && contextA) {
      for (const orphanId of uploadedAssetIds) {
        try {
          await contextA.request.delete(`${appUrl}/api/media/assets/${orphanId}`, {
            headers: { origin: appUrl },
          });
        } catch {}
      }
    }
    for (const publicId of trackedCloudinaryPublicIds) {
      try {
        await destroyIsolatedCloudinaryTestAsset(publicId, testFolderPrefix);
      } catch {}
    }
    for (const userId of createdUserIds) {
      try {
        const { data: workspaces } = await adminDb.from("workspaces").select("id").eq("owner_id", userId);
        for (const ws of workspaces || []) {
          await adminDb.from("media_upload_intents").delete().eq("workspace_id", ws.id);
          await adminDb.from("media_assets").delete().eq("workspace_id", ws.id);
          await adminDb.from("bio_profiles").update({ is_published: false, current_published_version_id: null }).eq("workspace_id", ws.id);
          await adminDb.from("workspaces").delete().eq("id", ws.id);
        }
        await adminDb.auth.admin.deleteUser(userId).catch(() => undefined);
      } catch {}
    }
    if (tmpPng) {
      try { fs.unlinkSync(tmpPng); } catch {}
    }
    await anonContext?.close().catch(() => {});
    await contextB?.close().catch(() => {});
    await contextA?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

run().catch((err) => {
  console.error("BIO_MEDIA_E2E_FAILED:", err);
  process.exitCode = 1;
});
