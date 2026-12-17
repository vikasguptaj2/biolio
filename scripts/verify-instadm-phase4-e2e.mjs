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

function createMetaSignedRequest(payloadObj, appSecret) {
  const encodedPayload = Buffer.from(JSON.stringify(payloadObj), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", appSecret)
    .update(encodedPayload, "utf8")
    .digest("base64url");
  return `${sig}.${encodedPayload}`;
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

async function provisionUserWithWorkspace(
  adminDb,
  supabaseUrl,
  anonKey,
  { email, password, fullName, handle, displayName }
) {
  const created = await adminDb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName },
  });
  assert.ok(created.data?.user?.id, created.error?.message || "createUser failed");
  const userId = created.data.user.id;
  await adminDb.from("user_profiles").upsert({
    id: userId,
    email,
    full_name: fullName,
    account_status: "active",
  });

  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: sessionData, error: signInErr } =
    await userClient.auth.signInWithPassword({ email, password });
  assert.ifError(signInErr);
  assert.ok(sessionData?.session?.access_token, "Sign-in session token missing");

  const authedDb = createClient(supabaseUrl, anonKey, {
    global: {
      headers: { Authorization: `Bearer ${sessionData.session.access_token}` },
    },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: provData, error: provErr } = await authedDb.rpc(
    "provision_bio_workspace",
    {
      p_handle: handle,
      p_display_name: displayName,
      p_creator_role: "Photographer",
      p_template_id: "sunday-studio",
    }
  );
  assert.ifError(provErr);
  const workspaceId = provData?.workspace_id;
  assert.ok(workspaceId, "provision_bio_workspace did not return workspace_id");
  return { userId, workspaceId };
}

async function signInCreatorPage(page, appUrl, email, password) {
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
  const cronSecret = process.env.E2E_CRON_SECRET || process.env.CRON_SECRET || "";
  const igAppSecret =
    process.env.E2E_INSTAGRAM_APP_SECRET || process.env.INSTAGRAM_APP_SECRET || "";
  assert.ok(cronSecret.length >= 16, "E2E_CRON_SECRET / CRON_SECRET required.");
  assert.ok(igAppSecret.length >= 8, "E2E_INSTAGRAM_APP_SECRET required.");

  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    checkAppUrl: appUrl,
  });

  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  await warmupRoutes(appUrl, [
    "/signin",
    "/dashboard",
    "/dashboard/automation/accounts",
    "/privacy/data-deletion",
    "/api/instagram/accounts",
    "/api/instadm/sandbox/accounts",
  ]);

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const emailA = `p4-a-${stamp}@e2e.biolio.local`;
  const emailB = `p4-b-${stamp}@e2e.biolio.local`;
  const emailM = `p4-m-${stamp}@e2e.biolio.local`;
  const passwordAll = `BiolioP4!${stamp}99`;
  const handleA = `p4a_${stamp}`.slice(0, 26);
  const handleB = `p4b_${stamp}`.slice(0, 26);
  const handleM = `p4m_${stamp}`.slice(0, 26);
  const sbxUser1 = `studio_one_${stamp.slice(0, 8)}`;
  const sbxUser2 = `studio_two_${stamp.slice(0, 8)}`;

  const createdUserIds = [];
  const createdWorkspaceIds = [];
  let deletionCodeForCleanup = null;
  let browser;

  try {
    console.log("0. Provision Owner A, Owner B, and Member M in local Supabase...");
    const provA = await provisionUserWithWorkspace(adminDb, supabaseUrl, anonKey, {
      email: emailA,
      password: passwordAll,
      fullName: "Phase4 Owner A",
      handle: handleA,
      displayName: "Phase 4 Studio A",
    });
    const provB = await provisionUserWithWorkspace(adminDb, supabaseUrl, anonKey, {
      email: emailB,
      password: passwordAll,
      fullName: "Phase4 Owner B",
      handle: handleB,
      displayName: "Phase 4 Studio B",
    });
    const provM = await provisionUserWithWorkspace(adminDb, supabaseUrl, anonKey, {
      email: emailM,
      password: passwordAll,
      fullName: "Phase4 Member M",
      handle: handleM,
      displayName: "Phase 4 Member M",
    });
    const userA = provA.userId;
    const userB = provB.userId;
    const userM = provM.userId;
    const wsIdA = provA.workspaceId;
    const wsIdB = provB.workspaceId;
    const wsIdM = provM.workspaceId;
    createdUserIds.push(userA, userB, userM);
    createdWorkspaceIds.push(wsIdA, wsIdB, wsIdM);

    const launchOpts = { headless: true };
    const cachedExe = findCachedChromiumExecutable();
    if (cachedExe) launchOpts.executablePath = cachedExe;
    browser = await chromium.launch(launchOpts);

    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const ctxM = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageM = await ctxM.newPage();
    for (const p of [pageA, pageB, pageM]) {
      p.setDefaultTimeout(45000);
      p.setDefaultNavigationTimeout(60000);
    }

    console.log("1. Owner A signs in, creates a Team Workspace & connects 2 Sandbox Instagram accounts...");
    await signInCreatorPage(pageA, appUrl, emailA, passwordAll);
    await signInCreatorPage(pageB, appUrl, emailB, passwordAll);
    await signInCreatorPage(pageM, appUrl, emailM, passwordAll);

    // Create a Team Workspace for Owner A so Member M can join cleanly alongside Owner A
    const createTeamRes = await pageA.evaluate(async () => {
      const res = await fetch("/api/instadm/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Phase4 Team Studio" }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(createTeamRes.status, 201, JSON.stringify(createTeamRes));
    const teamWsIdA = createTeamRes.body?.workspace?.id;
    assert.ok(teamWsIdA && teamWsIdA !== wsIdA, "Team workspace must differ from Bio workspace");
    createdWorkspaceIds.push(teamWsIdA);

    // Navigate Owner A to /dashboard/automation/accounts
    await pageA.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('[data-testid="instadm-operating-mode"]');
    const modeText = await pageA
      .locator('[data-testid="instadm-operating-mode"]')
      .textContent();
    assert.match(modeText || "", /Sandbox Simulator Mode/i);
    await pageA.waitForSelector('[data-testid="accounts-empty-state"]');

    // Connect 1st sandbox account
    await pageA.fill('[data-testid="sandbox-username-input"]', sbxUser1);
    await pageA.click('[data-testid="connect-sandbox-btn"]');
    await pageA.waitForSelector(
      `[data-testid="ig-account-card"][data-username="${sbxUser1}"]`,
      { timeout: 45000 }
    );

    // Connect 2nd sandbox account in the exact same workspace
    await pageA.fill('[data-testid="sandbox-username-input"]', sbxUser2);
    await pageA.click('[data-testid="connect-sandbox-btn"]');
    await pageA.waitForSelector(
      `[data-testid="ig-account-card"][data-username="${sbxUser2}"]`,
      { timeout: 45000 }
    );

    assert.equal(
      await pageA.locator('[data-testid="ig-account-card"]').count(),
      2,
      "Must render 2 connected Instagram accounts side-by-side in one workspace"
    );

    const acc1Card = pageA.locator(
      `[data-testid="ig-account-card"][data-username="${sbxUser1}"]`
    );
    const acc1Id = await acc1Card.getAttribute("data-account-id");
    assert.ok(acc1Id, "Account #1 ID missing");

    // Check DB AEAD ciphertext storage (never plaintext) via service-role RPC
    const { data: credRpc, error: credErr } = await adminDb.rpc(
      "instadm_get_instagram_credentials",
      { p_connection_id: acc1Id }
    );
    assert.ifError(credErr);
    assert.equal(credRpc?.found, true, "Encrypted credential record must exist");
    assert.match(
      credRpc?.credentials_ciphertext || "",
      /^v1\.[0-9a-f]{8}\./,
      "Credentials must use versioned AEAD v1 envelope"
    );
    assert.ok(!String(credRpc?.credentials_ciphertext || "").includes("sbx_ig_tok_"));

    console.log("2. Inspect Media Feed, Inbox reply, Diagnostics, and Sandbox Simulator...");
    await acc1Card.locator('[data-testid="select-account-btn"]').click();

    // Media tab -> 6 seeded SVG posts
    await pageA.click('[data-testid="tab-media"]');
    await pageA.waitForSelector('[data-testid="media-feed-item"]', { timeout: 45000 });
    assert.equal(await pageA.locator('[data-testid="media-feed-item"]').count(), 6);

    // Inbox tab -> seeded thread + live reply
    await pageA.click('[data-testid="tab-inbox"]');
    await pageA.waitForSelector('[data-testid="inbox-conversation-item"]', { timeout: 45000 });
    await pageA.waitForSelector('[data-testid="inbox-message-item"]', { timeout: 45000 });
    const msgBefore = await pageA.locator('[data-testid="inbox-message-item"]').count();
    await pageA.fill('[data-testid="inbox-reply-input"]', "Hello from Phase 4 E2E!");
    await pageA.click('[data-testid="inbox-reply-send"]');
    await pageA.waitForFunction(
      (prev) =>
        document.querySelectorAll('[data-testid="inbox-message-item"]').length > prev,
      msgBefore,
      { timeout: 45000 }
    );

    // Diagnostics tab
    await pageA.click('[data-testid="tab-diagnostics"]');
    await pageA.waitForSelector('[data-testid="diagnostics-report"]', { timeout: 45000 });
    const diagText = await pageA.locator('[data-testid="diagnostics-report"]').textContent();
    assert.match(diagText || "", /OK \(AEAD\)/);
    assert.match(diagText || "", /Reachable/);

    // Simulator -> comment event & windowclosed 24h DM restriction check
    await pageA.click('[data-testid="tab-simulator"]');
    await pageA.fill('[data-testid="sim-username-input"]', "curious_fan");
    await pageA.fill('[data-testid="sim-text-input"]', "LINK please!");
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('[data-testid="sim-result-banner"]', { timeout: 45000 });

    await pageA.click('button:has-text("Preset: 24h window closed")');
    await pageA.click('[data-testid="sim-submit-btn"]');
    await pageA.waitForSelector('[data-testid="sim-result-banner"]', { timeout: 45000 });
    await pageA.click('button:has-text("Open Inbox thread")');
    await pageA.waitForSelector('[data-testid="inbox-reply-input"]', { timeout: 45000 });
    await pageA.fill('[data-testid="inbox-reply-input"]', "Reply blocked test");
    await pageA.click('[data-testid="inbox-reply-send"]');
    await pageA.waitForSelector('[data-testid="inbox-error-banner"]', { timeout: 45000 });
    const inboxErr = await pageA.locator('[data-testid="inbox-error-banner"]').textContent();
    assert.match(inboxErr || "", /MESSAGING_WINDOW_CLOSED/);

    // Sandbox Activity Log tab
    await pageA.click('[data-testid="tab-sandbox_log"]');
    await pageA.waitForSelector('[data-testid="sandbox-log-row"]', { timeout: 45000 });
    assert.ok((await pageA.locator('[data-testid="sandbox-log-row"]').count()) >= 2);

    console.log("3. Verify Pause/Resume, Token Refresh, Resubscribe, and Sandbox OAuth single-use nonce...");
    await acc1Card.locator('[data-testid="toggle-pause-btn"]').click();
    await pageA.waitForSelector(
      `[data-testid="ig-account-card"][data-username="${sbxUser1}"]:has-text("Paused")`,
      { timeout: 45000 }
    );
    await acc1Card.locator('[data-testid="toggle-pause-btn"]').click();
    await pageA.waitForSelector(
      `[data-testid="ig-account-card"][data-username="${sbxUser1}"]:has-text("Status: connected")`,
      { timeout: 45000 }
    );

    await acc1Card.locator('[data-testid="refresh-token-btn"]').click();
    await pageA.waitForSelector(
      '[data-testid="accounts-feedback-banner"]:has-text("Token for @")',
      { timeout: 45000 }
    );

    await acc1Card.locator('[data-testid="resubscribe-webhook-btn"]').click();
    await pageA.waitForSelector(
      '[data-testid="accounts-feedback-banner"]:has-text("Webhook subscriptions verified")',
      { timeout: 45000 }
    );

    // Reject unsafe OAuth redirectTo paths fail-closed (no open redirect)
    const badRedirectRes = await pageA.evaluate(async (workspaceId) => {
      const res = await fetch("/api/instagram/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          redirectTo: "//evil.com/phish",
        }),
      });
      return { status: res.status, body: await res.json() };
    }, teamWsIdA);
    assert.equal(badRedirectRes.status, 400);
    assert.equal(badRedirectRes.body?.error?.code, "INVALID_REDIRECT_PATH");

    // Sandbox OAuth /api/instagram/connect -> cross-session mismatch check + rightful initiator completion + replay check
    const oauthStart = await pageA.evaluate(async (workspaceId) => {
      const res = await fetch("/api/instagram/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          redirectTo: "/dashboard/automation/accounts",
        }),
      });
      return { status: res.status, body: await res.json() };
    }, teamWsIdA);
    assert.equal(oauthStart.status, 200);
    assert.ok(oauthStart.body?.url, "OAuth connect must return authorization URL");
    const oauthCallbackUrl = oauthStart.body.url;

    // A second authenticated session for the EXACT SAME creator user must fail closed with OAUTH_SESSION_MISMATCH
    // without consuming the single-use nonce reserved for pageA's initiating session.
    const ctxA2 = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    try {
      const pageA2 = await ctxA2.newPage();
      await signInCreatorPage(pageA2, appUrl, emailA, passwordAll);
      await pageA2.goto(oauthCallbackUrl, { waitUntil: "networkidle" });
      await pageA2.waitForURL(
        (u) =>
          u.pathname === "/dashboard/automation/accounts" &&
          u.searchParams.get("oauth_error") === "OAUTH_SESSION_MISMATCH",
        { timeout: 45000 }
      );
    } finally {
      await ctxA2.close();
    }

    await pageA.goto(oauthCallbackUrl, { waitUntil: "networkidle" });
    await pageA.waitForURL(
      (u) => u.pathname === "/dashboard/automation/accounts" && u.searchParams.has("connected"),
      { timeout: 45000 }
    );
    assert.equal(
      await pageA.locator('[data-testid="ig-account-card"]').count(),
      3,
      "Sandbox OAuth callback must add 3rd connected account cleanly"
    );

    // Replaying exact callback URL must be rejected via single-use oauth_nonces
    await pageA.goto(oauthCallbackUrl, { waitUntil: "networkidle" });
    await pageA.waitForURL(
      (u) =>
        u.pathname === "/dashboard/automation/accounts" &&
        Boolean(u.searchParams.get("oauth_error")),
      { timeout: 45000 }
    );
    await pageA.waitForSelector('[data-testid="accounts-feedback-banner"]', { timeout: 45000 });

    console.log("4. Verify RBAC Member read-only UI/API & Cross-Tenant Owner B isolation...");
    const { error: memUpsertErr } = await adminDb
      .from("workspace_members")
      .upsert(
        {
          workspace_id: teamWsIdA,
          user_id: userM,
          role: "editor",
          status: "active",
        },
        { onConflict: "workspace_id,user_id" }
      );
    assert.ifError(memUpsertErr);

    const switchM = await pageM.evaluate(async (workspaceId) => {
      const res = await fetch("/api/instadm/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      return { status: res.status, ok: res.ok, body: await res.json() };
    }, teamWsIdA);
    assert.equal(switchM.status, 200, JSON.stringify(switchM));

    await pageM.goto(`${appUrl}/dashboard/automation/accounts`, { waitUntil: "networkidle" });
    await pageM.waitForSelector('[data-testid="member-readonly-notice"]', { timeout: 45000 });
    assert.equal(await pageM.locator('[data-testid="connect-sandbox-btn"]').count(), 0);
    assert.equal(await pageM.locator('[data-testid="toggle-pause-btn"]').count(), 0);
    assert.equal(await pageM.locator('[data-testid="disconnect-btn"]').count(), 0);
    assert.equal(await pageM.locator('[data-testid="inbox-reply-send"]').count(), 0);

    const memberPatch = await pageM.evaluate(async (id) => {
      const res = await fetch(`/api/instagram/accounts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPaused: true }),
      });
      return res.status;
    }, acc1Id);
    assert.equal(memberPatch, 403, "Member must receive 403 on account mutation");

    // Cross-tenant Owner B checks
    const crossTenantStatuses = await pageB.evaluate(async (id) => {
      const [diagRes, mediaRes, simRes, delRes] = await Promise.all([
        fetch(`/api/instagram/accounts/${id}/diagnostics`),
        fetch(`/api/instagram/accounts/${id}/media`),
        fetch(`/api/instadm/sandbox/accounts/${id}/simulate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "comment", username: "intruder", text: "hack" }),
        }),
        fetch(`/api/instagram/accounts/${id}`, { method: "DELETE" }),
      ]);
      return [diagRes.status, mediaRes.status, simRes.status, delRes.status];
    }, acc1Id);
    for (const status of crossTenantStatuses) {
      assert.ok(
        status === 403 || status === 404,
        `Cross-tenant request must fail closed (got ${status})`
      );
    }

    console.log("5. Verify Meta webhook handshake separation, signed_request compliance callbacks, /privacy/data-deletion, cron & Disconnect...");
    // Phase 5 decouples Meta GET verification from live automation pause:
    // wrong verify token must fail verification cleanly (403, or 500 if verify token is unset locally), never 409.
    const badVerifyRes = await fetch(`${appUrl}/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong_token_phase4_e2e&hub.challenge=123`);
    assert.ok(
      badVerifyRes.status === 403 || badVerifyRes.status === 500,
      `GET webhook verification must verify token (expected 403 or 500, got ${badVerifyRes.status})`
    );

    // Invalid signed_request fails closed with 400
    const badDeauth = await fetch(`${appUrl}/api/webhooks/instagram/deauthorize`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "signed_request=invalid.sig",
    });
    assert.equal(badDeauth.status, 400);

    // Valid signed_request on data-deletion creates receipt & /privacy/data-deletion?code= renders HTTP 200
    const signedDel = createMetaSignedRequest(
      { user_id: `meta_e2e_${stamp}`, issued_at: Math.floor(Date.now() / 1000), algorithm: "HMAC-SHA256" },
      igAppSecret
    );
    const delCallbackRes = await fetch(`${appUrl}/api/webhooks/instagram/data-deletion`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `signed_request=${encodeURIComponent(signedDel)}`,
    });
    assert.equal(delCallbackRes.status, 200);
    const delBody = await delCallbackRes.json();
    assert.ok(delBody.confirmation_code && delBody.url);
    deletionCodeForCleanup = delBody.confirmation_code;

    await pageB.goto(`${appUrl}/privacy/data-deletion?code=${encodeURIComponent(delBody.confirmation_code)}`, {
      waitUntil: "networkidle",
    });
    await pageB.waitForSelector(`text=${delBody.confirmation_code}`);

    // Scheduled token-refresh cron: unauthenticated -> 401; authenticated while pilot paused -> 409 fail-closed
    const unauthCronRes = await fetch(`${appUrl}/api/jobs/refresh-tokens`);
    assert.equal(unauthCronRes.status, 401);
    const cronRes = await fetch(`${appUrl}/api/jobs/refresh-tokens`, {
      headers: { Authorization: `Bearer ${cronSecret}` },
    });
    assert.equal(cronRes.status, 409);

    // Disconnect Account #1 from UI
    await acc1Card.locator('[data-testid="disconnect-btn"]').click();
    await acc1Card.locator('[data-testid="confirm-disconnect-btn"]').click();
    await pageA.waitForSelector(
      `[data-testid="ig-account-card"][data-username="${sbxUser1}"]`,
      { state: "detached", timeout: 45000 }
    );

    // BioLink creator workspace overview check (non-regression)
    const bioRes = await pageA.evaluate(async () => {
      const res = await fetch("/dashboard");
      return res.status;
    });
    assert.equal(bioRes, 200, "BioLink dashboard must remain healthy");

    console.log("ALL_INSTADM_PHASE4_E2E_CHECKS_PASSED");
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (deletionCodeForCleanup) {
      try {
        await adminDb
          .from("instadm_data_deletion_requests")
          .delete()
          .eq("confirmation_code", deletionCodeForCleanup);
      } catch {}
    }
    for (const uid of createdUserIds) {
      try {
        await adminDb
          .from("user_profiles")
          .update({ primary_bio_workspace_id: null, active_instadm_workspace_id: null })
          .eq("id", uid);
      } catch {}
    }
    for (const wsId of createdWorkspaceIds) {
      try {
        await adminDb.from("instadm_inbound_events").delete().eq("workspace_id", wsId);
      } catch {}
      try {
        await adminDb.from("instadm_sandbox_messages").delete().eq("workspace_id", wsId);
      } catch {}
      try {
        await adminDb.from("instadm_media_cache").delete().eq("workspace_id", wsId);
      } catch {}
      try {
        await adminDb.from("instagram_connections").delete().eq("workspace_id", wsId);
      } catch {}
      try {
        await adminDb.from("bio_profiles").delete().eq("workspace_id", wsId);
      } catch {}
      try {
        await adminDb.from("workspace_members").delete().eq("workspace_id", wsId);
      } catch {}
      try {
        await adminDb.from("workspaces").delete().eq("id", wsId);
      } catch {}
    }
    for (const uid of createdUserIds) {
      try {
        await adminDb.from("user_profiles").delete().eq("id", uid);
      } catch {}
      try {
        await adminDb.auth.admin.deleteUser(uid);
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE4_E2E_FAILED:", err);
  process.exit(1);
});
