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

function signMetaWebhook(rawBodyText, secret) {
  return (
    "sha256=" +
    crypto.createHmac("sha256", secret).update(rawBodyText, "utf8").digest("hex")
  );
}

async function warmupRoutes(appUrl, paths) {
  for (const routePath of paths) {
    const target = `${appUrl}${routePath}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const res = await fetch(target, { redirect: "manual" });
        if (res.status < 500) break;
      } catch {
        // retry warmup
      }
      await new Promise((r) => setTimeout(r, 800));
    }
  }
}

async function provisionCreator(adminDb, supabaseUrl, anonKey, { email, password, handle, displayName }) {
  const created = await adminDb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName },
  });
  assert.ok(created.data?.user?.id, created.error?.message || "createUser failed");
  const userId = created.data.user.id;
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

async function run() {
  const { chromium } = loadPlaywright();
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const verifyToken =
    process.env.E2E_INSTAGRAM_WEBHOOK_VERIFY_TOKEN ||
    process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ||
    "";
  const igAppSecret =
    process.env.E2E_INSTAGRAM_APP_SECRET || process.env.INSTAGRAM_APP_SECRET || "";
  const cronSecret = process.env.E2E_CRON_SECRET || process.env.CRON_SECRET || "";
  const adminEmail = process.env.E2E_ADMIN_EMAIL || "";
  const adminPassword = process.env.E2E_ADMIN_PASSWORD || "";

  assert.ok(verifyToken.length >= 8, "E2E_INSTAGRAM_WEBHOOK_VERIFY_TOKEN required.");
  assert.ok(igAppSecret.length >= 8, "E2E_INSTAGRAM_APP_SECRET required.");
  assert.ok(cronSecret.length >= 16, "E2E_CRON_SECRET required.");

  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    checkAppUrl: appUrl,
  });

  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  await warmupRoutes(appUrl, [
    "/signin",
    "/admin/login",
    "/dashboard/automation/accounts",
    "/api/webhooks/instagram",
  ]);

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const createdUsers = [];
  const createdWorkspaces = [];

  let browser;
  try {
    console.log("0. Verify Meta GET webhook handshake & POST raw-body security gates...");
    const badMode = await fetch(
      `${appUrl}/api/webhooks/instagram?hub.mode=invalid&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=ch_1`
    );
    assert.equal(badMode.status, 403);

    const badToken = await fetch(
      `${appUrl}/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong_tok&hub.challenge=ch_1`
    );
    assert.equal(badToken.status, 403);

    const badChallenge = await fetch(
      `${appUrl}/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=%3Cscript%3E`
    );
    assert.equal(badChallenge.status, 400);

    const okHandshake = await fetch(
      `${appUrl}/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=meta_ok_123.phase5`
    );
    assert.equal(okHandshake.status, 200);
    assert.equal(await okHandshake.text(), "meta_ok_123.phase5");

    // POST missing signature -> 401
    const sampleBody = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: "1784140000999",
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: "comments",
              value: {
                id: `live_cmt_${stamp}`,
                text: "Send LINK",
                from: { id: "fan_x", username: "fan_x" },
                media: { id: "media_x" },
              },
            },
          ],
        },
      ],
    });
    const noSigRes = await fetch(`${appUrl}/api/webhooks/instagram`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: sampleBody,
    });
    assert.equal(noSigRes.status, 401);

    const badSigRes = await fetch(`${appUrl}/api/webhooks/instagram`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": "sha256=" + "0".repeat(64),
      },
      body: sampleBody,
    });
    assert.equal(badSigRes.status, 401);

    // Oversized body > 256 KB -> 413
    const hugeBody = "x".repeat(270 * 1024);
    const hugeRes = await fetch(`${appUrl}/api/webhooks/instagram`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": signMetaWebhook(hugeBody, igAppSecret),
      },
      body: hugeBody,
    });
    assert.equal(hugeRes.status, 413);

    // Valid signature + malformed JSON -> 400
    const badJson = "{not_json";
    const badJsonRes = await fetch(`${appUrl}/api/webhooks/instagram`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": signMetaWebhook(badJson, igAppSecret),
      },
      body: badJson,
    });
    assert.equal(badJsonRes.status, 400);

    // Valid signed live webhook while pilot automationPaused=true acknowledges 200 paused cleanly
    const pausedLiveRes = await fetch(`${appUrl}/api/webhooks/instagram`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": signMetaWebhook(sampleBody, igAppSecret),
      },
      body: sampleBody,
    });
    assert.equal(pausedLiveRes.status, 200);
    const pausedLiveJson = await pausedLiveRes.json();
    assert.equal(pausedLiveJson.status, "paused_live_ingestion");

    // Unauthenticated workspace diagnostics & admin queue routes fail closed (401)
    assert.equal((await fetch(`${appUrl}/api/instadm/events`)).status, 401);
    assert.equal((await fetch(`${appUrl}/api/instadm/queue/status`)).status, 401);
    assert.equal((await fetch(`${appUrl}/api/admin/instadm/queues`)).status, 401);

    console.log("1. Provision Owner A & Owner B and launch Playwright...");
    const password = `BiolioP5E2E!${crypto.randomBytes(6).toString("hex")}`;
    const ownerA = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p5e2e-a-${stamp}@biolio.invalid`,
      password,
      handle: `p5ea${stamp.slice(0, 12)}`,
      displayName: "Phase5 Owner A",
    });
    const ownerB = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p5e2e-b-${stamp}@biolio.invalid`,
      password,
      handle: `p5eb${stamp.slice(0, 12)}`,
      displayName: "Phase5 Owner B",
    });
    createdUsers.push(ownerA.userId, ownerB.userId);
    createdWorkspaces.push(ownerA.workspaceId, ownerB.workspaceId);

    const execPath = findCachedChromiumExecutable();
    browser = await chromium.launch({
      headless: true,
      executablePath: execPath,
    });

    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await signInCreator(pageA, appUrl, `p5e2e-a-${stamp}@biolio.invalid`, password);
    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });

    console.log("2. Connect Sandbox account & simulate reel comment, postback & duplicate quick reply via UI...");
    await pageA.fill('[data-testid="sandbox-username-input"]', `p5_creator_${stamp}`);
    await pageA.click('[data-testid="connect-sandbox-btn"]');
    await pageA.waitForSelector('[data-testid="ig-account-card"]', { timeout: 30000 });

    const accId = await pageA.getAttribute('[data-testid="ig-account-card"]', "data-account-id");
    assert.ok(accId, "Sandbox connection ID missing on account card");

    // Open Simulator tab
    await pageA.click('[data-testid="tab-simulator"]');
    await pageA.waitForSelector('[data-testid="sim-kind-select"]', { timeout: 20000 });

    // 2a. Reel comment
    await pageA.selectOption('[data-testid="sim-kind-select"]', "reel_comment");
    await pageA.fill('[data-testid="sim-username-input"]', "reel_fan_one");
    await pageA.fill('[data-testid="sim-text-input"]', "Send me the reel link!");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('[data-testid="sim-result-banner"]', { timeout: 20000 });
    const resText1 = await pageA.textContent('[data-testid="sim-result-banner"]');
    assert.ok(resText1.includes("queue job"), `Expected queue job ID in simulator banner, got: ${resText1}`);

    // 2b. Button postback
    await pageA.selectOption('[data-testid="sim-kind-select"]', "postback");
    await pageA.fill('[data-testid="sim-text-input"]', "Check Follow");
    await pageA.fill('[data-testid="sim-postback-input"]', "FOLLOW_CHECK:p5_e2e");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('text=Recorded sandbox postback event', { timeout: 20000 });

    // 2c. Quick reply + duplicate replay checkbox
    await pageA.selectOption('[data-testid="sim-kind-select"]', "quick_reply");
    await pageA.fill('[data-testid="sim-postback-input"]', "QR_YES_P5");
    await pageA.check('[data-testid="sim-duplicate-checkbox"]');
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('text=duplicate suppressed (1x)', { timeout: 20000 });
    await pageA.uncheck('[data-testid="sim-duplicate-checkbox"]');

    console.log("3. Inspect Webhook & Queue Diagnostics panel and protected API responses...");
    await pageA.click('[data-testid="tab-diagnostics"]');
    await pageA.waitForSelector('[data-testid="webhook-diagnostics-panel"]', { timeout: 30000 });
    await pageA.waitForSelector('[data-testid="webhook-recent-event-row"]', { timeout: 30000 });

    const receivedCount = Number((await pageA.textContent('[data-testid="webhook-counter-received"]')).trim());
    const enqueuedCount = Number((await pageA.textContent('[data-testid="webhook-counter-enqueued"]')).trim());
    const dupCount = Number((await pageA.textContent('[data-testid="webhook-counter-duplicates"]')).trim());
    const pendingCount = Number((await pageA.textContent('[data-testid="webhook-counter-pending"]')).trim());
    assert.ok(receivedCount >= 3, `Expected received >= 3, got ${receivedCount}`);
    assert.ok(enqueuedCount >= 3, `Expected enqueued >= 3, got ${enqueuedCount}`);
    assert.ok(dupCount >= 1, `Expected duplicates >= 1, got ${dupCount}`);
    assert.ok(pendingCount >= 3, `Expected pending jobs >= 3, got ${pendingCount}`);

    // Verify API payloads sanitize raw payload completely & filter validation works
    const apiCheck = await pageA.evaluate(async (id) => {
      const [evRes, badEvRes, qRes, whRes] = await Promise.all([
        fetch(`/api/instadm/events?connectionId=${encodeURIComponent(id)}`),
        fetch(`/api/instadm/events?status=bogus`),
        fetch(`/api/instadm/queue/status`),
        fetch(`/api/instagram/accounts/${encodeURIComponent(id)}/webhook-status`),
      ]);
      const evJson = await evRes.json();
      const firstId = evJson?.events?.[0]?.id;
      const detailRes = firstId ? await fetch(`/api/instadm/events/${firstId}`) : null;
      const detailJson = detailRes ? await detailRes.json() : null;
      return {
        evStatus: evRes.status,
        badEvStatus: badEvRes.status,
        qStatus: qRes.status,
        whStatus: whRes.status,
        firstHasRawPayload: evJson?.events?.[0] ? "payload" in evJson.events[0] : false,
        detailStatus: detailRes?.status ?? 0,
        detailHasRawPayload: detailJson?.event ? "payload" in detailJson.event : false,
        pendingTotal: (await qRes.json())?.queueStatus?.inboundQueue?.pendingTotal ?? 0,
        firstEventId: firstId ?? null,
      };
    }, accId);

    assert.equal(apiCheck.evStatus, 200);
    assert.equal(apiCheck.badEvStatus, 400);
    assert.equal(apiCheck.qStatus, 200);
    assert.equal(apiCheck.whStatus, 200);
    assert.equal(apiCheck.detailStatus, 200);
    assert.equal(apiCheck.firstHasRawPayload, false, "Browser API must NEVER expose raw webhook payload");
    assert.equal(apiCheck.detailHasRawPayload, false, "Detail API must NEVER expose raw webhook payload");
    assert.ok(apiCheck.pendingTotal >= 3);

    console.log("4. Verify paused account handling, cross-tenant fail-closed isolation & purge cron...");
    const pausedSim = await pageA.evaluate(async (id) => {
      await fetch(`/api/instagram/accounts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPaused: true }),
      });
      const simRes = await fetch(`/api/instadm/sandbox/accounts/${id}/simulate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "message",
          username: "paused_fan",
          text: "Hello while paused",
        }),
      });
      const simJson = await simRes.json();
      await fetch(`/api/instagram/accounts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPaused: false }),
      });
      return { status: simRes.status, body: simJson };
    }, accId);
    assert.equal(pausedSim.status, 202);
    assert.equal(pausedSim.body.enqueued, false);
    assert.equal(pausedSim.body.status, "ignored");
    assert.equal(pausedSim.body.ignoreReason, "connection_inactive");

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await signInCreator(pageB, appUrl, `p5e2e-b-${stamp}@biolio.invalid`, password);
    const crossTenant = await pageB.evaluate(
      async ({ targetAccId, targetEvId }) => {
        const [r1, r2, r3] = await Promise.all([
          fetch(`/api/instagram/accounts/${targetAccId}/webhook-status`),
          fetch(`/api/instadm/events/${targetEvId}`),
          fetch(`/api/instadm/sandbox/accounts/${targetAccId}/simulate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ kind: "comment", username: "hack", text: "hack" }),
          }),
        ]);
        return [r1.status, r2.status, r3.status];
      },
      { targetAccId: accId, targetEvId: apiCheck.firstEventId }
    );
    for (const s of crossTenant) {
      assert.ok(s === 403 || s === 404, `Cross-tenant endpoint must reject cleanly (got ${s})`);
    }

    assert.ok(
      adminEmail && adminPassword,
      "BLOCKED_MISSING_ENV: E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD are required for Phase 5 admin queue verification (no silent skip)."
    );
    {
      const ctxAdmin = await browser.newContext();
      const pageAdmin = await ctxAdmin.newPage();
      await pageAdmin.goto(`${appUrl}/admin/login`, { waitUntil: "networkidle" });
      await pageAdmin.waitForSelector('input[type="email"]', { timeout: 30000 });
      await pageAdmin.fill('input[type="email"]', adminEmail);
      await pageAdmin.fill('input[type="password"]', adminPassword);
      await pageAdmin.click('button[type="submit"]');
      await pageAdmin.waitForURL(
        (u) => u.pathname !== "/admin/login" && (u.pathname === "/admin" || u.pathname.startsWith("/admin/")),
        { timeout: 30000 }
      );
      const adminQueueCheck = await pageAdmin.evaluate(async () => {
        const res = await fetch("/api/admin/instadm/queues");
        return { status: res.status, body: await res.json() };
      });
      assert.equal(adminQueueCheck.status, 200);
      assert.equal(adminQueueCheck.body.ok, true);
    }

    const purgeRes = await fetch(`${appUrl}/api/jobs/purge`, {
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    assert.equal(purgeRes.status, 200);
    const purgeJson = await purgeRes.json();
    assert.equal(purgeJson.ok, true);
    assert.ok(typeof purgeJson.purged?.purged_instadm_inbound_events === "number");

    console.log("ALL_INSTADM_PHASE5_E2E_PASSED");
  } finally {
    if (browser) await browser.close();
    if (createdWorkspaces.length > 0) {
      await adminDb.from("instadm_inbound_events").delete().in("workspace_id", createdWorkspaces);
      await adminDb.from("workspaces").delete().in("id", createdWorkspaces);
    }
    for (const uid of createdUsers) {
      await adminDb.auth.admin.deleteUser(uid);
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE5_E2E_FAILED:", err);
  process.exit(1);
});
