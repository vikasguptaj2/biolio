import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { assertAppTargetsSameLocalSupabase, assertLocalSupabaseEnv } from "./lib/local-env-guard.mjs";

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
    "Playwright package not found. Install playwright in node_modules or TEMP/biolio-pw."
  );
}

function findCachedChromiumExecutable() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE && fs.existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE)) {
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

async function fetchMailpitLink(mailpitUrl, recipientEmail, otpType) {
  const normalizedTarget = recipientEmail.toLowerCase();
  const baseCandidates = Array.from(
    new Set([
      mailpitUrl,
      mailpitUrl.replace("127.0.0.1", "localhost"),
      "http://localhost:54324",
      "http://127.0.0.1:54324",
    ])
  );
  let lastError = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    for (const baseUrl of baseCandidates) {
      try {
        const res = await fetch(`${baseUrl}/api/v1/messages`);
        if (!res.ok) continue;
        const payload = await res.json();
        const messages = Array.isArray(payload?.messages) ? payload.messages : [];
        for (const msg of messages) {
          const toMatches = (msg.To || []).some(
            (t) => String(t.Address || "").toLowerCase() === normalizedTarget
          );
          if (!toMatches || !msg.ID) continue;
          const fullRes = await fetch(`${baseUrl}/api/v1/message/${msg.ID}`);
          if (!fullRes.ok) continue;
          const fullMsg = await fullRes.json();
          const body = `${fullMsg.HTML || ""}\n${fullMsg.Text || ""}`;
          const matches = body.match(/https?:\/\/[^\s"'<>]+\/auth\/v1\/verify[^\s"'<>]+/gi) || [];
          for (const rawHref of matches) {
            const decoded = rawHref.replace(/&amp;/g, "&");
            if (!otpType || decoded.includes(`type=${otpType}`)) {
              return decoded;
            }
          }
        }
        lastError = null;
        break;
      } catch (err) {
        lastError = err;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(
    `Timed out waiting in Mailpit for email to ${recipientEmail} (type=${otpType || "any"})${
      lastError ? `: ${lastError.message}` : ""
    }`
  );
}

function attachDiagnostics(page, runtimeErrors) {
  page.on("pageerror", (err) => runtimeErrors.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const txt = msg.text();
      const locUrl = msg.location()?.url || "";
      // Ignore expected GoTrue 400 token rejections and deliberate 401/403/422 negative auth responses.
      const isExpectedGoTrueLoginRejection =
        txt.includes("status of 400") && locUrl.includes("/auth/v1/token");
      if (
        !isExpectedGoTrueLoginRejection &&
        !txt.includes("status of 401") &&
        !txt.includes("status of 403") &&
        !txt.includes("status of 422")
      ) {
        runtimeErrors.push(`console.error: ${txt} (${locUrl || "no-url"})`);
      }
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 500) {
      runtimeErrors.push(`HTTP ${res.status()} from ${res.url()}`);
    }
  });
}

async function run() {
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const mailpitUrl = (process.env.E2E_MAILPIT_URL || "http://127.0.0.1:54324").replace(/\/+$/, "");
  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    requireMailpit: true,
    checkAppUrl: appUrl,
  });
  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  const cleanupDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { chromium } = loadPlaywright();
  const executablePath = findCachedChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const creatorEmail = `p2-e2e-${runId}@biolio.invalid`;
  const creatorHandle = `p2e2e_${runId.slice(0, 12)}`;
  const passwordInitial = "BiolioStudio!2026";
  const passwordChanged = "BiolioUpdated!2026";
  const passwordRecovered = "BiolioRecovered!2026";

  const runtimeErrors = [];
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.setDefaultNavigationTimeout(60000);
  attachDiagnostics(page, runtimeErrors);

  try {
    console.log("1. Anonymous & unauthenticated redirect gates...");
    await page.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    await page.waitForSelector("#signin-email");
    assert.ok(page.url().includes("/signin"), `Expected /signin redirect, got ${page.url()}`);
    assert.equal(await page.locator('a[href*="/admin/login"]').count(), 0, "/signin must not link to /admin/login");

    await page.goto(`${appUrl}/onboarding`, { waitUntil: "networkidle" });
    await page.waitForSelector("#signin-email");
    assert.ok(page.url().includes("/signin"), `Expected /signin redirect from /onboarding, got ${page.url()}`);

    await page.goto(`${appUrl}/admin`, { waitUntil: "networkidle" });
    await page.waitForSelector("#admin-email");
    assert.ok(page.url().includes("/admin/login"), `Expected /admin/login redirect, got ${page.url()}`);

    console.log("2. Signup form, password policy check, and Mailpit confirmation...");
    await page.goto(`${appUrl}/signup?template=sunday-studio`, { waitUntil: "networkidle" });
    await page.waitForSelector("#signup-handle");
    await page.fill("#signup-handle", "signin");
    await page.waitForSelector("text=reserved address", { timeout: 30000 });
    await page.fill("#signup-handle", creatorHandle);
    await page.waitForSelector("text=is available", { timeout: 30000 });

    await page.fill("#signup-full-name", "Playwright Creator");
    await page.fill("#signup-email", creatorEmail);
    await page.fill("#signup-password", passwordInitial);
    await page.click('button:has-text("Create Biolio Account")');
    await page.waitForSelector("text=Check your inbox", { timeout: 20000 });

    console.log("3. Unconfirmed account cannot enter workspace & can resend confirmation safely...");
    await page.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
    await page.waitForSelector("#signin-email");
    await page.fill("#signin-email", creatorEmail);
    await page.fill("#signin-password", passwordInitial);
    await page.click('button:has-text("Sign In with Password")');
    await page.waitForSelector("text=Confirm your email address", { timeout: 15000 });
    await page.fill("#signin-email", `resend-${creatorEmail}`);
    await page.click('button:has-text("Resend link")');
    await page.waitForSelector("text=If an unconfirmed Biolio account exists", { timeout: 15000 });

    console.log("4. Open Mailpit signup confirmation link -> onboarding -> provision workspace...");
    const confirmLink = await fetchMailpitLink(mailpitUrl, creatorEmail, "signup");
    await page.goto(confirmLink, { waitUntil: "networkidle" });
    await page.waitForURL((url) => url.pathname.startsWith("/onboarding"), { timeout: 60000 });
    await page.waitForLoadState("networkidle");
    await page.waitForSelector("#onboarding-display-name");

    await page.fill("#onboarding-display-name", "Playwright Studio");
    await page.click('button:has-text("Choose a template")');
    await page.click('button:has-text("Create private portfolio")');
    await page.waitForURL((url) => url.pathname.startsWith("/dashboard"), { timeout: 60000 });
    await page.waitForLoadState("networkidle");
    await page.waitForSelector('nav[aria-label="Creator navigation"]');
    assert.equal(await page.locator('a[href*="/admin"]').count(), 0, "Creator dashboard must not expose /admin links");

    // Creator session must be denied administrator pages and step-up APIs.
    await page.goto(`${appUrl}/admin`, { waitUntil: "networkidle" });
    await page.waitForURL((url) => url.pathname === "/admin/login", { timeout: 20000 });
    const creatorStepUpAttempt = await page.evaluate(async () => {
      const res = await fetch("/api/admin/step-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "NotAnAdminPassword!1" }),
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, code: json?.error?.code || "" };
    });
    assert.equal(creatorStepUpAttempt.status, 401);
    assert.equal(creatorStepUpAttempt.code, "ADMIN_UNAUTHENTICATED");
    await page.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });

    console.log("5. AUTH-02 separation & negative checks: direct /auth/reset-password, callback ?type=recovery spoofing, and API reset blocked while signed in...");
    await page.goto(`${appUrl}/auth/reset-password`, { waitUntil: "networkidle" });
    await page.waitForSelector("text=Use Account Settings while signed in", { timeout: 15000 });
    assert.equal(await page.locator("#reset-new-password").count(), 0, "Direct /auth/reset-password must not show reset form");

    await page.goto(`${appUrl}/auth/callback?type=recovery&next=%2Fauth%2Freset-password`, { waitUntil: "networkidle" });
    assert.equal(page.url().includes("/auth/reset-password"), false, "Query ?type=recovery without verified flow must not enter reset-password");

    const signedInResetStatus = await page.evaluate(async (targetPassword) => {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: targetPassword, confirmPassword: targetPassword }),
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, code: json?.error?.code || "" };
    }, passwordRecovered);
    assert.equal(signedInResetStatus.status, 403);
    assert.equal(signedInResetStatus.code, "RECOVERY_SESSION_REQUIRED");

    console.log("5b. Duplicate handle rejection on /signup & /api/bio/handle/check...");
    const checkTaken = await page.evaluate(async (takenHandle) => {
      const res = await fetch("/api/bio/handle/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ handle: takenHandle }),
      });
      return res.json();
    }, creatorHandle);
    assert.equal(checkTaken.status, "taken", `Expected claimed handle ${creatorHandle} to report taken`);

    await page.goto(`${appUrl}/signup`, { waitUntil: "networkidle" });
    await page.waitForSelector("#signup-handle");
    await page.fill("#signup-handle", creatorHandle);
    await page.waitForSelector("text=is already taken", { timeout: 20000 });

    console.log("6. Authenticated password change requires current password in /dashboard/settings...");
    await page.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await page.waitForSelector("#settings-current-password", { timeout: 20000 });
    await page.fill("#settings-current-password", "WrongCurrent123!");
    await page.fill("#settings-new-password", passwordChanged);
    await page.fill("#settings-confirm-password", passwordChanged);
    await page.click('button:has-text("Update password")');
    await page.waitForSelector("text=Current password is incorrect", { timeout: 15000 });

    await page.fill("#settings-current-password", passwordInitial);
    await page.click('button:has-text("Update password")');
    await page.waitForSelector("text=Password updated", { timeout: 15000 });

    console.log("7. Open second session context, trigger Forgot Password recovery, and assert other session revoked...");
    const context2 = await browser.newContext();
    const page2 = await context2.newPage();
    page2.setDefaultTimeout(45000);
    page2.setDefaultNavigationTimeout(60000);
    attachDiagnostics(page2, runtimeErrors);
    await page2.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
    await page2.waitForSelector("#signin-email");
    await page2.fill("#signin-email", creatorEmail);
    await page2.fill("#signin-password", passwordChanged);
    await page2.click('button:has-text("Sign In with Password")');
    await page2.waitForURL((url) => url.pathname.startsWith("/dashboard"), { timeout: 25000 });

    // Sign out primary context, execute forgot-password reset
    await page.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await page.waitForSelector('form[action="/auth/signout"] button');
    await page.click('form[action="/auth/signout"] button');
    await page.waitForURL((url) => url.pathname === "/signin", { timeout: 20000 });

    await page.goto(`${appUrl}/forgot-password`, { waitUntil: "networkidle" });
    await page.waitForSelector("#forgot-password-email");
    await page.waitForSelector('button:has-text("Send Password Reset Link"):not([disabled])', { timeout: 30000 });
    await page.fill("#forgot-password-email", creatorEmail);
    const [recoverRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/auth/v1/recover") && res.request().method() === "POST",
        { timeout: 35000 }
      ),
      page.click('button:has-text("Send Password Reset Link")'),
    ]);
    if (recoverRes.status() >= 400) {
      const recoverErrBody = await recoverRes.text().catch(() => "");
      throw new Error(`POST /auth/v1/recover returned HTTP ${recoverRes.status()}: ${recoverErrBody}`);
    }
    await page.waitForSelector("text=Check your inbox", { timeout: 30000 });

    const recoveryLink = await fetchMailpitLink(mailpitUrl, creatorEmail, "recovery");
    await page.goto(recoveryLink, { waitUntil: "networkidle" });
    await page.waitForURL((url) => url.pathname === "/auth/reset-password", { timeout: 25000 });
    await page.waitForLoadState("networkidle");
    await page.waitForSelector("#reset-new-password", { timeout: 20000 });

    // Cross-session recovery cookie injection into context2 (same user, different session) MUST fail closed!
    const recoveryCookies = await context.cookies();
    const validRecoveryCookie = recoveryCookies.find(
      (c) => c.name === "biolio_pw_recovery" || c.name === "__Host-biolio_pw_recovery"
    );
    assert.ok(validRecoveryCookie, "Verified recovery callback must issue recovery verification cookie");

    await context2.addCookies([
      {
        name: validRecoveryCookie.name,
        value: validRecoveryCookie.value,
        url: appUrl,
        httpOnly: true,
        sameSite: validRecoveryCookie.sameSite || "Strict",
      },
    ]);
    await page2.goto(`${appUrl}/auth/reset-password`, { waitUntil: "networkidle" });
    await page2.waitForSelector("text=Use Account Settings while signed in", { timeout: 15000 });
    assert.equal(await page2.locator("#reset-new-password").count(), 0, "Cross-session recovery cookie must be rejected on SSR");
    const crossSessionReset = await page2.evaluate(async (targetPassword) => {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: targetPassword, confirmPassword: targetPassword }),
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, code: json?.error?.code || "" };
    }, passwordRecovered);
    assert.equal(crossSessionReset.status, 403);
    assert.equal(crossSessionReset.code, "RECOVERY_SESSION_REQUIRED");

    // Invalid / tampered recovery marker cookie MUST also fail closed with 403.
    await context2.addCookies([
      {
        name: validRecoveryCookie.name,
        value: "dGFtcGVyZWQ.aW52YWxpZHNpZw",
        url: appUrl,
        httpOnly: true,
        sameSite: validRecoveryCookie.sameSite || "Lax",
      },
    ]);
    const tamperedCookieReset = await page2.evaluate(async (targetPassword) => {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: targetPassword, confirmPassword: targetPassword }),
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, code: json?.error?.code || "" };
    }, passwordRecovered);
    assert.equal(tamperedCookieReset.status, 403);
    assert.equal(tamperedCookieReset.code, "RECOVERY_SESSION_REQUIRED");

    await page.fill("#reset-new-password", passwordRecovered);
    await page.fill("#reset-confirm-password", passwordRecovered);
    await page.click('button:has-text("Save New Password")');
    await page.waitForSelector("text=Password updated successfully", { timeout: 20000 });
    await page.waitForURL((url) => url.pathname.startsWith("/dashboard"), { timeout: 25000 });

    // Replaying the consumed recovery cookie in the SAME session MUST fail with RECOVERY_ALREADY_USED.
    await context.addCookies([
      {
        name: validRecoveryCookie.name,
        value: validRecoveryCookie.value,
        url: appUrl,
        httpOnly: true,
        sameSite: validRecoveryCookie.sameSite || "Strict",
      },
    ]);
    const replayAttempt = await page.evaluate(async (targetPassword) => {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: targetPassword, confirmPassword: targetPassword }),
      });
      const json = await res.json().catch(() => ({}));
      return { status: res.status, code: json?.error?.code || "" };
    }, `${passwordRecovered}2`);
    assert.equal(replayAttempt.status, 403);
    assert.ok(
      ["RECOVERY_ALREADY_USED", "RECOVERY_SESSION_REQUIRED"].includes(replayAttempt.code),
      `Expected replay rejection code, got ${replayAttempt.code}`
    );

    // Reusing the already-consumed Mailpit recovery OTP URL in an anonymous context MUST NOT open reset-password.
    const expiredLinkContext = await browser.newContext();
    const expiredLinkPage = await expiredLinkContext.newPage();
    attachDiagnostics(expiredLinkPage, runtimeErrors);
    await expiredLinkPage.goto(recoveryLink, { waitUntil: "networkidle" });
    assert.equal(expiredLinkPage.url().includes("/auth/reset-password"), false, "Consumed recovery link must not re-grant reset access");
    await expiredLinkContext.close();

    // Second browser context must now be rejected cleanly on protected reload.
    await page2.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    await page2.waitForSelector("#signin-email", { timeout: 20000 });
    assert.ok(page2.url().includes("/signin"), `Expected revoked second session to redirect to /signin, got ${page2.url()}`);
    await context2.close();

    console.log("8. Publish public portfolio -> DPDP Data Export -> Account Closure & Unpublication...");
    await page.goto(`${appUrl}/dashboard/bio`, { waitUntil: "networkidle" });
    await page.waitForSelector('button:has-text("Publish website")', { timeout: 20000 });
    await page.getByLabel("Headline").fill("Playwright Portfolio Headline");
    await page.click('button:has-text("Projects")');
    await page.click('button:has-text("Link a video")');
    await page.getByLabel("Public video link").fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await page.getByLabel("Project title").fill("Playwright Showcase Project");

    const [pubResponse] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 }
      ),
      page.click('button:has-text("Publish website")'),
    ]);
    const pubJson = await pubResponse.json().catch(() => ({}));
    assert.equal(
      pubResponse.status(),
      200,
      `Expected POST /api/bio/studio/publication 200, got ${pubResponse.status()}: ${JSON.stringify(pubJson)}`
    );
    await page.waitForSelector('a:has-text("Open website")', { timeout: 20000 });

    const publishedSiteRes = await fetch(`${appUrl}/${creatorHandle}`);
    assert.equal(publishedSiteRes.status, 200, `Expected published portfolio /${creatorHandle} to return 200, got ${publishedSiteRes.status}`);

    await page.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await page.waitForSelector('button:has-text("Download JSON export")');
    const [exportResponse, download] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/account/export") && res.request().method() === "POST",
        { timeout: 25000 }
      ),
      page.waitForEvent("download", { timeout: 25000 }),
      page.click('button:has-text("Download JSON export")'),
    ]);
    assert.equal(exportResponse.status(), 200, `Expected POST /api/account/export 200, got ${exportResponse.status()}`);
    assert.match(exportResponse.headers()["content-type"] || "", /application\/json/i);
    assert.match(exportResponse.headers()["content-disposition"] || "", /^attachment; filename="biolio-data-export-/);

    const downloadPath = await download.path();
    const exportedRaw = fs.readFileSync(downloadPath, "utf8");
    const exportedJson = JSON.parse(exportedRaw);
    assert.ok(exportedJson.creator?.id, "Exported JSON must include creator.id");
    assert.equal(exportedJson.creator.email, creatorEmail);
    assert.ok(exportedJson.workspace?.id, "Exported JSON must include workspace.id");
    assert.equal(exportedJson.workspace.slug, creatorHandle);
    assert.ok(
      Array.isArray(exportedJson.bio_studio?.gallery) &&
        exportedJson.bio_studio.gallery.some((item) => item?.title === "Playwright Showcase Project"),
      "Exported JSON must include bio_studio.gallery portfolio projects"
    );
    assert.ok(
      Array.isArray(exportedJson.bio_studio?.published_versions) &&
        exportedJson.bio_studio.published_versions.length >= 1,
      "Exported JSON must include at least 1 bio_published_versions record"
    );
    for (const forbiddenSecret of [
      "rate_limit_key_hmac",
      "encrypted_access_token",
      "vault_secret_id",
      "token_hash",
      "cloudinary_public_id",
      "password_hash",
    ]) {
      assert.equal(
        exportedRaw.includes(forbiddenSecret),
        false,
        `Exported JSON must omit internal secret/field: ${forbiddenSecret}`
      );
    }

    await page.click('button:has-text("Request account closure")');
    await page.fill("#delete-confirm-handle", creatorHandle);
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/signin" && url.searchParams.get("account") === "closed", {
        timeout: 45000,
        waitUntil: "commit",
      }),
      page.click('button:has-text("Permanently close & anonymize")'),
    ]);
    await page.waitForSelector("text=permanently closed and anonymized", { timeout: 25000 });

    // Closed creator public site must immediately become unpublished (HTTP 404).
    const unpublishedSiteRes = await fetch(`${appUrl}/${creatorHandle}`);
    assert.equal(
      unpublishedSiteRes.status,
      404,
      `Expected closed creator website /${creatorHandle} to return 404, got ${unpublishedSiteRes.status}`
    );

    // Deleted creator can no longer authenticate.
    await page.waitForLoadState("networkidle");
    await page.waitForSelector("#signin-email");
    await page.fill("#signin-email", creatorEmail);
    await page.fill("#signin-password", passwordRecovered);
    await page.click('button:has-text("Sign In with Password")');
    await page.waitForSelector("text=Incorrect email or password", { timeout: 15000 });

    console.log("8b. Stalled account deletion recovery via /api/jobs/reconcile...");
    if (
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      process.env.CRON_SECRET
    ) {
      const adminDb = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } }
      );
      const stalledEmail = `p2-stalled-${runId}@biolio.invalid`;
      const stalledSlug = `p2stl_${runId.slice(0, 12)}`;
      let stalledUserId = null;
      let stalledWsId = null;
      try {
        const { data: createdStallUser, error: createStallErr } = await adminDb.auth.admin.createUser({
          email: stalledEmail,
          password: passwordInitial,
          email_confirm: true,
        });
        assert.ifError(createStallErr);
        stalledUserId = createdStallUser?.user?.id || null;
        assert.ok(stalledUserId);

        const { data: wsRow, error: wsErr } = await adminDb
          .from("workspaces")
          .insert({
            owner_id: stalledUserId,
            name: "[Deleted Workspace]",
            slug: stalledSlug,
            status: "closed_anonymized",
          })
          .select("id")
          .single();
        assert.ifError(wsErr);
        stalledWsId = wsRow?.id || null;
        assert.ok(stalledWsId);

        const stalledAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        const { data: drRow, error: drErr } = await adminDb
          .from("data_requests")
          .insert({
            user_id: stalledUserId,
            workspace_id: stalledWsId,
            requester_email: stalledEmail,
            request_type: "deletion",
            status: "processing",
            created_at: stalledAt,
            completion_summary:
              'biolio_erasure_state:{"version":1,"auditLogged":true,"igRevoked":true,"rulesDisabled":true,"bioUnpublished":true,"workspaceClosed":true,"profileAnonymized":true,"authDisabled":true,"lastFailedStep":"finalize_request"}',
          })
          .select("id")
          .single();
        assert.ifError(drErr);

        const reconcileRes = await fetch(`${appUrl}/api/jobs/reconcile`, {
          headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
        });
        assert.equal(reconcileRes.status, 200, `Expected /api/jobs/reconcile 200, got ${reconcileRes.status}`);
        const reconcileJson = await reconcileRes.json();
        assert.ok(
          (reconcileJson?.deletion_reconciliation?.completed || 0) >= 1,
          `Expected reconcile to complete stalled deletion, got ${JSON.stringify(reconcileJson?.deletion_reconciliation)}`
        );

        const { data: completedReq, error: readReqErr } = await adminDb
          .from("data_requests")
          .select("status")
          .eq("id", drRow.id)
          .single();
        assert.ifError(readReqErr);
        assert.equal(completedReq?.status, "completed");
      } finally {
        if (stalledUserId) {
          await adminDb.from("data_requests").delete().eq("user_id", stalledUserId);
        }
        if (stalledWsId) {
          await adminDb.from("workspaces").delete().eq("id", stalledWsId);
        }
        if (stalledUserId) {
          await adminDb.auth.admin.deleteUser(stalledUserId).catch(() => undefined);
        }
      }
    } else {
      throw new Error("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and CRON_SECRET are required for stalled deletion E2E verification.");
    }

    if (process.env.E2E_ADMIN_EMAIL && process.env.E2E_ADMIN_PASSWORD) {
      console.log("9. Single-admin /admin/login, step-up re-verification, and sign-out...");
      const adminContext = await browser.newContext();
      const adminPage = await adminContext.newPage();
      adminPage.setDefaultTimeout(45000);
      adminPage.setDefaultNavigationTimeout(60000);
      attachDiagnostics(adminPage, runtimeErrors);

      await adminPage.goto(`${appUrl}/admin/login`, { waitUntil: "networkidle" });
      await adminPage.waitForSelector("#admin-email");
      await adminPage.fill("#admin-email", process.env.E2E_ADMIN_EMAIL);
      await adminPage.fill("#admin-password", "WrongAdminPassword!123");
      const [invalidAuthRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) => res.url().includes("/api/admin/auth") && res.request().method() === "POST",
          { timeout: 25000 }
        ),
        adminPage.click('button:has-text("Authenticate Operator Session")'),
      ]);
      const invalidAuthJson = await invalidAuthRes.json().catch(() => ({}));
      console.log(`   admin invalid login attempt -> status=${invalidAuthRes.status()} code=${invalidAuthJson?.error?.code || "none"}`);
      assert.equal(invalidAuthRes.status(), 401, `Expected invalid admin login to return 401, got ${invalidAuthRes.status()}`);
      await adminPage.waitForSelector('div[role="alert"]', { timeout: 15000 });

      await adminPage.fill("#admin-password", process.env.E2E_ADMIN_PASSWORD);
      const [validAuthRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) => res.url().includes("/api/admin/auth") && res.request().method() === "POST",
          { timeout: 25000 }
        ),
        adminPage.click('button:has-text("Authenticate Operator Session")'),
      ]);
      const validAuthJson = await validAuthRes.json().catch(() => ({}));
      console.log(
        `   admin valid login attempt -> status=${validAuthRes.status()} code=${validAuthJson?.error?.code || "none"} authenticated=${Boolean(validAuthJson?.authenticated)}`
      );
      assert.equal(
        validAuthRes.status(),
        200,
        `Expected valid admin login POST /api/admin/auth 200, got ${validAuthRes.status()} (${validAuthJson?.error?.code || "none"}: ${validAuthJson?.error?.message || ""})`
      );
      await adminPage.waitForURL((url) => url.pathname === "/admin", { timeout: 25000 });
      await adminPage.waitForSelector('h1:has-text("Platform overview")', { timeout: 20000 });

      const adminDbCheck = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY,
        { auth: { persistSession: false, autoRefreshToken: false } }
      );
      const { data: activeAdmins, error: activeAdminsErr } = await adminDbCheck
        .from("admin_user_roles")
        .select("user_id, role_id, is_active, mfa_enforced, revoked_at")
        .eq("is_active", true)
        .is("revoked_at", null);
      assert.ifError(activeAdminsErr);
      assert.equal(activeAdmins?.length, 1, `Expected exactly 1 active admin assignment, got ${activeAdmins?.length}`);
      assert.equal(activeAdmins[0].role_id, "super_admin");
      assert.equal(activeAdmins[0].mfa_enforced, false);

      const { data: activeSessions, error: activeSessionsErr } = await adminDbCheck
        .from("admin_sessions")
        .select("id")
        .eq("admin_user_id", activeAdmins[0].user_id)
        .is("revoked_at", null);
      assert.ifError(activeSessionsErr);
      assert.ok((activeSessions?.length || 0) >= 1, "Expected at least 1 active admin_sessions row");

      const issuedAdminCookies = (await adminContext.cookies()).filter(
        (c) => c.name === "biolio_admin_session" || c.name === "__Host-biolio_admin"
      );
      assert.ok(issuedAdminCookies.length >= 1, "Admin auth cookie must be issued");

      await adminPage.click('button:has-text("Re-verify privileged access")');
      await adminPage.waitForSelector("#admin-step-up-title", { timeout: 15000 });
      await adminPage.fill('div[role="dialog"] input[type="password"]', "WrongStepUp!123");
      const [badStepUpRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) => res.url().includes("/api/admin/step-up") && res.request().method() === "POST",
          { timeout: 20000 }
        ),
        adminPage.click('div[role="dialog"] button:has-text("Verify")'),
      ]);
      assert.equal(badStepUpRes.status(), 401, `Expected invalid step-up 401, got ${badStepUpRes.status()}`);
      await adminPage.waitForSelector('div[role="dialog"] div[role="alert"]', { timeout: 15000 });

      await adminPage.fill('div[role="dialog"] input[type="password"]', process.env.E2E_ADMIN_PASSWORD);
      const [stepUpRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) => res.url().includes("/api/admin/step-up") && res.request().method() === "POST",
          { timeout: 20000 }
        ),
        adminPage.click('div[role="dialog"] button:has-text("Verify")'),
      ]);
      assert.equal(stepUpRes.status(), 200, `Expected POST /api/admin/step-up 200, got ${stepUpRes.status()}`);
      await adminPage.waitForSelector('h1:has-text("Platform overview")', { timeout: 20000 });

      console.log("9b. Single-admin operations: moderation, workspace & user suspend/restore, health, flags, settings, audit & commercial records...");
      let opsUserId = null;
      let opsWsId = null;
      const opsHandle = `ops_${runId.slice(0, 12)}`;
      const opsEmail = `e2e-ops-${runId}@biolio.invalid`;
      const opsPassword = "BiolioOpsTarget!2026";
      try {
        const { data: opsCreated, error: opsCreateErr } = await adminDbCheck.auth.admin.createUser({
          email: opsEmail,
          password: opsPassword,
          email_confirm: true,
          user_metadata: { full_name: "Ops Governance Fixture" },
        });
        assert.ifError(opsCreateErr);
        opsUserId = opsCreated?.user?.id || null;
        assert.ok(opsUserId);

        const opsAnon = createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          { auth: { persistSession: false, autoRefreshToken: false } },
        );
        const { data: opsSession, error: opsSignInErr } = await opsAnon.auth.signInWithPassword({
          email: opsEmail,
          password: opsPassword,
        });
        assert.ifError(opsSignInErr);
        const opsUserDb = createClient(
          process.env.NEXT_PUBLIC_SUPABASE_URL,
          process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
          {
            global: { headers: { Authorization: `Bearer ${opsSession.session.access_token}` } },
            auth: { persistSession: false, autoRefreshToken: false },
          },
        );
        const { data: opsProv, error: opsProvErr } = await opsUserDb.rpc("provision_bio_workspace", {
          p_handle: opsHandle,
          p_display_name: "Ops Governance Portfolio",
          p_creator_role: "Photographer",
          p_template_id: "sunday-studio",
        });
        assert.ifError(opsProvErr);
        opsWsId = opsProv?.workspace_id || null;
        assert.ok(opsWsId);
        const { data: opsBioRow, error: opsBioErr } = await adminDbCheck
          .from("bio_profiles")
          .select("id, draft_version")
          .eq("workspace_id", opsWsId)
          .single();
        assert.ifError(opsBioErr);
        const { error: opsLinkErr } = await adminDbCheck
          .from("bio_links")
          .insert({
            workspace_id: opsWsId,
            bio_profile_id: opsBioRow.id,
            title: "Governance Verification Link",
            url: "https://example.org/governance",
            is_visible: true,
            position: 0,
          });
        assert.ifError(opsLinkErr);
        const { data: opsPubData, error: opsPubErr } = await adminDbCheck.rpc("change_bio_publication", {
          p_workspace_id: opsWsId,
          p_actor_id: opsUserId,
          p_expected_version: opsBioRow.draft_version,
          p_action: "publish",
          p_request_id: crypto.randomUUID(),
        });
        assert.ifError(opsPubErr);
        assert.equal(opsPubData?.ok, true, `Expected ops fixture publish ok=true, got ${JSON.stringify(opsPubData)}`);

        const pubBeforeOps = await fetch(`${appUrl}/${opsHandle}`);
        assert.equal(pubBeforeOps.status, 200, "Target creator site must serve 200 before moderation");

        async function assertMutation200(waitPromise, actionLabel) {
          const response = await waitPromise;
          if (response.status() !== 200) {
            const payload = await response.json().catch(() => ({}));
            const errCode = payload?.error?.code || "NONE";
            const errMsg = payload?.error?.message || "(no error body)";
            throw new Error(`${actionLabel} failed with HTTP ${response.status()} (${errCode}): ${errMsg}`);
          }
          return response;
        }

        // Sign in isolated creator browser context BEFORE suspension to test real auth denial later
        const opsCreatorContext = await browser.newContext();
        const opsCreatorPage = await opsCreatorContext.newPage();
        opsCreatorPage.setDefaultTimeout(30000);
        attachDiagnostics(opsCreatorPage, runtimeErrors);
        try {
          await opsCreatorPage.goto(`${appUrl}/signin`, { waitUntil: "load" });
          await opsCreatorPage.waitForLoadState("networkidle");
          await opsCreatorPage.fill("#signin-email", opsEmail);
          await opsCreatorPage.fill("#signin-password", opsPassword);
          await Promise.all([
            opsCreatorPage.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30000 }),
            opsCreatorPage.click('button[type="submit"]'),
          ]);
          const studioActiveRes = await opsCreatorContext.request.get(`${appUrl}/api/bio/studio`);
          assert.equal(studioActiveRes.status(), 200, "Active creator must reach /api/bio/studio cleanly");

          // Moderate portfolio -> soft_hidden -> verify 404 -> restore normal -> verify 200
          await adminPage.goto(`${appUrl}/admin/moderation`, { waitUntil: "load" });
          await adminPage.waitForLoadState("networkidle");
          await adminPage.fill("#admin-moderation-search", opsHandle);
          await Promise.all([
            adminPage.waitForResponse((res) => res.url().includes("/api/admin/moderation") && res.request().method() === "GET"),
            adminPage.click('button:has-text("Search")'),
          ]);
          const modCard = adminPage.locator(`article:has-text("/@${opsHandle}")`);
          await modCard.waitFor({ timeout: 15000 });
          await modCard.locator("select").selectOption("soft_hidden");
          await modCard.locator("input").fill("E2E moderation visibility hold check");
          await assertMutation200(
            Promise.all([
              adminPage.waitForResponse((res) => res.url().includes("/api/admin/moderation") && res.request().method() === "POST"),
              modCard.locator('button:has-text("Apply")').click(),
            ]).then(([res]) => res),
            "POST /api/admin/moderation (soft_hidden)",
          );
          const pubAfterHide = await fetch(`${appUrl}/${opsHandle}`);
          assert.equal(pubAfterHide.status, 404, "Soft-hidden portfolio must immediately return 404 publicly");

          await modCard.locator("select").selectOption("normal");
          await modCard.locator("input").fill("E2E moderation visibility restored");
          await assertMutation200(
            Promise.all([
              adminPage.waitForResponse((res) => res.url().includes("/api/admin/moderation") && res.request().method() === "POST"),
              modCard.locator('button:has-text("Apply")').click(),
            ]).then(([res]) => res),
            "POST /api/admin/moderation (normal)",
          );
          const pubAfterRestore = await fetch(`${appUrl}/${opsHandle}`);
          assert.equal(pubAfterRestore.status, 200, "Restored portfolio must serve 200 publicly");

          // Workspace search + suspend -> verify 404 -> reactivate -> verify 200
          await adminPage.goto(`${appUrl}/admin/workspaces?q=${encodeURIComponent(opsHandle)}`, { waitUntil: "load" });
          await adminPage.waitForLoadState("networkidle");
          const wsRow = adminPage.locator(`tr:has-text("@${opsHandle}")`);
          await wsRow.waitFor({ timeout: 30000 });
          await wsRow.locator('button:has-text("Suspend")').click();
          await adminPage.fill('div[role="dialog"] textarea', "E2E workspace suspend check");
          await assertMutation200(
            Promise.all([
              adminPage.waitForResponse((res) => res.url().includes(`/api/admin/workspaces/${opsWsId}`) && res.request().method() === "PATCH"),
              adminPage.click('div[role="dialog"] button:has-text("Confirm")'),
            ]).then(([res]) => res),
            "PATCH /api/admin/workspaces/[id] (suspended)",
          );
          assert.equal((await fetch(`${appUrl}/${opsHandle}`)).status, 404, "Suspended workspace site must return 404");

          await wsRow.locator('button:has-text("Reactivate")').click();
          await adminPage.fill('div[role="dialog"] textarea', "E2E workspace reactivated check");
          await assertMutation200(
            Promise.all([
              adminPage.waitForResponse((res) => res.url().includes(`/api/admin/workspaces/${opsWsId}`) && res.request().method() === "PATCH"),
              adminPage.click('div[role="dialog"] button:has-text("Confirm")'),
            ]).then(([res]) => res),
            "PATCH /api/admin/workspaces/[id] (active)",
          );
          assert.equal((await fetch(`${appUrl}/${opsHandle}`)).status, 200, "Reactivated workspace site must serve 200");

          // User account suspend -> prove ACTUAL creator auth & API denial -> restore -> prove recovery
          await adminPage.goto(`${appUrl}/admin/users`, { waitUntil: "load" });
          await adminPage.waitForLoadState("networkidle");
          await adminPage.fill("#admin-user-search", opsEmail);
          await Promise.all([
            adminPage.waitForResponse((res) => res.url().includes("/api/admin/users") && res.request().method() === "GET"),
            adminPage.click('button:has-text("Search accounts")'),
          ]);
          const userRow = adminPage.locator(`tr:has-text("${opsEmail}")`);
          await userRow.waitFor({ timeout: 30000 });
          await userRow.locator('button:has-text("Suspend")').click();
          await adminPage.fill('div[role="dialog"] textarea', "E2E account suspend compliance test");
          await assertMutation200(
            Promise.all([
              adminPage.waitForResponse((res) => res.url().includes("/api/admin/users") && res.request().method() === "PATCH"),
              adminPage.click('div[role="dialog"] button:has-text("Confirm")'),
            ]).then(([res]) => res),
            "PATCH /api/admin/users (suspended)",
          );

          await opsCreatorPage.goto(`${appUrl}/dashboard`, { waitUntil: "domcontentloaded" });
          await opsCreatorPage.waitForSelector('h1:has-text("Account Suspended")', { timeout: 30000 });
          const studioSuspendedRes = await opsCreatorContext.request.get(`${appUrl}/api/bio/studio`);
          assert.equal(studioSuspendedRes.status(), 403, "Suspended creator account must be rejected (403) on /api/bio/studio");

          await userRow.locator('button:has-text("Reactivate")').waitFor({ timeout: 30000 });
          await userRow.locator('button:has-text("Reactivate")').click();
          await adminPage.fill('div[role="dialog"] textarea', "E2E account reactivate compliance test");
          await assertMutation200(
            Promise.all([
              adminPage.waitForResponse((res) => res.url().includes("/api/admin/users") && res.request().method() === "PATCH"),
              adminPage.click('div[role="dialog"] button:has-text("Confirm")'),
            ]).then(([res]) => res),
            "PATCH /api/admin/users (active)",
          );

          await opsCreatorPage.goto(`${appUrl}/dashboard`, { waitUntil: "domcontentloaded" });
          await opsCreatorPage.waitForSelector('a[href="/dashboard/bio"]', { timeout: 30000 });
          const studioRestoredRes = await opsCreatorContext.request.get(`${appUrl}/api/bio/studio`);
          assert.equal(studioRestoredRes.status(), 200, "Reactivated creator account must regain access to /api/bio/studio");

          // Creator must never be permitted onto /admin APIs
          const creatorAdminDeny = await opsCreatorContext.request.get(`${appUrl}/api/admin/users`);
          assert.ok(creatorAdminDeny.status() === 401 || creatorAdminDeny.status() === 403, "Creator session must be denied /api/admin/users");
        } finally {
          await opsCreatorContext.close().catch(() => {});
        }

        // Visit read-only & operational consoles to confirm clean rendering + audit records
        for (const [adminRoute, expectedHeading] of [
          ["/admin/flags", "Feature flags"],
          ["/admin/settings", "Platform settings"],
          ["/admin/health", "System health"],
          ["/admin/billing", "Payments"],
          ["/admin/coupons", "Bio promotions"],
          ["/admin/audit", "Audit"],
        ]) {
          await adminPage.goto(`${appUrl}${adminRoute}`, { waitUntil: "domcontentloaded" });
          await adminPage.waitForSelector(`h1:has-text("${expectedHeading}")`, { timeout: 30000 });
        }
        await adminPage.waitForSelector('text=E2E account reactivate compliance test', { timeout: 30000 });
      } finally {
        if (opsWsId) {
          await adminDbCheck.from("bio_profiles").update({ is_published: false, current_published_version_id: null }).eq("workspace_id", opsWsId);
          await adminDbCheck.from("workspaces").delete().eq("id", opsWsId);
        }
        if (opsUserId) {
          await adminDbCheck.auth.admin.deleteUser(opsUserId).catch(() => undefined);
        }
      }

      const [signOutRes] = await Promise.all([
        adminPage.waitForResponse(
          (res) => res.url().includes("/api/admin/auth") && res.request().method() === "DELETE",
          { timeout: 20000 }
        ),
        adminPage.click('button:has-text("Sign Out of Ops Console")'),
      ]);
      assert.equal(signOutRes.status(), 200, `Expected DELETE /api/admin/auth 200, got ${signOutRes.status()}`);
      await adminPage.waitForURL((url) => url.pathname === "/admin/login", { timeout: 20000 });

      // Revoked session cookie must no longer grant /admin or /api/admin/step-up access.
      const revokedContext = await browser.newContext();
      await revokedContext.addCookies(issuedAdminCookies);
      const revokedPage = await revokedContext.newPage();
      attachDiagnostics(revokedPage, runtimeErrors);
      await revokedPage.goto(`${appUrl}/admin`, { waitUntil: "networkidle" });
      await revokedPage.waitForURL((url) => url.pathname === "/admin/login", { timeout: 20000 });
      const revokedStepUp = await revokedPage.evaluate(async () => {
        const res = await fetch("/api/admin/step-up", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: "irrelevant" }),
        });
        return res.status;
      });
      assert.equal(revokedStepUp, 401, "Revoked admin session cookie must be denied step-up");
      await revokedContext.close();
      await adminContext.close();
    } else {
      throw new Error("E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required for full Admin E2E verification.");
    }

    console.log("10. Verify zero unexpected runtime/console/5xx errors...");
    assert.deepEqual(runtimeErrors, [], `Unexpected browser errors: ${runtimeErrors.join(" | ")}`);
    console.log("ALL_PLAYWRIGHT_AUTH_E2E_SCENARIOS_PASSED");
  } catch (err) {
    if (process.env.BATCH02_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.BATCH02_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.BATCH02_SCREENSHOT_DIR, "auth-e2e-failure.png") }).catch(() => {});
      for (const ctx of browser.contexts()) {
        const p = ctx.pages()[0];
        if (p && p !== page) {
          await p.screenshot({ path: path.join(process.env.BATCH02_SCREENSHOT_DIR, "auth-e2e-failure-ctx.png") }).catch(() => {});
          break;
        }
      }
    }
    throw err;
  } finally {
    try {
      const { data: leftoverProfile } = await cleanupDb
        .from("user_profiles")
        .select("id")
        .eq("email", creatorEmail)
        .maybeSingle();
      if (leftoverProfile?.id) {
        await cleanupDb.from("workspaces").delete().eq("owner_id", leftoverProfile.id);
        await cleanupDb.auth.admin.deleteUser(leftoverProfile.id).catch(() => undefined);
      }
    } catch {}
    if (runtimeErrors.length > 0) {
      console.error("CAPTURED_BROWSER_ERRORS:", runtimeErrors.join(" | "));
    }
    await browser.close();
  }
}

run().catch((err) => {
  console.error("PLAYWRIGHT_E2E_FAILED:", err);
  process.exitCode = 1;
});
