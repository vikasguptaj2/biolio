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

async function provisionCreator(adminDb, supabaseUrl, anonKey, { email, password, handle, displayName }) {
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
    "/dashboard/automation/contacts",
    "/dashboard/automation/activity",
    "/dashboard/automation/integrations",
  ]);

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const password = `BiolioP6E2e!${crypto.randomBytes(6).toString("hex")}`;
  const createdUsers = [];
  const createdWorkspaces = [];

  let browser;
  try {
    console.log("0. Provision Owner A, Member M (editor on wsA), and isolated Owner B...");
    const ownerA = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p6e2e-a-${stamp}@biolio.invalid`,
      password,
      handle: `p6ea${stamp.slice(0, 12)}`,
      displayName: "Phase6 Owner A",
    });
    const memberM = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p6e2e-m-${stamp}@biolio.invalid`,
      password,
      handle: `p6em${stamp.slice(0, 12)}`,
      displayName: "Phase6 Member M",
    });
    const ownerB = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p6e2e-b-${stamp}@biolio.invalid`,
      password,
      handle: `p6eb${stamp.slice(0, 12)}`,
      displayName: "Phase6 Owner B",
    });
    createdUsers.push(ownerA.userId, memberM.userId, ownerB.userId);
    createdWorkspaces.push(ownerA.workspaceId, memberM.workspaceId, ownerB.workspaceId);

    const execPath = findCachedChromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      executablePath: execPath,
    });

    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await signInCreator(pageA, appUrl, `p6e2e-a-${stamp}@biolio.invalid`, password);

    console.log("1. Verify BioLink Studio untouched, create Team Workspace, & connect Sandbox Instagram account...");
    await pageA.goto(`${appUrl}/dashboard/bio`, { waitUntil: "networkidle" });
    const bioBody = await pageA.textContent("body");
    assert.ok(!bioBody.includes("Application error"), "BioLink dashboard must remain healthy");

    // Create a Team Workspace for multi-member RBAC checks while keeping personal Bio workspace intact
    const createTeamRes = await pageA.evaluate(async () => {
      const res = await fetch("/api/instadm/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Phase6 Team Studio" }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(createTeamRes.status, 201, JSON.stringify(createTeamRes));
    const teamWsIdA = createTeamRes.body?.workspace?.id;
    assert.ok(teamWsIdA && teamWsIdA !== ownerA.workspaceId);
    createdWorkspaces.push(teamWsIdA);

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

    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="sandbox-username-input"]', { timeout: 30000 });
    await pageA.fill('[data-testid="sandbox-username-input"]', `p6_creator_${stamp}`);
    await pageA.click('[data-testid="connect-sandbox-btn"]');
    await pageA.waitForSelector('[data-testid="ig-account-card"]', { timeout: 30000 });
    const accId = await pageA.getAttribute('[data-testid="ig-account-card"]', "data-account-id");
    assert.ok(accId, "Sandbox account connection ID missing");

    console.log("2. Build & activate gated COMMENT automation with public reply + opening + follow gate + tracked button...");
    await pageA.goto(`${appUrl}/dashboard/automation/automations/new`, { waitUntil: "networkidle" });
    await pageA.waitForSelector("#auto-name", { timeout: 30000 });

    await pageA.fill("#auto-name", "VIP Prompt Pack");
    await pageA.selectOption("#auto-channel", accId);
    await pageA.click('button:has-text("Comment on Post / Reel / Ad")');
    await pageA.click('button:has-text("Any post")');

    await pageA.fill('input[placeholder*="Add keyword"]', "prompt");
    await pageA.click('button:text-is("Add")');
    await pageA.waitForSelector('span:has-text("prompt")', { timeout: 10000 });

    // Section 4: Enable public reply
    const publicReplySection = pageA.locator('section:has-text("4. Public comment reply variants")');
    await publicReplySection.locator('input[type="checkbox"]').check();
    await publicReplySection.locator('input[type="text"]').first().fill("Check your DMs @{username}!");

    // Section 5: Enable Opening Gate + Follow Gate
    const gatesSection = pageA.locator('section:has-text("Interactive gates (before final DM link)")');
    await gatesSection.locator("> div").nth(0).locator('input[type="checkbox"]').check();
    await pageA.fill('input[placeholder="Opening DM prompt..."]', "Hey {username}! Tap below for the prompt pack:");
    await pageA.fill('input[placeholder="Button (max 20)"]', "Yes, send pack!");

    await gatesSection.locator("> div").nth(1).locator('input[type="checkbox"]').check();
    await pageA.fill('input[placeholder="Ask visitor to follow..."]', "Quick step: follow our page first!");
    await pageA.fill('input[placeholder="Verify label (max 20)"]', "I follow now");

    // Section 6: Message & Tracked Link Button
    await pageA.fill("#dm-message-text", "Enjoy your VIP prompt pack, {username}!");
    await pageA.click('button:has-text("Add link button")');
    await pageA.fill('input[placeholder="Button label (max 20)"]', "Download Pack");
    await pageA.fill('input[placeholder="https://biolio.site/guide"]', "https://example.com/vip-pack");

    await pageA.click('button:has-text("Save & activate")');
    await pageA.waitForURL(/\/dashboard\/automation\/automations\/[0-9a-f-]{36}$/, {
      timeout: 30000,
    });
    const ruleUrl = new URL(pageA.url());
    const ruleId = ruleUrl.pathname.split("/").pop();
    assert.ok(ruleId, "Created automation ID missing from redirect URL");

    await pageA.waitForSelector('[data-testid="tracked-link-0"]', { timeout: 20000 });
    const trackedSlug = await pageA.getAttribute('[data-testid="tracked-link-0"]', "data-slug");
    assert.ok(trackedSlug && /^[A-Za-z0-9]{6,16}$/.test(trackedSlug), `Expected valid tracked link slug, got: ${trackedSlug}`);

    console.log("3. Simulate follower (@alice_fan) & non-follower (@nofollow_bob) comments & run queue workers...");
    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="tab-simulator"]', { timeout: 20000 });
    await pageA.click('[data-testid="tab-simulator"]');
    await pageA.waitForSelector('[data-testid="sim-kind-select"]', { timeout: 20000 });

    // Simulate @alice_fan comment
    await pageA.selectOption('[data-testid="sim-kind-select"]', "comment");
    await pageA.fill('[data-testid="sim-username-input"]', "alice_fan");
    await pageA.fill('[data-testid="sim-text-input"]', "Please send the prompt!");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('text=alice_fan', { timeout: 20000 });

    // Simulate @nofollow_bob comment
    await pageA.fill('[data-testid="sim-username-input"]', "nofollow_bob");
    await pageA.fill('[data-testid="sim-text-input"]', "prompt please");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('text=nofollow_bob', { timeout: 20000 });

    // Run workers from Simulator
    await pageA.click('[data-testid="sim-run-workers-btn"]');
    await pageA.waitForFunction(
      () => /Processed\s+\d+\s+inbound/.test(document.body.textContent || ""),
      null,
      { timeout: 25000 }
    );

    console.log("4. Verify Activity timeline, simulate opening & follow-gate button taps in UI...");
    await pageA.goto(`${appUrl}/dashboard/automation/activity`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="activity-delivery-row"]', { timeout: 30000 });

    const aliceRow = pageA.locator('[data-testid="activity-delivery-row"]:has-text("@alice_fan")').first();
    const bobRow = pageA.locator('[data-testid="activity-delivery-row"]:has-text("@nofollow_bob")').first();
    await aliceRow.waitFor({ timeout: 20000 });
    await bobRow.waitFor({ timeout: 20000 });

    const aliceDeliveryId = await aliceRow.getAttribute("data-delivery-id");
    const bobDeliveryId = await bobRow.getAttribute("data-delivery-id");
    assert.ok(aliceDeliveryId && bobDeliveryId);

    const aliceStatusBeforeTap = await aliceRow.textContent();
    assert.ok(aliceStatusBeforeTap.includes("AWAITING TAP"), `Expected AWAITING TAP for alice_fan, got: ${aliceStatusBeforeTap}`);

    // Inspect action timeline for alice_fan
    await pageA.click(`[data-testid="activity-inspect-${aliceDeliveryId}"]`);
    await pageA.waitForSelector('[data-testid="activity-detail-panel"]', { timeout: 15000 });
    const detailPanelText = await pageA.textContent('[data-testid="activity-detail-panel"]');
    assert.ok(detailPanelText.includes("opening_dm"), `Expected opening_dm action log, got: ${detailPanelText}`);

    // Tap @alice_fan -> passes follow check -> delivers final DM with tracked link!
    await pageA.click(`[data-testid="activity-tap-${aliceDeliveryId}"]`);
    await pageA.waitForFunction(
      (id) => {
        const el = document.querySelector(`[data-delivery-id="${id}"]`);
        return el && el.textContent && el.textContent.includes("SENT");
      },
      aliceDeliveryId,
      { timeout: 25000 }
    );

    // Tap @nofollow_bob -> transitions to AWAITING FOLLOW and blocks final link
    await pageA.click(`[data-testid="activity-tap-${bobDeliveryId}"]`);
    await pageA.waitForFunction(
      (id) => {
        const el = document.querySelector(`[data-delivery-id="${id}"]`);
        return el && el.textContent && el.textContent.includes("AWAITING FOLLOW");
      },
      bobDeliveryId,
      { timeout: 25000 }
    );

    // Re-tap @nofollow_bob -> still stays AWAITING FOLLOW (never leaks content link)
    await Promise.all([
      pageA.waitForResponse(
        (resp) => resp.url().includes("/taps") && resp.status() === 202
      ),
      pageA.click(`[data-testid="activity-tap-${bobDeliveryId}"]`),
    ]);
    await pageA.waitForFunction(
      (id) => {
        const btn = document.querySelector(`[data-testid="activity-tap-${id}"]`);
        return btn && !btn.hasAttribute("disabled");
      },
      bobDeliveryId,
      { timeout: 15000 }
    );
    const bobAfterRetap = await pageA.locator(`[data-delivery-id="${bobDeliveryId}"]`).textContent();
    assert.ok(bobAfterRetap.includes("AWAITING FOLLOW"));
    assert.ok(!bobAfterRetap.includes("SENT"));

    // Verify once_per_contact guard: duplicate comment by @alice_fan must NOT create a 2nd SENT delivery
    const onceCheck = await pageA.evaluate(async ({ id }) => {
      await fetch(`/api/instadm/sandbox/accounts/${id}/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "comment",
          username: "alice_fan",
          text: "prompt again!",
        }),
      });
      await fetch("/api/instadm/sandbox/workers/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ includeScopeSync: true }),
      });
      const actRes = await fetch("/api/instadm/activity?limit=25");
      return actRes.json();
    }, accId);
    const aliceDeliveries = (onceCheck.items || []).filter(
      (d) => d.contact?.username === "alice_fan" && d.automationId === ruleId
    );
    assert.equal(aliceDeliveries.length, 1, "once_per_contact must block repeat delivery for @alice_fan");

    console.log("5. Extract signed /l/[slug]?r=... button URL from Sandbox DM log & test click redirect...");
    const sbxMsgsRes = await pageA.evaluate(
      async ({ id, wsId }) => {
        const res = await fetch(
          `/api/instadm/sandbox/accounts/${encodeURIComponent(id)}/messages?workspaceId=${encodeURIComponent(wsId)}`
        );
        return { status: res.status, body: await res.json() };
      },
      { id: accId, wsId: teamWsIdA }
    );
    assert.equal(sbxMsgsRes.status, 200);
    const aliceDmWithUrl = (sbxMsgsRes.body.messages || []).find(
      (m) =>
        m.direction === "outbound" &&
        m.recipient_username === "alice_fan" &&
        Array.isArray(m.buttons) &&
        m.buttons.some((b) => typeof b.url === "string" && b.url.includes(`/l/${trackedSlug}`))
    );
    assert.ok(
      aliceDmWithUrl,
      `Expected outbound Sandbox DM to @alice_fan containing tracked /l/${trackedSlug} URL button. Messages: ${JSON.stringify((sbxMsgsRes.body.messages || []).slice(0, 6))}`
    );
    const trackedButtonUrl = aliceDmWithUrl.buttons.find((b) =>
      typeof b.url === "string" && b.url.includes(`/l/${trackedSlug}`)
    ).url;

    // Ensure @nofollow_bob NEVER received the content DM URL
    const bobLeaked = (sbxMsgsRes.body.messages || []).some(
      (m) =>
        m.direction === "outbound" &&
        m.recipient_username === "nofollow_bob" &&
        Array.isArray(m.buttons) &&
        m.buttons.some((b) => typeof b.url === "string" && b.url.includes(`/l/${trackedSlug}`))
    );
    assert.equal(bobLeaked, false, "Non-follower must NEVER receive gated tracked URL");

    const redirectResp = await fetch(trackedButtonUrl, { redirect: "manual" });
    assert.equal(redirectResp.status, 302);
    assert.equal(redirectResp.headers.get("location"), "https://example.com/vip-pack");
    assert.equal(redirectResp.headers.get("referrer-policy"), "no-referrer");
    assert.equal(redirectResp.headers.get("cache-control"), "private, no-store");

    const notFoundResp = await fetch(`${appUrl}/l/unknownslug99`, { redirect: "manual" });
    assert.equal(notFoundResp.status, 404);

    console.log("6. Verify Contacts UI search/badges, Overview Analytics metrics, and Integrations screen...");
    await pageA.goto(`${appUrl}/dashboard/automation/contacts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="contact-row"]', { timeout: 25000 });
    const contactsTextAll = await pageA.textContent("body");
    assert.ok(contactsTextAll.includes("@alice_fan") && contactsTextAll.includes("Following"));
    assert.ok(contactsTextAll.includes("@nofollow_bob") && contactsTextAll.includes("Not following"));

    await pageA.fill('[data-testid="contacts-search-input"]', "@alice");
    await pageA.waitForFunction(
      () => !document.body.textContent?.includes("@nofollow_bob"),
      null,
      { timeout: 15000 }
    );

    await pageA.goto(`${appUrl}/dashboard/automation`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('text=Sandbox mode enabled', { timeout: 20000 });
    const overviewText = await pageA.textContent("body");
    assert.ok(overviewText.includes("VIP Prompt Pack"), "Overview analytics must display top automation");
    assert.ok(overviewText.includes("Unique Clicks"), "Overview analytics must display clicks card");

    const dashApiRes = await pageA.evaluate(async () => {
      const r = await fetch("/api/instadm/dashboard?days=30");
      return r.json();
    });
    assert.ok(Number(dashApiRes?.analytics?.totals?.sent || 0) >= 1);
    assert.ok(Number(dashApiRes?.analytics?.totals?.clicks || 0) >= 1);

    await pageA.goto(`${appUrl}/dashboard/automation/integrations`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="buffer-status-badge"]', { timeout: 20000 });
    const bufBadge = await pageA.textContent('[data-testid="buffer-status-badge"]');
    assert.ok(bufBadge.includes("Not connected"));

    console.log("7. Verify Member M RBAC restrictions & Owner B cross-tenant isolation...");
    const ctxM = await browser.newContext();
    const pageM = await ctxM.newPage();
    await signInCreator(pageM, appUrl, `p6e2e-m-${stamp}@biolio.invalid`, password);

    const memberCheck = await pageM.evaluate(
      async ({ targetWsId, targetAccId }) => {
        const sw = await fetch("/api/instadm/workspaces/switch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId: targetWsId }),
        });
        const [contactsR, activityR, dashR, createAutoR, bufR, workerR] = await Promise.all([
          fetch(`/api/instadm/contacts?workspaceId=${encodeURIComponent(targetWsId)}`),
          fetch(`/api/instadm/activity?workspaceId=${encodeURIComponent(targetWsId)}`),
          fetch(`/api/instadm/dashboard?workspaceId=${encodeURIComponent(targetWsId)}`),
          fetch("/api/instadm/automations", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workspaceId: targetWsId, name: "Denied", channelId: targetAccId }),
          }),
          fetch("/api/instadm/integrations/buffer", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workspaceId: targetWsId, apiKey: "buf_fake_key_123456" }),
          }),
          fetch("/api/instadm/sandbox/workers/run", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ workspaceId: targetWsId }),
          }),
        ]);
        return {
          swStatus: sw.status,
          contactsStatus: contactsR.status,
          activityStatus: activityR.status,
          dashStatus: dashR.status,
          createAutoStatus: createAutoR.status,
          bufStatus: bufR.status,
          workerStatus: workerR.status,
        };
      },
      { targetWsId: teamWsIdA, targetAccId: accId }
    );
    assert.equal(memberCheck.swStatus, 200);
    assert.equal(memberCheck.contactsStatus, 200);
    assert.equal(memberCheck.activityStatus, 200);
    assert.equal(memberCheck.dashStatus, 200);
    assert.equal(memberCheck.createAutoStatus, 403);
    assert.equal(memberCheck.bufStatus, 403);
    assert.equal(memberCheck.workerStatus, 403);

    // Member M visiting /automations/new redirects safely to /automations
    await pageM.goto(`${appUrl}/dashboard/automation/automations/new`, { waitUntil: "networkidle" });
    await pageM.waitForURL(/\/dashboard\/automation\/automations$/, { timeout: 20000 });

    // Owner B cross-tenant API check
    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await signInCreator(pageB, appUrl, `p6e2e-b-${stamp}@biolio.invalid`, password);

    const crossTenant = await pageB.evaluate(
      async ({ targetWsId, targetRuleId, targetDelId }) => {
        const resps = await Promise.all([
          fetch(`/api/instadm/automations/${encodeURIComponent(targetRuleId)}`),
          fetch(`/api/instadm/activity/${encodeURIComponent(targetDelId)}`),
          fetch(`/api/instadm/contacts?workspaceId=${encodeURIComponent(targetWsId)}`),
          fetch(`/api/instadm/dashboard?workspaceId=${encodeURIComponent(targetWsId)}`),
          fetch(`/api/instadm/integrations/buffer?workspaceId=${encodeURIComponent(targetWsId)}`),
        ]);
        return resps.map((r) => r.status);
      },
      { targetWsId: teamWsIdA, targetRuleId: ruleId, targetDelId: aliceDeliveryId }
    );
    for (const s of crossTenant) {
      assert.ok(s === 403 || s === 404, `Cross-tenant API access must be blocked cleanly (got ${s})`);
    }

    console.log("ALL_INSTADM_PHASE6_E2E_PASSED");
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
  console.error("INSTADM_PHASE6_E2E_FAILED:", err);
  process.exitCode = 1;
});
