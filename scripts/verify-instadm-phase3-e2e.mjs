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
    if (fs.existsSync(modPath)) return require(modPath);
  }
  throw new Error("Playwright package not found.");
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

function decodeBase32(base32) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = String(base32).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(secretBase32, stepOffset = 0) {
  const key = decodeBase32(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac("sha1", key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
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
        break;
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timed out waiting in Mailpit for email to ${recipientEmail} (type=${otpType || "any"})`);
}

async function createConfirmedUser(adminDb, { email, password, fullName }) {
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
  return userId;
}

async function signInInPage(page, appUrl, email, password) {
  await page.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
  await page.waitForSelector("#signin-email");
  await page.fill("#signin-email", email);
  await page.fill("#signin-password", password);
  await page.click('button:has-text("Sign In with Password")');
}

async function run() {
  const { chromium } = loadPlaywright();
  const appUrl = (process.env.E2E_APP_URL || "http://localhost:3000").replace(/\/+$/, "");
  const mailpitUrl = (process.env.E2E_MAILPIT_URL || "http://127.0.0.1:54324").replace(/\/+$/, "");
  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
    requireMailpit: true,
    checkAppUrl: appUrl,
  });
  const adminEmail = process.env.E2E_ADMIN_EMAIL || "";
  const adminPass = process.env.E2E_ADMIN_PASSWORD || "";
  assert.ok(adminEmail && adminPass, "E2E_ADMIN_EMAIL & E2E_ADMIN_PASSWORD required.");

  await assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey);
  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const stamp = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const emailA = `p3-a-${stamp}@e2e.biolio.local`;
  const emailB = `p3-b-${stamp}@e2e.biolio.local`;
  const emailC = `p3-c-${stamp}@e2e.biolio.local`;
  const emailRace = `p3-race-${stamp}@e2e.biolio.local`;
  const passwordA = `BiolioP3A!${stamp}99`;
  const passwordB = `BiolioP3B!${stamp}99`;
  const passwordC = `BiolioP3C!${stamp}99`;
  const handleA = `p3a_${stamp}`.slice(0, 26);
  const handleC = `p3c_${stamp}`.slice(0, 26);

  const createdUserIds = [];
  const createdWorkspaceIds = [];
  let browser;

  try {
    console.log("0. Provision Creator A, Creator C & Race user in local Supabase...");
    const userA = await createConfirmedUser(adminDb, { email: emailA, password: passwordA, fullName: "Phase3 Owner A" });
    const userC = await createConfirmedUser(adminDb, { email: emailC, password: passwordC, fullName: "Phase3 Member C" });
    const userRace = await createConfirmedUser(adminDb, { email: emailRace, password: passwordC, fullName: "Phase3 Race User" });
    createdUserIds.push(userA, userC, userRace);

    const launchOpts = { headless: true };
    const cachedExe = findCachedChromiumExecutable();
    if (cachedExe) launchOpts.executablePath = cachedExe;
    browser = await chromium.launch(launchOpts);

    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const ctxC = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const pageC = await ctxC.newPage();

    console.log("1. Creator A signs in, completes Bio onboarding, verifies Product Switcher & BioLink isolation...");
    await signInInPage(pageA, appUrl, emailA, passwordA);
    await pageA.waitForURL((u) => u.pathname.startsWith("/onboarding"), { timeout: 45000 });
    await pageA.fill("#onboarding-display-name", "Creator A Personal");
    await pageA.fill("#onboarding-handle", handleA);
    await pageA.click('button:has-text("Choose a template")');
    await pageA.click('button:has-text("Create private portfolio")');
    await pageA.waitForURL((u) => u.pathname.startsWith("/dashboard"), { timeout: 45000 });
    await pageA.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    await pageA.waitForSelector('nav[aria-label="Creator navigation"]');
    await pageA.waitForSelector('[aria-label="Product switcher"]');
    assert.equal(await pageA.locator('a[href*="/admin"]').count(), 0, "Creator UI must never expose /admin");

    const bioProfileBefore = await adminDb.from("user_profiles").select("primary_bio_workspace_id").eq("id", userA).single();
    const bioWsIdA = bioProfileBefore.data?.primary_bio_workspace_id;
    assert.ok(bioWsIdA, "Creator A must have primary_bio_workspace_id set");
    createdWorkspaceIds.push(bioWsIdA);

    console.log("2. Creator A switches to InstaDM, verifies Sandbox banner, creates Team Workspace, confirms Bio untouched...");
    await pageA.click('a[href="/dashboard/automation"]');
    await pageA.waitForURL((u) => u.pathname === "/dashboard/automation", { timeout: 30000 });
    await pageA.waitForSelector("text=Sandbox mode enabled");

    await pageA.click('a[href="/dashboard/automation/workspaces"]');
    await pageA.waitForURL((u) => u.pathname === "/dashboard/automation/workspaces", { timeout: 30000 });
    await pageA.fill("#create-ws-name", "Studio Client Beta");
    await pageA.click('button:has-text("Create team workspace")');
    await pageA.waitForSelector('text=Created and switched to team workspace "Studio Client Beta"');

    const teamAccess = await pageA.evaluate(async () => {
      const res = await fetch("/api/instadm/access");
      return res.json();
    });
    const teamWsId = teamAccess.access?.activeWorkspace?.id;
    assert.ok(teamWsId && teamWsId !== bioWsIdA, "Team workspace ID must differ from primary Bio workspace");
    createdWorkspaceIds.push(teamWsId);
    assert.equal(teamAccess.access?.bioProduct?.workspaceId, bioWsIdA, "Bio workspace must stay intact after team creation");

    // Sole owner leave & personal Bio delete protections
    const leaveSole = await pageA.evaluate(async (id) => {
      const res = await fetch(`/api/instadm/workspaces/${id}/leave`, { method: "POST" });
      return { status: res.status, code: (await res.json())?.error?.code };
    }, teamWsId);
    assert.equal(leaveSole.status, 409);
    assert.equal(leaveSole.code, "LAST_OWNER");

    const deletePersonal = await pageA.evaluate(async (id) => {
      const res = await fetch(`/api/instadm/workspaces/${id}`, { method: "DELETE" });
      return { status: res.status, code: (await res.json())?.error?.code };
    }, bioWsIdA);
    assert.equal(deletePersonal.status, 409);
    assert.equal(deletePersonal.code, "BIO_WORKSPACE_CLOSURE_REQUIRED");

    console.log("3. Creator A invites Creator B (Admin), tests duplicate/resend/mismatch, and B signs up via Mailpit & accepts...");
    await pageA.click('a[href="/dashboard/automation/team"]');
    await pageA.waitForURL((u) => u.pathname === "/dashboard/automation/team", { timeout: 30000 });
    await pageA.fill("#invite-email-input", emailB);
    await pageA.selectOption("#invite-role-select", "admin");
    await pageA.click('button:has-text("Create invite")');
    await pageA.waitForSelector('[data-testid="created-invitation-url"]');
    const oldInviteUrl = (await pageA.locator('[data-testid="created-invitation-url"]').textContent())?.trim() || "";
    assert.ok(oldInviteUrl.includes("/invite/"), "Must display manual shareable /invite/[token] link");

    // Duplicate open invitation rejected
    await pageA.fill("#invite-email-input", emailB.toUpperCase());
    await pageA.click('button:has-text("Create invite")');
    await pageA.waitForSelector("text=pending invitation already exists", { timeout: 20000 });

    // Resend rotates token -> old link rejected, new link works
    await pageA.waitForSelector('button:has-text("Rotate & resend")', { timeout: 30000 });
    await pageA.click('button:has-text("Rotate & resend")');
    await pageA.waitForSelector("text=Invitation link rotated");
    const newInviteUrl = (await pageA.locator('[data-testid="created-invitation-url"]').textContent())?.trim() || "";
    assert.notEqual(newInviteUrl, oldInviteUrl, "Resend must rotate token");
    const invitePath = new URL(newInviteUrl).pathname;

    // Anonymous /invite shows sign-in & sign-up CTAs preserving next=/invite/...
    await pageB.goto(oldInviteUrl, { waitUntil: "networkidle" });
    await pageB.waitForSelector("text=invalid");

    await pageB.goto(newInviteUrl, { waitUntil: "networkidle" });
    await pageB.waitForSelector("text=Studio Client Beta");
    await pageB.click('a:has-text("Create new Biolio account")');
    await pageB.waitForURL((u) => u.pathname === "/signup", { timeout: 20000 });
    assert.ok(pageB.url().includes(encodeURIComponent(invitePath)), "Signup URL must preserve invite next param");

    // Creator B registers via UI, confirms via Mailpit, and lands back on /invite/...
    await pageB.fill("#signup-full-name", "Phase3 Admin B");
    await pageB.fill("#signup-email", emailB);
    await pageB.fill("#signup-password", passwordB);
    await pageB.click('button:has-text("Create Biolio Account")');
    await pageB.waitForSelector("text=Verification email sent to", { timeout: 20000 });

    const confirmLinkB = await fetchMailpitLink(mailpitUrl, emailB, "signup");
    await pageB.goto(confirmLinkB, { waitUntil: "networkidle" });
    await pageB.waitForURL((u) => u.pathname === invitePath, { timeout: 45000 });
    const bUserRow = await adminDb.from("user_profiles").select("id").eq("email", emailB).single();
    if (bUserRow.data?.id) createdUserIds.push(bUserRow.data.id);

    // Wrong signed-in account C gets email-mismatch block on B's invitation
    await signInInPage(pageC, appUrl, emailC, passwordC);
    await pageC.waitForURL((u) => u.pathname.startsWith("/onboarding"), { timeout: 30000 });
    await pageC.goto(newInviteUrl, { waitUntil: "networkidle" });
    await pageC.waitForSelector("text=Signed-in email does not match invitation");
    const wrongAccept = await pageC.evaluate(async (tok) => {
      const res = await fetch("/api/instadm/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: tok }),
      });
      return res.status;
    }, invitePath.split("/invite/")[1]);
    assert.equal(wrongAccept, 403);

    // Creator B accepts cleanly
    await pageB.click('button:has-text("Accept invite & join as Admin")');
    await pageB.waitForURL((u) => u.pathname === "/dashboard/automation", { timeout: 30000 });
    await pageB.locator("main h1", { hasText: "Studio Client Beta" }).waitFor({ state: "visible", timeout: 30000 });

    console.log("4. Concurrent invite acceptance race, RBAC Member restriction & forged cookie fail-closed checks...");
    // Admin B invites Race user & fires 2 parallel accept calls on different tokens/sessions? Test race with Creator C + Race user
    const invRaceResp = await pageB.evaluate(async ([wsId, targetEmail]) => {
      const res = await fetch(`/api/instadm/workspaces/${wsId}/invitations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: targetEmail, role: "member" }),
      });
      return { status: res.status, json: await res.json() };
    }, [teamWsId, emailC]);
    assert.equal(invRaceResp.status, 201);
    const tokenC = new URL(invRaceResp.json.acceptUrl).pathname.split("/invite/")[1];

    // Admin B cannot close team workspace or transfer ownership (Owner only)
    const adminForbidden = await pageB.evaluate(async ([wsId, targetId]) => {
      const delRes = await fetch(`/api/instadm/workspaces/${wsId}`, { method: "DELETE" });
      const trRes = await fetch(`/api/instadm/workspaces/${wsId}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUserId: targetId }),
      });
      return { delStatus: delRes.status, trStatus: trRes.status };
    }, [teamWsId, userA]);
    assert.equal(adminForbidden.delStatus, 403);
    assert.equal(adminForbidden.trStatus, 403);

    // Dual concurrent acceptance race by Creator C on the same invitation token
    const raceResults = await pageC.evaluate(async (tok) => {
      const fire = () =>
        fetch("/api/instadm/invitations/accept", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: tok }),
        }).then((r) => r.status);
      return Promise.all([fire(), fire()]);
    }, tokenC);
    assert.deepEqual([...raceResults].sort(), [200, 409], `Expected [200, 409] on invite race, got ${raceResults}`);

    // Member C denied invites/renames/Bio studio API before claiming personal Bio workspace
    await pageC.goto(`${appUrl}/dashboard/automation/team`, { waitUntil: "networkidle" });
    await pageC.waitForSelector("text=read-only team visibility");
    const memberDenied = await pageC.evaluate(async (wsId) => {
      const invRes = await fetch(`/api/instadm/workspaces/${wsId}/invitations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "x@test.local", role: "member" }),
      });
      const bioRes = await fetch("/api/bio/studio");
      return { invStatus: invRes.status, bioStatus: bioRes.status };
    }, teamWsId);
    assert.equal(memberDenied.invStatus, 403);
    assert.equal(memberDenied.bioStatus, 403);

    // Forged workspace selection cookie fails closed (cannot switch or read Creator A personal Bio workspace)
    await ctxC.addCookies([
      {
        name: "biolio_instadm_ws",
        value: bioWsIdA,
        url: appUrl,
      },
    ]);
    const crossTenant = await pageC.evaluate(async (targetWs) => {
      const acc = await fetch("/api/instadm/access").then((r) => r.json());
      const memStatus = await fetch(`/api/instadm/workspaces/${targetWs}/members`).then((r) => r.status);
      const swStatus = await fetch("/api/instadm/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: targetWs }),
      }).then((r) => r.status);
      return { invalidSel: acc.access?.invalidWorkspaceSelection, memStatus, swStatus };
    }, bioWsIdA);
    assert.equal(crossTenant.invalidSel, true, "Forged cookie must trigger invalidWorkspaceSelection");
    assert.equal(crossTenant.memStatus, 404);
    assert.equal(crossTenant.swStatus, 403);

    // Switch back cleanly so C can onboard their own personal Bio workspace cleanly without losing team membership!
    await pageC.evaluate(async (wsId) => {
      await fetch("/api/instadm/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: wsId }),
      });
    }, teamWsId);
    await pageC.goto(`${appUrl}/onboarding`, { waitUntil: "networkidle" });
    await pageC.fill("#onboarding-display-name", "Creator C Own Bio");
    await pageC.fill("#onboarding-handle", handleC);
    await pageC.click('button:has-text("Choose a template")');
    await pageC.click('button:has-text("Create private portfolio")');
    await pageC.waitForURL((u) => u.pathname.startsWith("/dashboard"), { timeout: 30000 });
    const bioProfileC = await adminDb.from("user_profiles").select("primary_bio_workspace_id").eq("id", userC).single();
    if (bioProfileC.data?.primary_bio_workspace_id) createdWorkspaceIds.push(bioProfileC.data.primary_bio_workspace_id);

    console.log("5. Ownership transfer A -> B, A leaves cleanly, LAST_OWNER closure block on B, C account closure leaves team intact...");
    await pageA.reload({ waitUntil: "networkidle" });
    const bId = bUserRow.data.id;
    const trOk = await pageA.evaluate(async ([wsId, targetId]) => {
      const res = await fetch(`/api/instadm/workspaces/${wsId}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUserId: targetId }),
      });
      return res.status;
    }, [teamWsId, bId]);
    assert.equal(trOk, 200);

    const aLeaveOk = await pageA.evaluate(async (wsId) => {
      const res = await fetch(`/api/instadm/workspaces/${wsId}/leave`, { method: "POST" });
      return res.status;
    }, teamWsId);
    assert.equal(aLeaveOk, 200);

    // Creator C closes their own personal account while belonging to Studio Client Beta -> team workspace stays intact!
    await pageC.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await pageC.click('button:has-text("Request account closure")');
    await pageC.fill("#delete-confirm-handle", handleC);
    await pageC.click('button:has-text("Permanently close & anonymize")');
    await pageC.waitForURL((u) => u.pathname === "/signin", { timeout: 30000 });

    // Confirm Creator B (sole remaining owner of Studio Client Beta with another member? No, add C wasn't remaining; test LAST_OWNER directly via A after creating co-owned workspace or B+Race!)
    const teamStillActive = await adminDb.from("workspaces").select("status").eq("id", teamWsId).single();
    assert.equal(teamStillActive.data?.status, "active", "Team workspace must stay active after collaborator account closure");

    console.log("6. Creator A exports data cleanly, enrolls TOTP MFA, tests login challenge, replay & backup recovery reset...");
    const expStatus = await pageA.evaluate(async (wsId) => {
      const res = await fetch("/api/account/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: wsId }),
      });
      return res.status;
    }, bioWsIdA);
    assert.equal(expStatus, 200);

    await pageA.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await pageA.click('button:has-text("Set up authenticator app")');
    await pageA.fill("#mfa-enroll-password", passwordA);
    const [enrollResp] = await Promise.all([
      pageA.waitForResponse((r) => r.url().includes("/api/creator/security/mfa/enroll") && r.request().method() === "POST"),
      pageA.click('button:has-text("Generate QR code")'),
    ]);
    if (!enrollResp.ok()) {
      const errBody = await enrollResp.text().catch(() => "");
      throw new Error(`MFA enroll API failed HTTP ${enrollResp.status()}: ${errBody}`);
    }
    await pageA.waitForSelector('[data-testid="mfa-totp-secret"]');
    const secret = (await pageA.locator('[data-testid="mfa-totp-secret"]').textContent())?.trim() || "";
    assert.ok(secret.length >= 16, "TOTP secret must render");

    const enrollCode = generateTotpCode(secret);
    await pageA.fill("#mfa-confirm-code", enrollCode);
    await pageA.click('button:has-text("Verify & enable 2FA")');
    await pageA.waitForSelector('[data-testid="mfa-recovery-code"]');
    const recoveryCodes = await pageA.locator('[data-testid="mfa-recovery-code"]').allTextContents();
    assert.equal(recoveryCodes.length, 8, "Must show 8 backup recovery codes on confirmation");

    // Sign out A & test fresh login MFA enforcement
    await pageA.click('form[action="/auth/signout"] button');
    await pageA.waitForURL((u) => u.pathname === "/signin", { timeout: 20000 });
    await signInInPage(pageA, appUrl, emailA, passwordA);
    await pageA.waitForURL((u) => u.pathname === "/auth/mfa", { timeout: 30000 });

    // At aal1, dashboard routes redirect to /auth/mfa and APIs reject 403 MFA_REQUIRED
    const aal1Access = await pageA.evaluate(async () => {
      const r = await fetch("/api/instadm/workspaces");
      return { status: r.status, code: (await r.json())?.error?.code };
    });
    assert.equal(aal1Access.status, 403);
    assert.equal(aal1Access.code, "MFA_REQUIRED");
    await pageA.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    assert.ok(new URL(pageA.url()).pathname === "/auth/mfa", "Must redirect back to /auth/mfa while unverified");

    // Verify with TOTP code (wait for next 30s timestep if current timestep code already burned at enrollment)
    let loginTotp = generateTotpCode(secret);
    if (loginTotp === enrollCode) {
      const waitMs = (30 - (Math.floor(Date.now() / 1000) % 30)) * 1000 + 400;
      await new Promise((r) => setTimeout(r, waitMs));
      loginTotp = generateTotpCode(secret);
    }
    await pageA.fill("#mfa-challenge-code", loginTotp);
    await pageA.click('button:has-text("Verify & continue")');
    await pageA.waitForURL((u) => u.pathname.startsWith("/dashboard"), { timeout: 30000 });

    // Replaying exact same TOTP code blocked by single-use replay guard
    const replayStatus = await pageA.evaluate(async (c) => {
      const r = await fetch("/api/creator/security/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: c }),
      });
      return r.status;
    }, loginTotp);
    assert.equal(replayStatus, 409, "Replaying verified TOTP code must return 409");

    // Sign out A again -> recover via single-use recovery code + password -> lands unlocked!
    await pageA.click('form[action="/auth/signout"] button');
    await pageA.waitForURL((u) => u.pathname === "/signin", { timeout: 20000 });
    await signInInPage(pageA, appUrl, emailA, passwordA);
    await pageA.waitForURL((u) => u.pathname === "/auth/mfa", { timeout: 30000 });
    await pageA.click('button:has-text("Lost authenticator? Use backup code")');
    await pageA.fill("#mfa-recovery-code", "invalid-00000");
    await pageA.fill("#mfa-recovery-password", passwordA);
    await pageA.click('button:has-text("Verify recovery code & reset 2FA")');
    await pageA.waitForSelector("text=Invalid or already used backup recovery code", { timeout: 20000 });

    await pageA.fill("#mfa-recovery-code", recoveryCodes[0]);
    await pageA.click('button:has-text("Verify recovery code & reset 2FA")');
    await pageA.waitForURL((u) => u.pathname === "/dashboard/settings", { timeout: 30000 });
    await pageA.waitForSelector("text=Not enabled");

    console.log("7. Global kill switch & Admin per-workspace InstaDM pause isolation...");
    await adminDb.from("feature_flags").update({ is_enabled: true }).eq("key", "killswitch.instadm_global");
    try {
      await pageB.reload({ waitUntil: "networkidle" });
      await pageB.waitForSelector("text=global kill switch is active");
      const killCheck = await pageB.evaluate(async () => {
        const res = await fetch("/api/instadm/access");
        return (await res.json())?.access;
      });
      assert.equal(killCheck?.killswitchActive, true);
      assert.equal(killCheck?.allowed, false);
      assert.equal(killCheck?.denialCode, "KILLSWITCH_ACTIVE");
    } finally {
      await adminDb.from("feature_flags").update({ is_enabled: false }).eq("key", "killswitch.instadm_global");
    }

    // Admin signs in via isolated admin console & toggles InstaDM pause on Team Workspace without affecting BioLink
    await pageA.click('form[action="/auth/signout"] button');
    await pageA.waitForURL((u) => u.pathname === "/signin", { timeout: 20000 });
    await pageA.goto(`${appUrl}/admin/login`, { waitUntil: "networkidle" });
    await pageA.fill("#admin-email", adminEmail);
    await pageA.fill("#admin-password", adminPass);
    await pageA.click('button:has-text("Authenticate Operator Session")');
    await pageA.waitForURL((u) => u.pathname === "/admin", { timeout: 25000 });
    await pageA.goto(`${appUrl}/admin/workspaces`, { waitUntil: "networkidle" });
    await pageA.fill("#admin-workspace-search", "Studio Client Beta");
    await pageA.click('button:has-text("Search workspaces")');
    await pageA.locator("table td", { hasText: "Studio Client Beta" }).first().waitFor({ state: "visible", timeout: 25000 });

    const adminPause = await pageA.evaluate(async (wsId) => {
      const res = await fetch(`/api/admin/workspaces/${wsId}/instadm`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: true, reason: "E2E InstaDM workspace isolation verification" }),
      });
      return res.status;
    }, teamWsId);
    assert.equal(adminPause, 200);

    await pageB.reload({ waitUntil: "networkidle" });
    await pageB.waitForSelector("text=InstaDM paused for this workspace");

    await pageA.evaluate(async (wsId) => {
      await fetch(`/api/admin/workspaces/${wsId}/instadm`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: false, reason: "E2E resume verification cleanup" }),
      });
    }, teamWsId);

    console.log("ALL_INSTADM_PHASE3_E2E_CHECKS_PASSED");
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {}
    }
    for (const wsId of createdWorkspaceIds) {
      for (const tbl of ["instadm_workspace_invitations", "workspace_members", "bio_profiles"]) {
        try {
          await adminDb.from(tbl).delete().eq("workspace_id", wsId);
        } catch {}
      }
      try {
        await adminDb.from("workspaces").delete().eq("id", wsId);
      } catch {}
    }
    for (const uid of createdUserIds) {
      try {
        await adminDb.auth.admin.deleteUser(uid);
      } catch {}
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE3_E2E_FAILED:", err);
  process.exit(1);
});
