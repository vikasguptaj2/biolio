import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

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
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await fetch(`${mailpitUrl}/api/v1/messages`);
    if (res.ok) {
      const payload = await res.json();
      const messages = Array.isArray(payload?.messages) ? payload.messages : [];
      for (const msg of messages) {
        const toMatches = (msg.To || []).some(
          (t) => String(t.Address || "").toLowerCase() === normalizedTarget
        );
        if (!toMatches || !msg.ID) continue;
        const fullRes = await fetch(`${mailpitUrl}/api/v1/message/${msg.ID}`);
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
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting in Mailpit for email to ${recipientEmail} (type=${otpType || "any"})`);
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
    await page.waitForSelector("text=reserved address", { timeout: 20000 });
    await page.fill("#signup-handle", creatorHandle);
    await page.waitForSelector("text=is available", { timeout: 20000 });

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
    await page.waitForURL((url) => url.pathname.startsWith("/onboarding"), { timeout: 30000 });
    await page.waitForLoadState("networkidle");
    await page.waitForSelector("#onboarding-display-name");

    await page.fill("#onboarding-display-name", "Playwright Studio");
    await page.click('button:has-text("Choose a template")');
    await page.click('button:has-text("Create private portfolio")');
    await page.waitForURL((url) => url.pathname.startsWith("/dashboard"), { timeout: 30000 });
    await page.waitForLoadState("networkidle");
    await page.waitForSelector('nav[aria-label="Creator navigation"]');
    assert.equal(await page.locator('a[href*="/admin"]').count(), 0, "Creator dashboard must not expose /admin links");

    console.log("5. AUTH-02 separation: direct /auth/reset-password blocked while signed in...");
    await page.goto(`${appUrl}/auth/reset-password`, { waitUntil: "networkidle" });
    await page.waitForSelector("text=Use Account Settings while signed in", { timeout: 15000 });
    assert.equal(await page.locator("#reset-new-password").count(), 0, "Direct /auth/reset-password must not show reset form");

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
    await page.fill("#forgot-password-email", creatorEmail);
    await page.click('button:has-text("Send Password Reset Link")');
    await page.waitForSelector("text=Check your inbox", { timeout: 15000 });

    const recoveryLink = await fetchMailpitLink(mailpitUrl, creatorEmail, "recovery");
    await page.goto(recoveryLink, { waitUntil: "networkidle" });
    await page.waitForURL((url) => url.pathname === "/auth/reset-password", { timeout: 25000 });
    await page.waitForLoadState("networkidle");
    await page.waitForSelector("#reset-new-password", { timeout: 20000 });

    await page.fill("#reset-new-password", passwordRecovered);
    await page.fill("#reset-confirm-password", passwordRecovered);
    await page.click('button:has-text("Save New Password")');
    await page.waitForSelector("text=Password updated successfully", { timeout: 20000 });
    await page.waitForURL((url) => url.pathname.startsWith("/dashboard"), { timeout: 25000 });

    // Second browser context must now be rejected cleanly on protected reload.
    await page2.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    await page2.waitForSelector("#signin-email", { timeout: 20000 });
    assert.ok(page2.url().includes("/signin"), `Expected revoked second session to redirect to /signin, got ${page2.url()}`);
    await context2.close();

    console.log("8. DPDP Data Export omits internal secrets and Account Closure disables login...");
    await page.goto(`${appUrl}/dashboard/settings`, { waitUntil: "networkidle" });
    await page.waitForSelector('button:has-text("Download JSON export")');
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout: 20000 }),
      page.click('button:has-text("Download JSON export")'),
    ]);
    const downloadPath = await download.path();
    const exportedJson = JSON.parse(fs.readFileSync(downloadPath, "utf8"));
    assert.equal(exportedJson.creator.email, creatorEmail);
    assert.equal(exportedJson.workspace.slug, creatorHandle);
    assert.equal(JSON.stringify(exportedJson).includes("rate_limit_key_hmac"), false);

    await page.click('button:has-text("Request account closure")');
    await page.fill("#delete-confirm-handle", creatorHandle);
    await page.click('button:has-text("Permanently close & anonymize")');
    await page.waitForURL((url) => url.pathname === "/signin" && url.searchParams.get("account") === "closed", { timeout: 25000 });

    // Deleted creator can no longer authenticate.
    await page.waitForLoadState("networkidle");
    await page.waitForSelector("#signin-email");
    await page.fill("#signin-email", creatorEmail);
    await page.fill("#signin-password", passwordRecovered);
    await page.click('button:has-text("Sign In with Password")');
    await page.waitForSelector("text=Incorrect email or password", { timeout: 15000 });

    console.log("9. Verify zero unexpected runtime/console/5xx errors...");
    assert.deepEqual(runtimeErrors, [], `Unexpected browser errors: ${runtimeErrors.join(" | ")}`);
    console.log("ALL_PLAYWRIGHT_AUTH_E2E_SCENARIOS_PASSED");
  } finally {
    if (runtimeErrors.length > 0) {
      console.error("CAPTURED_BROWSER_ERRORS:", runtimeErrors.join(" | "));
    }
    await browser.close();
  }
}

run().catch((err) => {
  console.error("PLAYWRIGHT_E2E_FAILED:", err);
  process.exit(1);
});
