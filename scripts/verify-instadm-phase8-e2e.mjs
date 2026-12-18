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

async function createUserWithRetry(adminDb, payload, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await adminDb.auth.admin.createUser(payload);
    if (!res.error && res.data?.user?.id) {
      return res.data.user;
    }
    lastError = res.error || new Error("createUser returned no user id");
    const msg = String(lastError?.message || "");
    const status = Number(lastError?.status || 0);
    const retryable =
      lastError?.name === "AuthRetryableFetchError" ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      /timed out|timeout|retry|ECONNRESET|ETIMEDOUT/i.test(msg);
    if (!retryable || attempt === maxAttempts) {
      throw lastError;
    }
    await sleep(attempt * 1500);
  }
  throw lastError;
}

async function provisionCreator(
  adminDb,
  supabaseUrl,
  anonKey,
  { email, password, handle, displayName }
) {
  const user = await createUserWithRetry(adminDb, {
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName },
  });
  const userId = user.id;
  await adminDb.from("user_profiles").upsert({
    id: userId,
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
  return { userId, workspaceId: provData.workspace_id };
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
      await sleep(600);
    }
  }
}

async function run() {
  const { chromium } = loadPlaywright();
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");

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
    "/dashboard/automation/accounts",
    "/dashboard/automation/automations",
    "/dashboard/automation/automations/new",
    "/dashboard/automation/inbox",
    "/dashboard/automation/content",
    "/dashboard/automation/contacts",
    "/dashboard/automation/activity",
    "/dashboard/automation/analytics",
    "/dashboard/automation/settings",
    "/dashboard/automation/integrations",
    "/dashboard/automation/team",
    "/dashboard/automation/workspaces",
    "/l/warmtest",
  ]);

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const password = `BiolioP8E2e!${crypto.randomBytes(6).toString("hex")}`;
  const createdUsers = [];
  const createdWorkspaces = [];

  let browser;
  try {
    console.log("0. Provision Owner A, Member M (editor on wsA), and cross-tenant Owner B...");
    const ownerA = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p8e2e-a-${stamp}@biolio.invalid`,
      password,
      handle: `p8ea${stamp.slice(0, 12)}`,
      displayName: "Phase8 Owner A",
    });
    const memberM = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p8e2e-m-${stamp}@biolio.invalid`,
      password,
      handle: `p8em${stamp.slice(0, 12)}`,
      displayName: "Phase8 Member M",
    });
    const ownerB = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p8e2e-b-${stamp}@biolio.invalid`,
      password,
      handle: `p8eb${stamp.slice(0, 12)}`,
      displayName: "Phase8 Owner B",
    });
    createdUsers.push(ownerA.userId, memberM.userId, ownerB.userId);
    createdWorkspaces.push(ownerA.workspaceId, memberM.workspaceId, ownerB.workspaceId);

    const execPath = findCachedChromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      executablePath: execPath,
    });

    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const pageA = await ctxA.newPage();
    await signInCreator(pageA, appUrl, `p8e2e-a-${stamp}@biolio.invalid`, password);

    console.log("1. Verify BioLink Studio untouched, create Team Workspace, & connect Sandbox IG...");
    await pageA.goto(`${appUrl}/dashboard/bio`, { waitUntil: "networkidle" });
    const bioBody = await pageA.textContent("body");
    assert.ok(
      bioBody && !bioBody.includes("Application error"),
      "BioLink dashboard must remain healthy"
    );

    const createTeamRes = await pageA.evaluate(async () => {
      const res = await fetch("/api/instadm/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Phase8 Studio A" }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(createTeamRes.status, 201, JSON.stringify(createTeamRes));
    const teamWsIdA = createTeamRes.body?.workspace?.id;
    assert.ok(teamWsIdA && teamWsIdA !== ownerA.workspaceId);
    createdWorkspaces.push(teamWsIdA);

    const ownerSwitchRes = await pageA.evaluate(async (targetWsId) => {
      const res = await fetch("/api/instadm/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: targetWsId }),
      });
      return res.status;
    }, teamWsIdA);
    assert.equal(ownerSwitchRes, 200, "Owner A switch to Team Studio must succeed");

    const { error: memErr } = await adminDb.from("workspace_members").upsert(
      {
        workspace_id: teamWsIdA,
        user_id: memberM.userId,
        role: "editor",
        status: "active",
      },
      { onConflict: "workspace_id,user_id" }
    );
    assert.ifError(memErr);

    // Overview checklist must be visible before connecting an Instagram channel
    await pageA.goto(`${appUrl}/dashboard/automation`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="instadm-getting-started"]', { timeout: 25000 });

    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="sandbox-username-input"]', { timeout: 30000 });
    await pageA.fill('[data-testid="sandbox-username-input"]', `p8_creator_${stamp}`);
    await pageA.click('[data-testid="connect-sandbox-btn"]');
    await pageA.waitForSelector('[data-testid="ig-account-card"]', { timeout: 30000 });
    const accId = await pageA.getAttribute('[data-testid="ig-account-card"]', "data-account-id");
    assert.ok(accId, "Sandbox connection ID missing");

    // Seed an expired/windowclosed sandbox DM thread to verify MESSAGING_WINDOW_CLOSED UI guard
    const { error: winErr } = await adminDb.rpc("instadm_sandbox_record_message", {
      p_workspace_id: teamWsIdA,
      p_connection_id: accId,
      p_direction: "inbound",
      p_kind: "message",
      p_recipient_external_id: "sbx_user_windowclosed",
      p_recipient_username: "windowclosed_user",
      p_conversation_id: "sbx_conv_sbx_user_windowclosed",
      p_message_text: "Old question outside 24h window",
      p_metadata: { seeded: true },
    });
    assert.ifError(winErr);

    console.log("2. Verify Standalone Content picker, 1-click Builder ?postId= prefill & live preview/tester...");
    await pageA.goto(`${appUrl}/dashboard/automation/content`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="content-media-card"]', { timeout: 30000 });

    // Switch quickly to Buffer tab to verify empty/not-connected state, then back to Instagram media
    await pageA.click('[data-testid="content-tab-buffer"]');
    await pageA.waitForTimeout(300);
    await pageA.click('[data-testid="content-tab-instagram"]');
    await pageA.waitForSelector('[data-testid="content-create-automation-btn"]', { timeout: 15000 });

    const firstMediaId = await pageA
      .locator('[data-testid="content-media-card"]')
      .first()
      .getAttribute("data-media-id");
    assert.ok(firstMediaId, "Expected sandbox media card ID");

    await Promise.all([
      pageA.waitForURL(
        (u) =>
          u.pathname === "/dashboard/automation/automations/new" &&
          u.searchParams.get("postId") === firstMediaId,
        { timeout: 25000 }
      ),
      pageA.locator('[data-testid="content-create-automation-btn"]').first().click(),
    ]);

    await pageA.waitForSelector("#auto-name", { timeout: 25000 });
    const specificBtnPressed = await pageA
      .locator('button:has-text("Specific posts")')
      .getAttribute("aria-pressed");
    assert.equal(specificBtnPressed, "true", "Expected ?postId= to pre-select SPECIFIC post scope");

    await pageA.fill("#auto-name", "Phase8 Guide Pack");
    await pageA.selectOption("#auto-channel", accId);
    // Switch to Any post for end-to-end comment simulation
    await pageA.click('button:has-text("Any post")');

    // Add Unicode keyword & verify live keyword tester + phone DM preview
    await pageA.fill('input[placeholder*="Add keyword"]', "Guía");
    await pageA.click('button:text-is("Add")');
    await pageA.waitForSelector('span:has-text("Guía")', { timeout: 10000 });

    await pageA.fill('[data-testid="builder-tester-input"]', "Hey send the guia please!");
    await pageA.waitForSelector('[data-testid="builder-tester-result"]', { timeout: 10000 });
    const testerText = await pageA.textContent('[data-testid="builder-tester-result"]');
    assert.ok(testerText && testerText.includes("Guía"), `Expected Unicode match badge, got: ${testerText}`);

    await pageA.fill('input[placeholder*="Add keyword"]', "guide");
    await pageA.click('button:text-is("Add")');
    await pageA.fill("#dm-message-text", "Enjoy your guide pack, {username}!");

    const previewText = await pageA.textContent('[data-testid="builder-dm-preview"]');
    assert.ok(
      previewText && previewText.includes("Enjoy your guide pack, @ana.rios!"),
      `Expected live template rendering in DM preview, got: ${previewText}`
    );

    await pageA.click('button:has-text("Add link button")');
    await pageA.fill('input[placeholder="Button label (max 20)"]', "Open Guide");
    await pageA.fill('input[placeholder="https://biolio.site/guide"]', "https://example.com/p8-guide");

    await pageA.click('button:has-text("Save & activate")');
    await pageA.waitForURL(/\/dashboard\/automation\/automations\/[0-9a-f-]{36}$/, {
      timeout: 30000,
    });

    await pageA.waitForSelector('[data-testid="tracked-link-0"]', { timeout: 20000 });
    const trackedSlug = await pageA.getAttribute('[data-testid="tracked-link-0"]', "data-slug");
    assert.ok(trackedSlug && /^[A-Za-z0-9]{6,16}$/.test(trackedSlug), `Invalid tracked slug: ${trackedSlug}`);

    console.log("3. Simulate comment, run outbound workers, & click tracked link for Analytics...");
    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="tab-simulator"]', { timeout: 20000 });
    await pageA.click('[data-testid="tab-simulator"]');
    await pageA.waitForSelector('[data-testid="sim-kind-select"]', { timeout: 20000 });

    await pageA.selectOption('[data-testid="sim-kind-select"]', "comment");
    await pageA.fill('[data-testid="sim-username-input"]', "alice_phase8");
    await pageA.fill('[data-testid="sim-text-input"]', "Please send the guide!");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector("text=alice_phase8", { timeout: 20000 });

    await Promise.all([
      pageA.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          r.url().includes("/api/instadm/sandbox/workers/run") &&
          r.status() === 200,
        { timeout: 45000 }
      ),
      pageA.click('[data-testid="sim-run-workers-btn"]'),
    ]);
    await pageA.waitForFunction(
      () => /Processed\s+\d+\s+inbound/.test(document.body.textContent || ""),
      null,
      { timeout: 45000 }
    );

    const clickRes = await fetch(`${appUrl}/l/${trackedSlug}`, {
      redirect: "manual",
      headers: {
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
      },
    });
    assert.equal(clickRes.status, 302, "Tracked redirect must return 302");
    assert.equal(clickRes.headers.get("location"), "https://example.com/p8-guide");

    console.log("4. Verify Standalone Inbox live Sandbox DM reply + 24h window-closed guard...");
    await pageA.goto(`${appUrl}/dashboard/automation/inbox`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="inbox-conversation-item"]', { timeout: 25000 });

    const alexConv = pageA
      .locator('[data-testid="inbox-conversation-item"]:has-text("@alex.creator")')
      .first();
    await alexConv.waitFor({ timeout: 15000 });
    await alexConv.click();
    await pageA.waitForSelector('[data-testid="inbox-message-item"]', { timeout: 15000 });

    const replyBody = `Here is your Phase 8 reply ${stamp}`;
    await pageA.fill('[data-testid="inbox-reply-input"]', replyBody);
    await Promise.all([
      pageA.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().includes("/messages") && r.status() === 201
      ),
      pageA.click('[data-testid="inbox-reply-send"]'),
    ]);
    await pageA
      .locator('[data-testid="inbox-message-item"]', { hasText: replyBody })
      .first()
      .waitFor({ timeout: 15000 });

    // Reload and confirm DB persistence inside the thread message pane
    await pageA.reload({ waitUntil: "networkidle" });
    await pageA
      .locator('[data-testid="inbox-conversation-item"]:has-text("@alex.creator")')
      .first()
      .click();
    await pageA
      .locator('[data-testid="inbox-message-item"]', { hasText: replyBody })
      .first()
      .waitFor({ timeout: 20000 });

    // Verify 24h messaging window expiry guard
    const closedConv = pageA
      .locator('[data-testid="inbox-conversation-item"]:has-text("@windowclosed_user")')
      .first();
    await closedConv.waitFor({ timeout: 15000 });
    await closedConv.click();
    await pageA.fill('[data-testid="inbox-reply-input"]', "Window closed check");
    await Promise.all([
      pageA.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().includes("/messages") && r.status() === 409
      ),
      pageA.click('[data-testid="inbox-reply-send"]'),
    ]);
    await pageA.waitForSelector('[data-testid="inbox-window-closed-alert"]', { timeout: 15000 });

    console.log("5. Verify Contacts drawer & Activity contactId deep-link filter...");
    await pageA.goto(`${appUrl}/dashboard/automation/contacts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="contact-row"]', { timeout: 25000 });
    await pageA.fill('[data-testid="contacts-search-input"]', "@alice_phase8");
    await pageA.waitForSelector('[data-testid="contact-row"]:has-text("@alice_phase8")', {
      timeout: 15000,
    });
    const loadedBadge = await pageA.textContent('[data-testid="contacts-loaded-count"]');
    assert.ok(loadedBadge, "Expected loaded contacts count badge");

    await pageA
      .locator('[data-testid="contact-row"]:has-text("@alice_phase8") [data-testid="contact-history-btn"]')
      .first()
      .click();
    await pageA.waitForSelector('[data-testid="contact-history-drawer"]', { timeout: 15000 });
    await pageA.waitForSelector('[data-testid="contact-history-item"]', { timeout: 15000 });

    await Promise.all([
      pageA.waitForURL(/\/dashboard\/automation\/activity\?contactId=/, { timeout: 20000 }),
      pageA.click('[data-testid="contact-history-activity-link"]'),
    ]);
    await pageA.waitForSelector('[data-testid="activity-contact-filter-pill"]', { timeout: 20000 });
    await pageA.waitForSelector('[data-testid="activity-delivery-row"]', { timeout: 20000 });

    console.log("6. Verify Analytics v2 RPC filters, breakdown, top links, & daily UTC table...");
    await pageA.goto(`${appUrl}/dashboard/automation/analytics`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="analytics-top-automation-row"]', { timeout: 25000 });
    await pageA.waitForSelector('[data-testid="analytics-top-link-row"]', { timeout: 25000 });
    await pageA.waitForSelector('[data-testid="analytics-daily-table"]', { timeout: 25000 });

    const analyticsText = await pageA.textContent("body");
    assert.ok(analyticsText && analyticsText.includes("Phase8 Guide Pack"));
    assert.ok(analyticsText && analyticsText.includes(`/l/${trackedSlug}`));

    await Promise.all([
      pageA.waitForResponse(
        (r) =>
          r.url().includes("/api/instadm/analytics") &&
          r.url().includes("days=7") &&
          r.status() === 200
      ),
      pageA.click('[data-testid="analytics-range-7"]'),
    ]);
    assert.equal(
      await pageA.getAttribute('[data-testid="analytics-range-7"]', "aria-pressed"),
      "true"
    );

    await Promise.all([
      pageA.waitForResponse(
        (r) =>
          r.url().includes("/api/instadm/analytics") &&
          r.url().includes(accId) &&
          r.status() === 200
      ),
      pageA.selectOption('[data-testid="analytics-channel-select"]', accId),
    ]);
    await pageA.waitForSelector('[data-testid="analytics-top-automation-row"]', { timeout: 15000 });

    console.log("7. Verify Workspace Settings rename, RBAC Audit Log, & EN/ES persistence...");
    await pageA.goto(`${appUrl}/dashboard/automation/settings`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="settings-workspace-name-input"]', { timeout: 25000 });
    await pageA.fill('[data-testid="settings-workspace-name-input"]', "Phase8 Atelier Studio");
    await Promise.all([
      pageA.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" &&
          r.url().includes(`/api/instadm/workspaces/${teamWsIdA}`) &&
          r.status() === 200
      ),
      pageA.click('[data-testid="settings-save-name-btn"]'),
    ]);
    await pageA.waitForSelector('[data-testid="settings-feedback-banner"]', { timeout: 15000 });

    await Promise.all([
      pageA.waitForResponse((r) => r.url().includes("/audit") && r.status() === 200),
      pageA.click('[data-testid="settings-audit-filter-workspace"]'),
    ]);
    await pageA.waitForSelector('[data-testid="settings-audit-row"]:has-text("workspace.updated")', {
      timeout: 20000,
    });
    const auditRowText = await pageA
      .locator('[data-testid="settings-audit-row"]:has-text("workspace.updated")')
      .first()
      .textContent();
    assert.ok(
      auditRowText && auditRowText.includes("Renamed workspace"),
      `Expected workspace.updated summary to render "Renamed workspace", got: ${auditRowText}`
    );

    await pageA.goto(`${appUrl}/dashboard/automation`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="overview-open-analytics-link"]', { timeout: 25000 });
    assert.equal(
      await pageA.locator('[data-testid="instadm-getting-started"]').count(),
      0,
      "Overview getting-started checklist should auto-hide once channel + automation exist"
    );

    const overviewEn = await pageA.textContent("main");
    await Promise.all([
      pageA.waitForResponse((r) => r.url().includes("/api/creator/preferences") && r.status() === 200),
      pageA.click('[data-testid="instadm-locale-es"]'),
    ]);
    await pageA.waitForFunction(
      () =>
        document.querySelector('[data-testid="instadm-locale-es"]')?.getAttribute("aria-pressed") ===
        "true",
      null,
      { timeout: 15000 }
    );
    await pageA.reload({ waitUntil: "networkidle" });
    assert.equal(
      await pageA.getAttribute('[data-testid="instadm-locale-es"]', "aria-pressed"),
      "true",
      "Expected Spanish locale preference to persist across reload"
    );
    const overviewEs = await pageA.textContent("main");
    assert.notEqual(overviewEs, overviewEn, "Expected translated Spanish overview UI");

    await Promise.all([
      pageA.waitForResponse((r) => r.url().includes("/api/creator/preferences") && r.status() === 200),
      pageA.click('[data-testid="instadm-locale-en"]'),
    ]);
    await pageA.waitForFunction(
      () =>
        document.querySelector('[data-testid="instadm-locale-en"]')?.getAttribute("aria-pressed") ===
        "true",
      null,
      { timeout: 15000 }
    );

    console.log("8. Verify mobile & tablet responsive layout (zero horizontal overflow)...");
    for (const vp of [
      { width: 375, height: 812 },
      { width: 768, height: 1024 },
      { width: 1280, height: 840 },
    ]) {
      await pageA.setViewportSize(vp);
      for (const routePath of [
        "/dashboard/automation",
        "/dashboard/automation/inbox",
        "/dashboard/automation/content",
        "/dashboard/automation/analytics",
        "/dashboard/automation/settings",
      ]) {
        await pageA.goto(`${appUrl}${routePath}`, { waitUntil: "networkidle" });
        await pageA.waitForSelector("main", { timeout: 20000 });
        const overflow = await pageA.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        assert.ok(
          overflow.scrollWidth <= overflow.innerWidth + 1,
          `Horizontal overflow on ${routePath} at ${vp.width}x${vp.height}: ${JSON.stringify(overflow)}`
        );
      }
    }

    console.log("9. Verify Member M & Owner B RBAC/cross-tenant guards and live pause invariant...");
    const ctxM = await browser.newContext();
    const pageM = await ctxM.newPage();
    await signInCreator(pageM, appUrl, `p8e2e-m-${stamp}@biolio.invalid`, password);

    const switchRes = await pageM.evaluate(
      async ({ targetWsId }) => {
        const sw = await fetch("/api/instadm/workspaces/switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: targetWsId }),
        });
        const auditRes = await fetch(`/api/instadm/workspaces/${encodeURIComponent(targetWsId)}/audit`);
        const analyticsRes = await fetch(
          `/api/instadm/analytics?workspaceId=${encodeURIComponent(targetWsId)}&days=30`
        );
        return {
          swStatus: sw.status,
          auditStatus: auditRes.status,
          analyticsStatus: analyticsRes.status,
        };
      },
      { targetWsId: teamWsIdA }
    );
    assert.equal(switchRes.swStatus, 200);
    assert.equal(switchRes.auditStatus, 403, "Editor Member M must receive 403 on workspace audit API");
    assert.equal(switchRes.analyticsStatus, 200, "Editor Member M can read analytics");

    await pageM.goto(`${appUrl}/dashboard/automation/settings`, { waitUntil: "networkidle" });
    await pageM.waitForSelector('[data-testid="settings-audit-restricted"]', { timeout: 20000 });
    assert.equal(await pageM.locator('[data-testid="settings-audit-table"]').count(), 0);

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await signInCreator(pageB, appUrl, `p8e2e-b-${stamp}@biolio.invalid`, password);

    const crossDenied = await pageB.evaluate(
      async ({ targetWsId }) => {
        const [a, audit] = await Promise.all([
          fetch(`/api/instadm/analytics?workspaceId=${encodeURIComponent(targetWsId)}&days=30`),
          fetch(`/api/instadm/workspaces/${encodeURIComponent(targetWsId)}/audit`),
        ]);
        return [a.status, audit.status];
      },
      { targetWsId: teamWsIdA }
    );
    for (const s of crossDenied) {
      assert.ok(s === 403 || s === 404, `Cross-tenant API access denied expected, got ${s}`);
    }

    const { data: liveFlagRow, error: liveFlagErr } = await adminDb
      .from("feature_flags")
      .select("key, is_enabled")
      .eq("key", "feature.instagram_automation_enabled")
      .single();
    assert.ifError(liveFlagErr);
    assert.equal(
      liveFlagRow?.is_enabled,
      false,
      "Live automation flag must stay paused (false)"
    );

    console.log("ALL_INSTADM_PHASE8_E2E_PASSED");
  } finally {
    if (browser) await browser.close();
    if (createdWorkspaces.length > 0) {
      await adminDb.from("instadm_deliveries").delete().in("workspace_id", createdWorkspaces);
      await adminDb.from("instadm_inbound_events").delete().in("workspace_id", createdWorkspaces);
      await adminDb.from("workspaces").delete().in("id", createdWorkspaces);
    }
    for (const uid of createdUsers) {
      await adminDb.auth.admin.deleteUser(uid).catch(() => {});
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE8_E2E_FAILED:", err);
  process.exitCode = 1;
});
