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
    if (!res.error && res.data?.user?.id) return res.data.user;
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
      await sleep(600);
    }
  }
}

async function run() {
  const { chromium } = loadPlaywright();
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const cronSecret = (process.env.E2E_CRON_SECRET || process.env.CRON_SECRET || "").trim();
  const adminEmail = process.env.E2E_ADMIN_EMAIL || "";
  const adminPassword = process.env.E2E_ADMIN_PASSWORD || "";

  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    checkAppUrl: appUrl,
  });

  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  await warmupRoutes(appUrl, [
    "/signin",
    "/dashboard/automation",
    "/dashboard/automation/accounts",
    "/dashboard/automation/automations/new",
    "/dashboard/automation/activity",
    "/admin/login",
  ]);

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  const password = `BiolioP7E2e!${crypto.randomBytes(6).toString("hex")}`;
  const createdUsers = [];
  const createdWorkspaces = [];

  let browser;
  try {
    console.log("0. Provision Owner A, Member M (editor), and Owner B...");
    const ownerA = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p7e2e-a-${stamp}@biolio.invalid`,
      password,
      handle: `p7ea${stamp.slice(0, 12)}`,
      displayName: "Phase7 Owner A",
    });
    const memberM = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p7e2e-m-${stamp}@biolio.invalid`,
      password,
      handle: `p7em${stamp.slice(0, 12)}`,
      displayName: "Phase7 Member M",
    });
    const ownerB = await provisionCreator(adminDb, supabaseUrl, anonKey, {
      email: `p7e2e-b-${stamp}@biolio.invalid`,
      password,
      handle: `p7eb${stamp.slice(0, 12)}`,
      displayName: "Phase7 Owner B",
    });
    createdUsers.push(ownerA.userId, memberM.userId, ownerB.userId);
    createdWorkspaces.push(ownerA.workspaceId, memberM.workspaceId, ownerB.workspaceId);

    const execPath = findCachedChromiumExecutable();
    browser = await chromium.launch({ headless: true, executablePath: execPath });
    const ctxA = await browser.newContext();
    const pageA = await ctxA.newPage();
    await signInCreator(pageA, appUrl, `p7e2e-a-${stamp}@biolio.invalid`, password);

    console.log("1. Connect Sandbox account & create gated COMMENT automation with public reply + tracked link...");
    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="sandbox-username-input"]', { timeout: 30000 });
    await pageA.fill('[data-testid="sandbox-username-input"]', `p7_creator_${stamp}`);
    await pageA.click('[data-testid="connect-sandbox-btn"]');
    await pageA.waitForSelector('[data-testid="ig-account-card"]', { timeout: 30000 });
    const accId = await pageA.getAttribute('[data-testid="ig-account-card"]', "data-account-id");
    assert.ok(accId);

    await pageA.goto(`${appUrl}/dashboard/automation/automations/new`, { waitUntil: "networkidle" });
    await pageA.waitForSelector("#auto-name", { timeout: 30000 });
    await pageA.fill("#auto-name", "Phase 7 Reliable Pack");
    await pageA.selectOption("#auto-channel", accId);
    await pageA.click('button:has-text("Comment on Post / Reel / Ad")');
    await pageA.click('button:has-text("Any post")');
    await pageA.fill('input[placeholder*="Add keyword"]', "reliable");
    await pageA.click('button:text-is("Add")');
    await pageA.waitForSelector('span:has-text("reliable")', { timeout: 10000 });

    const pubSec = pageA.locator('section:has-text("4. Public comment reply variants")');
    await pubSec.locator('input[type="checkbox"]').check();
    await pubSec.locator('input[type="text"]').first().fill("Sent cleanly @{username}!");

    await pageA.fill("#dm-message-text", "Here is your Phase 7 guide, {username}!");
    await pageA.click('button:has-text("Add link button")');
    await pageA.fill('input[placeholder="Button label (max 20)"]', "Read Guide");
    await pageA.fill('input[placeholder="https://biolio.site/guide"]', "https://example.com/p7-guide");

    await pageA.click('button:has-text("Save & activate")');
    await pageA.waitForURL(/\/dashboard\/automation\/automations\/[0-9a-f-]{36}$/, {
      timeout: 30000,
    });
    const ruleId = new URL(pageA.url()).pathname.split("/").pop();
    assert.ok(ruleId);
    await pageA.waitForSelector('[data-testid="tracked-link-0"]', { timeout: 20000 });
    const trackedSlug = await pageA.getAttribute('[data-testid="tracked-link-0"]', "data-slug");
    assert.ok(trackedSlug);

    console.log("2. Verify /api/jobs/instadm-worker security + live pause lock + sandbox execution + /api/jobs/drain 501/409...");
    const unauthWorker = await fetch(`${appUrl}/api/jobs/instadm-worker`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetMode: "sandbox" }),
    });
    assert.equal(unauthWorker.status, 401);

    if (cronSecret) {
      const liveBlocked = await fetch(`${appUrl}/api/jobs/instadm-worker`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-cron-secret": cronSecret,
        },
        body: JSON.stringify({ targetMode: "live" }),
      });
      assert.equal(liveBlocked.status, 409, "Live worker endpoint must remain fail-closed paused");

      const drainCheck = await fetch(`${appUrl}/api/jobs/drain`, {
        method: "POST",
        headers: { "x-cron-secret": cronSecret },
      });
      assert.ok(drainCheck.status === 409 || drainCheck.status === 501);
    }

    // Trigger sandbox event in Simulator -> process via /api/jobs/instadm-worker or Sandbox Runner
    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="tab-simulator"]', { timeout: 20000 });
    await pageA.click('[data-testid="tab-simulator"]');
    await pageA.fill('[data-testid="sim-username-input"]', "p7_fan_one");
    await pageA.fill('[data-testid="sim-text-input"]', "reliable please!");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('text=p7_fan_one', { timeout: 20000 });

    if (cronSecret) {
      for (let i = 0; i < 3; i += 1) {
        const wRes = await fetch(`${appUrl}/api/jobs/instadm-worker`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-cron-secret": cronSecret,
          },
          body: JSON.stringify({ targetMode: "sandbox", batchSize: 10 }),
        });
        assert.equal(wRes.status, 200);
        await sleep(200);
      }
    } else {
      await pageA.click('[data-testid="sim-run-workers-btn"]');
      await pageA.waitForFunction(
        () => /Processed\s+\d+\s+inbound/.test(document.body.textContent || ""),
        null,
        { timeout: 25000 }
      );
    }

    console.log("3. Verify human vs bot tracked clicks + Phase 7 Activity Inspector timelines...");
    // Extract the signed /l/<slug>?r=... button URL delivered to @p7_fan_one in Sandbox DMs
    const sbxMsgsRes = await pageA.evaluate(
      async ({ id, wsId }) => {
        const res = await fetch(
          `/api/instadm/sandbox/accounts/${encodeURIComponent(id)}/messages?workspaceId=${encodeURIComponent(wsId)}`
        );
        return { status: res.status, body: await res.json() };
      },
      { id: accId, wsId: ownerA.workspaceId }
    );
    assert.equal(sbxMsgsRes.status, 200);
    const fanDmWithUrl = (sbxMsgsRes.body.messages || []).find(
      (m) =>
        m.direction === "outbound" &&
        m.recipient_username === "p7_fan_one" &&
        Array.isArray(m.buttons) &&
        m.buttons.some((b) => typeof b.url === "string" && b.url.includes(`/l/${trackedSlug}`))
    );
    assert.ok(
      fanDmWithUrl,
      `Expected outbound Sandbox DM to @p7_fan_one with /l/${trackedSlug}. Messages: ${JSON.stringify((sbxMsgsRes.body.messages || []).slice(0, 6))}`
    );
    const signedButtonUrl = fanDmWithUrl.buttons.find(
      (b) => typeof b.url === "string" && b.url.includes(`/l/${trackedSlug}`)
    ).url;

    // Human click vs crawler bot click against the delivered signed URL
    const humanClick = await fetch(signedButtonUrl, {
      redirect: "manual",
      headers: { "User-Agent": "Mozilla/5.0 InstagramCreatorBrowser" },
    });
    assert.equal(humanClick.status, 302);
    assert.equal(humanClick.headers.get("location"), "https://example.com/p7-guide");
    assert.equal(humanClick.headers.get("referrer-policy"), "no-referrer");
    assert.equal(humanClick.headers.get("cache-control"), "private, no-store");

    const botClick = await fetch(signedButtonUrl, {
      redirect: "manual",
      headers: { "User-Agent": "facebookexternalhit/1.1" },
    });
    assert.equal(botClick.status, 302);

    await pageA.goto(`${appUrl}/dashboard/automation/activity`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="activity-delivery-row"]', { timeout: 30000 });
    const fanRow = pageA.locator('[data-testid="activity-delivery-row"]:has-text("@p7_fan_one")').first();
    await fanRow.waitFor({ timeout: 20000 });
    const fanDeliveryId = await fanRow.getAttribute("data-delivery-id");
    assert.ok(fanDeliveryId);

    await pageA.click(`[data-testid="activity-inspect-${fanDeliveryId}"]`);
    await pageA.waitForSelector('[data-testid="activity-detail-panel"]', { timeout: 15000 });
    await pageA.waitForSelector('[data-testid="activity-send-attempts"]', { timeout: 15000 });
    await pageA.waitForSelector('[data-testid="activity-version-links"]', { timeout: 15000 });
    const detailText = await pageA.textContent('[data-testid="activity-detail-panel"]');
    assert.ok(detailText.includes("provider_accepted"), `Expected provider_accepted send attempt, got: ${detailText}`);
    assert.ok(detailText.includes(`/l/${trackedSlug}`), `Expected versioned link /l/${trackedSlug}, got: ${detailText}`);
    assert.ok(detailText.includes("1 human / 2 total clicks"), `Expected 1 human / 2 total clicks in detail, got: ${detailText}`);

    console.log("4. Seed an OUTCOME_UNKNOWN attempt & reconcile via browser UI inline panel...");
    const [{ data: ruleRow }, { data: connRow }] = await Promise.all([
      adminDb
        .from("automation_rules")
        .select("current_version_id")
        .eq("id", ruleId)
        .single(),
      adminDb
        .from("instagram_connections")
        .select("ig_user_id")
        .eq("id", accId)
        .single(),
    ]);
    const evRes = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: accId,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "comment",
      p_external_account_id: connRow.ig_user_id,
      p_external_event_id: `unk_ui_${stamp}`,
      p_dedup_key: `instagram:sandbox:${accId}:comment:unk_ui_${stamp}`,
      p_payload: { text: "reliable unknown" },
      p_payload_summary: { kind: "comment", preview: "reliable unknown" },
      p_signature_verified: true,
      p_enqueue_job: false,
    });
    assert.ifError(evRes.error);
    assert.ok(evRes.data?.inbound_event_id, `Expected inbound_event_id, got: ${JSON.stringify(evRes.data)}`);

    const tcRes = await adminDb.rpc("instadm_touch_contact", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: accId,
      p_external_user_id: `unk_ui_fan_${stamp}`,
      p_username: "unknown_fan",
      p_interaction_type: "comment",
    });
    assert.ifError(tcRes.error);
    assert.ok(tcRes.data?.contact?.id, `Expected contact id, got: ${JSON.stringify(tcRes.data)}`);

    const unkPlan = await adminDb.rpc("instadm_plan_delivery_with_actions", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: accId,
      p_rule_id: ruleId,
      p_rule_version_id: ruleRow.current_version_id,
      p_inbound_event_id: evRes.data.inbound_event_id,
      p_contact_id: tcRes.data.contact.id,
      p_contact_external_id: `unk_ui_fan_${stamp}`,
      p_trigger_kind: "comment",
      p_external_event_id: `unk_ui_${stamp}`,
      p_dedup_key: `sandbox:${ruleId}:comment:unk_ui_${stamp}`,
      p_once_per_contact: false,
      p_matched_keyword: "reliable",
      p_trigger_text: "reliable unknown",
      p_primary_action_kind: "content_dm",
      p_primary_step_tag: "content",
      p_primary_payload: { text: "Unconfirmed message" },
      p_has_gate: false,
    });
    assert.ifError(unkPlan.error);
    const unkDelId = unkPlan.data?.delivery_id;
    assert.ok(unkDelId, `Expected unk delivery_id, got: ${JSON.stringify(unkPlan.data)}`);

    const unkWorker = `p7-e2e-unk-${stamp}`;
    const unkClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v4", {
      p_worker_id: unkWorker,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(unkClaim.error);
    const unkJob = (unkClaim.data || []).find((j) => j.delivery_id === unkDelId);
    assert.ok(unkJob, "Expected claimed outbound job for OUTCOME_UNKNOWN test");

    const unkResv = await adminDb.rpc("instadm_reserve_outbound_dispatch", {
      p_job_id: unkJob.id,
      p_worker_id: unkWorker,
      p_lease_token: unkJob.lease_token,
      p_fence_token: unkJob.fence_token,
      p_action_kind: "content_dm",
      p_step_tag: "content",
      p_action_payload: { text: "Unconfirmed message" },
      p_require_rate_slot: false,
    });
    assert.ifError(unkResv.error);
    assert.equal(unkResv.data?.reserved, true, `Expected reserved=true, got: ${JSON.stringify(unkResv.data)}`);

    const unkStart = await adminDb.rpc("instadm_mark_dispatch_started", {
      p_attempt_id: unkResv.data.attempt_id,
      p_worker_id: unkWorker,
      p_lease_token: unkJob.lease_token,
      p_fence_token: unkJob.fence_token,
    });
    assert.ifError(unkStart.error);

    const unkOutcome = await adminDb.rpc("instadm_record_dispatch_outcome", {
      p_attempt_id: unkResv.data.attempt_id,
      p_worker_id: unkWorker,
      p_lease_token: unkJob.lease_token,
      p_fence_token: unkJob.fence_token,
      p_provider_outcome: "outcome_unknown",
      p_http_status: 504,
      p_error_code: "META_GATEWAY_TIMEOUT",
      p_error_message: "Upstream gateway timeout after write",
    });
    assert.ifError(unkOutcome.error);

    await pageA.reload({ waitUntil: "networkidle" });
    await pageA.waitForSelector(`[data-delivery-id="${unkDelId}"]`, { timeout: 20000 });
    await pageA.waitForSelector(`[data-testid="activity-inspect-${unkDelId}"]:not([disabled])`, { timeout: 15000 });
    await pageA.click(`[data-testid="activity-inspect-${unkDelId}"]`);
    await pageA.waitForSelector(`[data-testid="reconcile-evidence-ref-${unkResv.data.attempt_id}"]`, {
      timeout: 15000,
    });
    await pageA.fill(
      `[data-testid="reconcile-evidence-ref-${unkResv.data.attempt_id}"]`,
      `mid.sbx_verified_${stamp}`
    );
    await pageA.waitForSelector(`[data-testid="reconcile-accept-${unkResv.data.attempt_id}"]:not([disabled])`, {
      timeout: 15000,
    });
    await pageA.click(`[data-testid="reconcile-accept-${unkResv.data.attempt_id}"]`);
    await pageA.waitForSelector('[data-testid="activity-recovery-audit"]', { timeout: 20000 });
    const reconciledRowText = await pageA.textContent(`[data-delivery-id="${unkDelId}"]`);
    assert.ok(reconciledRowText.includes("SENT"), `Expected reconciled row to display SENT, got: ${reconciledRowText}`);

    console.log("5. Verify Admin queues API diagnostics & RBAC/cross-tenant isolation on recovery endpoint...");
    if (adminEmail && adminPassword) {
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

      const qHealth = await adminPage.evaluate(async (targetJobId) => {
        const gRes = await fetch("/api/admin/instadm/queues");
        const rRes = await fetch("/api/admin/instadm/queues", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "replay_unsent_dead_letter",
            jobId: targetJobId,
            reason: "Must reject non-dead-letter / accepted job",
          }),
        });
        return { getStatus: gRes.status, getBody: await gRes.json(), postStatus: rRes.status };
      }, unkJob.id);
      assert.equal(qHealth.getStatus, 200);
      assert.ok(qHealth.getBody?.outboundDiagnostics);
      assert.equal(qHealth.postStatus, 409);
      await adminCtx.close();
    }

    // Editor Member M & Cross-tenant Owner B must be blocked from POST /api/instadm/activity/[id]
    const memRes = await adminDb.from("workspace_members").upsert(
      {
        workspace_id: ownerA.workspaceId,
        user_id: memberM.userId,
        role: "editor",
        status: "active",
      },
      { onConflict: "workspace_id,user_id" }
    );
    assert.ifError(memRes.error);
    const ctxM = await browser.newContext();
    const pageM = await ctxM.newPage();
    await signInCreator(pageM, appUrl, `p7e2e-m-${stamp}@biolio.invalid`, password);
    const editorDenied = await pageM.evaluate(
      async ({ wsId, delId, actId }) => {
        const r = await fetch(`/api/instadm/activity/${encodeURIComponent(delId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: wsId,
            action: "cancel_unsent",
            actionId: actId,
          }),
        });
        return r.status;
      },
      { wsId: ownerA.workspaceId, delId: fanDeliveryId, actId: unkJob.action_id || fanDeliveryId }
    );
    assert.equal(editorDenied, 403);

    const ctxB = await browser.newContext();
    const pageB = await ctxB.newPage();
    await signInCreator(pageB, appUrl, `p7e2e-b-${stamp}@biolio.invalid`, password);
    const crossDenied = await pageB.evaluate(
      async ({ delId }) => {
        const r = await fetch(`/api/instadm/activity/${encodeURIComponent(delId)}`);
        return r.status;
      },
      { delId: fanDeliveryId }
    );
    assert.ok(crossDenied === 403 || crossDenied === 404);

    console.log("ALL_INSTADM_PHASE7_E2E_PASSED");
  } finally {
    if (browser) await browser.close();
    if (createdWorkspaces.length > 0) {
      const delRes1 = await adminDb.from("instadm_deliveries").delete().in("workspace_id", createdWorkspaces);
      if (delRes1.error) console.error("Phase 7 E2E delivery cleanup error:", delRes1.error.message);
      const delRes2 = await adminDb.from("instadm_inbound_events").delete().in("workspace_id", createdWorkspaces);
      if (delRes2.error) console.error("Phase 7 E2E inbound cleanup error:", delRes2.error.message);
      const delRes3 = await adminDb.from("workspaces").delete().in("id", createdWorkspaces);
      if (delRes3.error) console.error("Phase 7 E2E workspace cleanup error:", delRes3.error.message);
    }
    for (const uid of createdUsers) {
      await adminDb.auth.admin.deleteUser(uid).catch(() => {});
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE7_E2E_FAILED:", err);
  process.exitCode = 1;
});
