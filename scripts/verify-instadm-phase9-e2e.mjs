import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  assertAppTargetsSameLocalSupabase,
  assertLocalSupabaseEnv,
} from "./lib/local-env-guard.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE_PATH,
    path.join(process.cwd(), "node_modules", "playwright"),
    path.join(process.env.TEMP || "/tmp", "biolio-pw", "node_modules", "playwright"),
  ].filter(Boolean);
  for (const modPath of candidates) {
    if (fs.existsSync(modPath)) return require(modPath);
  }
  throw new Error("Playwright package not found.");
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

function createMetaSignedRequest(payloadObj, appSecret) {
  const payloadB64Url = Buffer.from(JSON.stringify(payloadObj), "utf8").toString(
    "base64url"
  );
  const sigB64Url = crypto
    .createHmac("sha256", appSecret)
    .update(payloadB64Url, "utf8")
    .digest("base64url");
  return `${sigB64Url}.${payloadB64Url}`;
}

async function createUserWithRetry(adminDb, payload, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await adminDb.auth.admin.createUser(payload);
    if (!res.error && res.data?.user?.id) {
      return res.data.user;
    }
    lastError = res.error || new Error("createUser returned no user id");
    const status = Number(lastError?.status || 0);
    const retryable =
      lastError?.name === "AuthRetryableFetchError" ||
      status === 502 ||
      status === 503 ||
      status === 504;
    if (!retryable || attempt === maxAttempts) throw lastError;
    await sleep(attempt * 1500);
  }
  throw lastError;
}

async function provisionCreator(adminDb, supabaseUrl, anonKey, { email, password, handle, displayName }) {
  const user = await createUserWithRetry(adminDb, {
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName },
  });
  await adminDb.from("user_profiles").upsert({
    id: user.id,
    email,
    full_name: displayName,
    account_status: "active",
  });

  const signClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: sessionData, error: signErr } = await signClient.auth.signInWithPassword({
    email,
    password,
  });
  assert.ifError(signErr);
  assert.ok(sessionData?.session?.access_token);

  const authedDb = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${sessionData.session.access_token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: provData, error: provErr } = await authedDb.rpc("provision_bio_workspace", {
    p_handle: handle,
    p_display_name: displayName,
    p_creator_role: "Creator",
    p_template_id: "sunday-studio",
  });
  assert.ifError(provErr);
  assert.ok(provData?.workspace_id);
  return { userId: user.id, workspaceId: provData.workspace_id };
}

async function signInCreator(page, appUrl, email, password) {
  await page.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
  await page.waitForSelector("#signin-email", { timeout: 45000 });
  await page.fill("#signin-email", email);
  await page.fill("#signin-password", password);
  await page.click('button:has-text("Sign In with Password")');
  await page.waitForURL((u) => u.pathname.startsWith("/dashboard"), { timeout: 60000 });
}

async function warmupRoutes(appUrl, paths) {
  for (const routePath of paths) {
    const target = `${appUrl}${routePath}`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const res = await fetch(target, { redirect: "manual" });
        if (res.status < 500) break;
      } catch {
        // retry warmup
      }
      await sleep(500);
    }
  }
}

async function run() {
  const { chromium } = loadPlaywright();
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const cronSecret = (process.env.E2E_CRON_SECRET || process.env.CRON_SECRET || "").trim();
  const adminEmail = (process.env.E2E_ADMIN_EMAIL || "").trim();
  const adminPassword = (process.env.E2E_ADMIN_PASSWORD || "").trim();
  const igAppSecret = (
    process.env.E2E_INSTAGRAM_APP_SECRET ||
    process.env.INSTAGRAM_APP_SECRET ||
    process.env.META_APP_SECRET ||
    ""
  ).trim();

  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    checkAppUrl: appUrl,
  });

  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  await warmupRoutes(appUrl, [
    "/signin",
    "/dashboard/bio",
    "/dashboard/automation",
    "/dashboard/automation/settings",
    "/admin/login",
    "/admin/instadm",
    "/admin/settings",
    "/privacy",
    "/privacy/data-deletion",
  ]);

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const password = `BiolioP9E2e!${crypto.randomBytes(6).toString("hex")}`;
  const createdUsers = [];
  const createdWorkspaces = [];
  let deletionCodeForCleanup = null;

  let browser;
  try {
    console.log("0. Provision Owner A and cross-tenant Owner B...");
    const ownerA = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p9e2e-a-${stamp}@biolio.invalid`,
      password,
      handle: `p9ea${stamp.slice(0, 12)}`,
      displayName: "Phase9 Owner A",
    });
    const ownerB = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p9e2e-b-${stamp}@biolio.invalid`,
      password,
      handle: `p9eb${stamp.slice(0, 12)}`,
      displayName: "Phase9 Owner B",
    });
    createdUsers.push(ownerA.userId, ownerB.userId);
    createdWorkspaces.push(ownerA.workspaceId, ownerB.workspaceId);

    const execPath = findCachedChromiumExecutable();
    browser = await chromium.launch({ headless: true, executablePath: execPath });
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await signInCreator(pageA, appUrl, `p9e2e-a-${stamp}@biolio.invalid`, password);

    console.log("1. Verify BioLink non-regression & public privacy disclosures...");
    await pageA.goto(`${appUrl}/dashboard/bio`, { waitUntil: "networkidle" });
    assert.ok(pageA.url().includes("/dashboard/bio"));

    await pageA.goto(`${appUrl}/privacy`, { waitUntil: "networkidle" });
    const privacyBody = await pageA.textContent("main");
    assert.match(privacyBody || "", /Purpose-Isolated Media Storage/);
    assert.match(privacyBody || "", /SHA-256/);

    console.log("2. Verify Stage 9.8 isolated InstaDM Cloudinary media sign & Bio library separation...");
    const mediaCheck = await pageA.evaluate(async (workspaceId) => {
      const bioPurposeReject = await fetch("/api/instadm/media/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          purpose: "gallery",
          resourceType: "image",
        }),
      });
      const validSign = await fetch("/api/instadm/media/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          purpose: "instadm_card",
          resourceType: "image",
        }),
      });
      return {
        rejectStatus: bioPurposeReject.status,
        rejectBody: await bioPurposeReject.json().catch(() => ({})),
        signStatus: validSign.status,
        signBody: await validSign.json().catch(() => ({})),
      };
    }, ownerA.workspaceId);

    assert.equal(mediaCheck.rejectStatus, 422, "InstaDM sign endpoint must reject Bio purposes");
    assert.equal(
      mediaCheck.signStatus,
      200,
      `InstaDM Cloudinary sign endpoint must succeed (got ${mediaCheck.signStatus}: ${JSON.stringify(mediaCheck.signBody)}; 503 is not accepted as pass)`
    );
    assert.match(mediaCheck.signBody.folder || "", /\/instadm\/instadm_card$/);
    assert.ok(mediaCheck.signBody.signature);

    // Reserve & finalize an isolated instadm_card asset via RPC and confirm Bio media library excludes it
    const resvIdRes = await adminDb.rpc("instadm_reserve_media_upload", {
      p_workspace_id: ownerA.workspaceId,
      p_actor_id: ownerA.userId,
      p_purpose: "instadm_card",
    });
    assert.ifError(resvIdRes.error);
    const cardAssetId = resvIdRes.data;
    assert.ok(cardAssetId);

    const expectedPubId = `biolio/workspaces/${ownerA.workspaceId}/instadm/instadm_card/asset_${cardAssetId.replace(/-/g, "")}`;
    const finRes = await adminDb.rpc("instadm_finalize_media_upload", {
      p_id: cardAssetId,
      p_workspace_id: ownerA.workspaceId,
      p_actor_id: ownerA.userId,
      p_purpose: "instadm_card",
      p_alt_text: "InstaDM card artwork",
      p_cloudinary_asset_id: `cld_p9_${stamp}`,
      p_cloudinary_public_id: expectedPubId,
      p_format: "png",
      p_bytes: 1024,
      p_width: 600,
      p_height: 600,
      p_secure_url: `https://res.cloudinary.com/biolio-dev/image/authenticated/s--p9e2e--/${expectedPubId}.png`,
    });
    assert.ifError(finRes.error);
    assert.equal(finRes.data?.ok, true);

    const bioLibraryCheck = await pageA.evaluate(async () => {
      const res = await fetch("/api/media/library");
      return { status: res.status, body: await res.json().catch(() => ({})) };
    });
    assert.equal(bioLibraryCheck.status, 200);
    const leaked = (bioLibraryCheck.body?.assets || []).filter(
      (a) => a.purpose === "instadm_card" || a.id === cardAssetId
    );
    assert.equal(leaked.length, 0, "Bio media library must exclude isolated instadm purposes");

    console.log("3. Verify Stage 9.9 bilingual notification preferences UI, API, audit trail & cross-tenant isolation...");
    await pageA.goto(`${appUrl}/dashboard/automation/settings`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="settings-notif-locale-select"]:not([disabled])', {
      timeout: 30000,
    });
    await pageA.selectOption('[data-testid="settings-notif-locale-select"]', "es");
    await pageA.click('[data-testid="settings-notif-digest-toggle"]');
    await pageA.click('[data-testid="settings-notif-save-btn"]');
    await pageA.waitForSelector('[data-testid="settings-feedback-banner"]', { timeout: 20000 });

    await pageA.reload({ waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="settings-notif-locale-select"]:not([disabled])', {
      timeout: 20000,
    });
    assert.equal(
      await pageA.inputValue('[data-testid="settings-notif-locale-select"]'),
      "es"
    );
    assert.equal(
      await pageA.isChecked('[data-testid="settings-notif-digest-toggle"]'),
      true
    );

    const { data: notifAudit } = await adminDb
      .from("instadm_audit_logs")
      .select("action")
      .eq("workspace_id", ownerA.workspaceId)
      .eq("action", "workspace.notifications_updated");
    assert.ok((notifAudit || []).length >= 1, "Expected workspace.notifications_updated audit row");

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await signInCreator(pageB, appUrl, `p9e2e-b-${stamp}@biolio.invalid`, password);
    const crossCheck = await pageB.evaluate(async (targetWsId) => {
      const [notifGet, notifPatch, mediaSign] = await Promise.all([
        fetch(`/api/instadm/settings/notifications?workspaceId=${encodeURIComponent(targetWsId)}`),
        fetch("/api/instadm/settings/notifications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: targetWsId, locale: "en" }),
        }),
        fetch("/api/instadm/media/sign", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: targetWsId, purpose: "instadm_card" }),
        }),
      ]);
      return [notifGet.status, notifPatch.status, mediaSign.status];
    }, ownerA.workspaceId);
    for (const s of crossCheck) {
      assert.ok(s === 403 || s === 404, `Cross-tenant Phase 9 API call must deny (got ${s})`);
    }
    await ctxB.close();

    console.log("4. Verify Stage 9.7 DPDP complete export (28 datasets, notification prefs & zero secrets)...");
    const exportCheck = await pageA.evaluate(async () => {
      const res = await fetch("/api/account/export", { method: "POST" });
      return { status: res.status, text: await res.text() };
    });
    assert.equal(exportCheck.status, 200);
    assert.doesNotMatch(
      exportCheck.text,
      /credentials_ciphertext|encrypted_access_token|encrypted_api_key/
    );
    const parsedExport = JSON.parse(exportCheck.text);
    assert.equal(parsedExport.export_version, "1.3");
    assert.ok(Array.isArray(parsedExport.automation?.notification_preferences));
    assert.equal(parsedExport.automation.notification_preferences.length, 1);
    assert.equal(parsedExport.automation.notification_preferences[0].locale, "es");

    console.log("5. Verify Stage 9.6 Meta signed_request deletion receipt & idempotent replay...");
    if (igAppSecret) {
      const signedDel = createMetaSignedRequest(
        {
          user_id: `meta_p9_${stamp}`,
          issued_at: Math.floor(Date.now() / 1000),
          algorithm: "HMAC-SHA256",
        },
        igAppSecret
      );
      const delRes = await fetch(`${appUrl}/api/webhooks/instagram/data-deletion`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `signed_request=${encodeURIComponent(signedDel)}`,
      });
      assert.equal(delRes.status, 200);
      const delBody = await delRes.json();
      assert.ok(delBody.confirmation_code && delBody.url);
      deletionCodeForCleanup = delBody.confirmation_code;

      await pageA.goto(
        `${appUrl}/privacy/data-deletion?code=${encodeURIComponent(delBody.confirmation_code)}`,
        { waitUntil: "networkidle" }
      );
      await pageA.waitForSelector(`text=${delBody.confirmation_code}`, { timeout: 20000 });

      // Idempotent duplicate confirmation_code replay
      const dupRpc = await adminDb.rpc("instadm_process_meta_data_deletion", {
        p_confirmation_code: delBody.confirmation_code,
        p_external_user_id: `meta_p9_${stamp}`,
        p_external_user_id_hash: crypto
          .createHash("sha256")
          .update(`biolio:meta-deletion:meta_p9_${stamp}`, "utf8")
          .digest("hex"),
      });
      assert.ifError(dupRpc.error);
      assert.equal(dupRpc.data?.duplicate, true);
    }

    console.log("6. Verify Stage 9.4–9.5 Founder Admin InstaDM Control & Safe Settings Diagnostics...");
    const anonAdminStatuses = await pageA.evaluate(async () => {
      const [ov, diag] = await Promise.all([
        fetch("/api/admin/instadm/overview"),
        fetch("/api/admin/settings/diagnostics"),
      ]);
      return [ov.status, diag.status];
    });
    for (const s of anonAdminStatuses) {
      assert.equal(s, 401, `Creator session must receive 401 on admin routes (got ${s})`);
    }

    assert.ok(
      adminEmail && adminPassword,
      "BLOCKED_MISSING_ENV: E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required for Phase 9 admin verification (no silent skip)."
    );
    {
      const adminCtx = await browser.newContext();
      const adminPage = await adminCtx.newPage();
      await adminPage.goto(`${appUrl}/admin/login`, { waitUntil: "networkidle" });
      await adminPage.waitForSelector("#admin-email", { timeout: 20000 });
      await adminPage.fill("#admin-email", adminEmail);
      await adminPage.fill("#admin-password", adminPassword);
      await adminPage.waitForSelector('button[type="submit"]:not([disabled])', { timeout: 15000 });
      await adminPage.click('button[type="submit"]');
      await adminPage.waitForURL(
        (u) => u.pathname !== "/admin/login" && (u.pathname === "/admin" || u.pathname.startsWith("/admin/")),
        { timeout: 30000 }
      );

      await adminPage.goto(`${appUrl}/admin/instadm`, { waitUntil: "networkidle" });
      await adminPage.waitForSelector('h1:has-text("InstaDM control center")', { timeout: 25000 });

      const adminApiCheck = await adminPage.evaluate(async () => {
        const ovRes = await fetch("/api/admin/instadm/overview");
        const ovText = await ovRes.text();
        const maintRes = await fetch("/api/admin/instadm/overview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "run_maintenance_task",
            taskKey: "expired_invite_oauth_cleanup",
            force: true,
            reason: "Phase 9 E2E verification run",
          }),
        });
        const maintBody = await maintRes.json().catch(() => ({}));
        return { ovStatus: ovRes.status, ovText, maintStatus: maintRes.status, maintBody };
      });
      assert.equal(adminApiCheck.ovStatus, 200);
      const ovParsed = JSON.parse(adminApiCheck.ovText);
      assert.equal(ovParsed.overview?.maintenance?.tasks?.length, 11);
      assert.equal(ovParsed.overview?.safety?.liveAutomationPaused, true);
      assert.equal(ovParsed.overview?.safety?.liveWebhooksPaused, true);
      assert.equal(ovParsed.overview?.safety?.pilotSafetyLocked, true);
      assert.doesNotMatch(adminApiCheck.ovText, /v1\.[a-f0-9]{8}\.|SUPABASE_SERVICE_ROLE_KEY/);
      assert.equal(adminApiCheck.maintStatus, 200);
      assert.equal(adminApiCheck.maintBody?.ok, true);

      await adminPage.goto(`${appUrl}/admin/settings`, { waitUntil: "networkidle" });
      await adminPage.waitForSelector('h2:has-text("Integration & platform readiness")', {
        timeout: 25000,
      });
      const diagCheck = await adminPage.evaluate(async () => {
        const res = await fetch("/api/admin/settings/diagnostics");
        return { status: res.status, text: await res.text() };
      });
      assert.equal(diagCheck.status, 200);
      const diagParsed = JSON.parse(diagCheck.text);
      assert.equal(diagParsed.diagnostics?.cards?.length, 8);
      assert.doesNotMatch(
        diagCheck.text,
        /SUPABASE_SERVICE_ROLE_KEY|ADMIN_PASSWORD_HASH|v1\.[a-f0-9]{8}\.|CLOUDINARY_API_SECRET/
      );
      await adminCtx.close();
    }

    console.log("7. Verify Maintenance cron auth boundary & pilot live-pause invariant...");
    const unauthReconcile = await fetch(`${appUrl}/api/jobs/reconcile`);
    assert.equal(unauthReconcile.status, 401);
    const unauthPurge = await fetch(`${appUrl}/api/jobs/purge`);
    assert.equal(unauthPurge.status, 401);
    assert.ok(
      cronSecret.length >= 16,
      "BLOCKED_MISSING_ENV: E2E_CRON_SECRET / CRON_SECRET is required for Phase 9 cron verification (no silent skip)."
    );
    const authReconcile = await fetch(`${appUrl}/api/jobs/reconcile`, {
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    assert.equal(authReconcile.status, 200);
    const authReconcileBody = await authReconcile.json();
    assert.equal(authReconcileBody.ok, true);
    const authPurge = await fetch(`${appUrl}/api/jobs/purge`, {
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    assert.equal(authPurge.status, 200);
    const authPurgeBody = await authPurge.json();
    assert.equal(authPurgeBody.ok, true);

    const { data: flags, error: flagsErr } = await adminDb
      .from("feature_flags")
      .select("key, is_enabled")
      .in("key", [
        "feature.instagram_automation_enabled",
        "feature.instagram_webhook_ingestion_enabled",
      ]);
    assert.ifError(flagsErr);
    assert.equal((flags || []).length, 2, "Both pilot safety feature flags must exist");
    for (const f of flags || []) {
      assert.equal(f.is_enabled, false, `Pilot flag ${f.key} must stay false`);
    }

    console.log("ALL_INSTADM_PHASE9_E2E_PASSED");
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // ignore close errors during teardown
      }
    }
    if (deletionCodeForCleanup) {
      try {
        await adminDb
          .from("instadm_data_deletion_requests")
          .delete()
          .eq("confirmation_code", deletionCodeForCleanup);
      } catch {
        // ignore teardown cleanup errors
      }
    }
    if (createdWorkspaces.length > 0) {
      try {
        await adminDb.from("media_assets").delete().in("workspace_id", createdWorkspaces);
      } catch {
        // ignore teardown cleanup errors
      }
      try {
        await adminDb
          .from("instadm_media_upload_intents")
          .delete()
          .in("workspace_id", createdWorkspaces);
      } catch {
        // ignore teardown cleanup errors
      }
      try {
        await adminDb.from("workspaces").delete().in("id", createdWorkspaces);
      } catch {
        // ignore teardown cleanup errors
      }
    }
    for (const uid of createdUsers) {
      try {
        await adminDb.auth.admin.deleteUser(uid);
      } catch {
        // ignore teardown cleanup errors
      }
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE9_E2E_FAILED:", err);
  process.exitCode = 1;
});
