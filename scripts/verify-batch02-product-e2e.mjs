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

const VISITOR_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const VIEWPORTS = [
  { name: "mobile-360", width: 360, height: 800 },
  { name: "mobile-390", width: 390, height: 844, screenshotKey: "mobile" },
  { name: "tablet-768", width: 768, height: 1024 },
  { name: "laptop-1024", width: 1024, height: 768 },
  { name: "desktop-1440", width: 1440, height: 900, screenshotKey: "desktop" },
];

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
    const isYoutubeComputePressure =
      locUrl.startsWith("https://www.youtube-nocookie.com/") &&
      txt.includes("Permissions policy violation: compute-pressure is not allowed");
    if (
      !isYoutubeComputePressure &&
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

async function waitForStudioSave(page) {
  await page.waitForSelector('text=Draft saved', { timeout: 25000 });
}

async function auditResponsiveLayout(page, label, screenshotDir) {
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.waitForLoadState("load");
    await page.waitForTimeout(150);

    const layoutReport = await page.evaluate(async () => {
      const docEl = document.documentElement;
      const bodyEl = document.body;
      const h1 = document.querySelector("h1");
      const h1Rect = h1 ? h1.getBoundingClientRect() : null;
      const imgs = Array.from(document.querySelectorAll("img"));
      for (const img of imgs) {
        if (!img.complete) {
          img.scrollIntoView({ behavior: "instant", block: "center" });
        }
      }
      await Promise.all(
        imgs.map((img) => {
          if (img.complete) {
            return Promise.resolve();
          }
          return new Promise((resolve) => {
            const done = () => resolve();
            img.addEventListener("load", done, { once: true });
            img.addEventListener("error", done, { once: true });
            // Wait slightly past /api/media/assets/[id]'s 12s Cloudinary upstream timeout.
            setTimeout(done, 15000);
          });
        }),
      );
      window.scrollTo(0, 0);
      const brokenImgs = imgs
        .filter((img) => {
          const rect = img.getBoundingClientRect();
          const visible = rect.width > 0 && rect.height > 0;
          return visible && (!img.complete || img.naturalWidth === 0);
        })
        .map(
          (img) =>
            `${img.getAttribute("src") || "(no-src)"} (complete=${img.complete}, naturalWidth=${img.naturalWidth}, currentSrc=${img.currentSrc || "none"})`,
        );

      return {
        scrollWidth: Math.max(docEl.scrollWidth, bodyEl ? bodyEl.scrollWidth : 0),
        innerWidth: window.innerWidth,
        hasH1: Boolean(h1),
        h1RightOverflow: h1Rect ? h1Rect.right - window.innerWidth : 0,
        brokenImgs,
      };
    });

    assert.ok(layoutReport.hasH1, `${label} (${vp.name}): missing primary h1`);
    assert.ok(
      layoutReport.scrollWidth <= layoutReport.innerWidth + 1,
      `${label} (${vp.name}): horizontal overflow detected (scrollWidth=${layoutReport.scrollWidth} > innerWidth=${layoutReport.innerWidth})`,
    );
    assert.ok(
      layoutReport.h1RightOverflow <= 2,
      `${label} (${vp.name}): h1 extends past right viewport edge by ${layoutReport.h1RightOverflow}px`,
    );
    assert.deepEqual(
      layoutReport.brokenImgs,
      [],
      `${label} (${vp.name}): broken visible images: ${layoutReport.brokenImgs.join(", ")}`,
    );

    if (screenshotDir && vp.screenshotKey) {
      const filePath = path.join(screenshotDir, `${label}-${vp.screenshotKey}.png`);
      await page.screenshot({ path: filePath, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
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

  const screenshotDir = process.env.BATCH02_SCREENSHOT_DIR
    ? path.resolve(process.env.BATCH02_SCREENSHOT_DIR)
    : "";
  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true });
  }

  const adminDb = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const email = `e2e-b02-${runId}@biolio.invalid`;
  const handle = `b02_${runId.slice(0, 12)}`;
  const password = "BiolioBatch02Product!2026";
  const createdUserIds = [];
  const trackedCloudinaryPublicIds = new Set();
  const uploadedAssetIds = [];
  let tmpPng = "";
  let browser = null;
  let creatorContext = null;
  let visitorContext = null;
  const runtimeErrors = [];

  try {
    console.log("0. Provision isolated creator account...");
    const { data: userRes, error: userErr } = await adminDb.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: "Maya Atelier" },
    });
    assert.ifError(userErr);
    assert.ok(userRes?.user?.id);
    createdUserIds.push(userRes.user.id);

    tmpPng = path.join(os.tmpdir(), `biolio-b02-${runId}.png`);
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

    creatorContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await creatorContext.newPage();
    page.setDefaultTimeout(45000);
    page.setDefaultNavigationTimeout(60000);
    attachDiagnostics(page, runtimeErrors);
    page.on("response", async (res) => {
      if (res.url().includes("/api/media/cloudinary/sign") && res.request().method() === "POST" && res.status() === 200) {
        const body = await res.json().catch(() => null);
        if (body?.folder && body?.publicId) {
          assert.ok(
            String(body.folder).startsWith(`${testFolderPrefix}/`),
            `Signed folder "${body.folder}" must be inside isolated prefix "${testFolderPrefix}/"`,
          );
          trackedCloudinaryPublicIds.add(`${body.folder}/${body.publicId}`);
        }
      }
    });

    console.log("1. Creator sign-in, onboarding, and initial dashboard checklist...");
    await page.goto(`${appUrl}/signin`, { waitUntil: "networkidle" });
    await page.fill("#signin-email", email);
    await page.fill("#signin-password", password);
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/onboarding", { timeout: 60000 }),
      page.click('button[type="submit"]'),
    ]);

    await page.fill("#onboarding-handle", handle);
    await page.waitForSelector(`text=@${handle} is available`, { timeout: 25000 });
    await page.fill("#onboarding-display-name", "Maya Atelier");
    await page.click('button:has-text("Choose a template")');
    await Promise.all([
      page.waitForURL((url) => url.pathname === "/dashboard/bio", { timeout: 60000 }),
      page.click('button:has-text("Create private portfolio")'),
    ]);
    await page.waitForSelector('h1:has-text("Website studio")', { timeout: 25000 });

    await page.goto(`${appUrl}/dashboard`, { waitUntil: "networkidle" });
    await page.waitForSelector('h2:has-text("Launch your portfolio")', { timeout: 15000 });
    const activeOverviewAttr = await page.locator('nav[aria-label="Creator navigation"] a[href="/dashboard"]').getAttribute("aria-current");
    assert.equal(activeOverviewAttr, "page", "Active nav item must have aria-current=page");

    console.log("2. Media upload + Studio full profile, link, video project, and collab edits...");
    await page.goto(`${appUrl}/dashboard/media`, { waitUntil: "networkidle" });
    const mediaMainCount = await page.locator("main").count();
    assert.equal(mediaMainCount, 1, "/dashboard/media must expose exactly one <main> landmark");
    await page.fill('label:has-text("Image description") input', "Atelier Feature Photo");
    const [finalizeRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/media/cloudinary/finalize") && res.request().method() === "POST",
        { timeout: 30000 },
      ),
      page.setInputFiles('input[type="file"]', tmpPng),
    ]);
    assert.equal(finalizeRes.status(), 200);
    const assetId = (await finalizeRes.json())?.mediaAsset?.id;
    assert.ok(assetId);
    uploadedAssetIds.push(assetId);

    await page.click(`a[href="/dashboard/bio?asset=${assetId}"]`);
    await page.waitForURL((url) => url.pathname === "/dashboard/bio", { timeout: 25000 });

    // ?asset=<id> opens the Projects panel automatically for gallery assets
    await page.waitForSelector('button:has-text("Create project with selected image")', { timeout: 20000 });
    await page.click('button:has-text("Create project with selected image")');
    await page.check('label:has-text("Feature this project") input[type="checkbox"]');
    await page.click('button:has-text("Link a video")');
    await page.fill('label:has-text("Public video link") input', "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

    await page.click('nav[aria-label="Website editor sections"] button:has-text("Profile")');
    await page.fill('label:has-text("Display name") input', "Maya Atelier Studio");
    await page.fill('label:has-text("Category") input', "Design & Film");
    await page.fill('label:has-text("Headline") input', "Independent film director and editorial photographer.");
    await page.fill('label:has-text("About me") textarea', "Directing visual stories across Kyoto, Lisbon, and Mumbai.");
    await page.fill('label:has-text("Location") input', "Mumbai, IN");

    await page.click('nav[aria-label="Website editor sections"] button:has-text("Links")');
    await page.click('button:has-text("Add link")');
    await page.fill('label:has-text("Link title") input', "Studio Field Notes");
    await page.fill('label:has-text("Destination") input', "https://example.org/studio-notes");

    await page.click('nav[aria-label="Website editor sections"] button:has-text("Collaborations")');
    await page.click('button:has-text("Add collaboration")');
    await page.fill('label:has-text("Brand or client") input', "Monolith Magazine");
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
        { timeout: 25000 },
      ),
      page.fill('label:has-text("Campaign or role") input', "Autumn Cover Essay"),
    ]);
    await waitForStudioSave(page);
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "creator-studio-desktop.png") });
    }

    console.log("3. Journal authoring with accessible TipTap editor in /dashboard/content...");
    await page.goto(`${appUrl}/dashboard/content`, { waitUntil: "networkidle" });
    await page.click('button:has-text("Write article")');
    await page.fill('label:has-text("Title") input', "Framing Quiet Architecture");
    await page.fill('label:has-text("Article slug") input', "framing-quiet-architecture");
    await page.fill('label:has-text("Category") input', "Essay");
    await page.fill('label:has-text("Excerpt") textarea', "Reflections on natural light, tactile timber, and patient camera pacing.");
    await page.click('button[aria-label="Heading 2"]');
    await page.locator(".ProseMirror").click();
    await page.keyboard.type("Morning Light in Concrete Spaces");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Soft diffused daylight anchors every frame without synthetic contrast.");
    await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
        { timeout: 25000 },
      ),
      page.check('label:has-text("Include in next website publication") input[type="checkbox"]'),
    ]);
    await waitForStudioSave(page);

    console.log("4. Publish & inspect all 3 templates across 5 viewports (360/390/768/1024/1440)...");
    visitorContext = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      userAgent: VISITOR_USER_AGENT,
    });
    const anonPage = await visitorContext.newPage();
    anonPage.setDefaultTimeout(45000);
    anonPage.setDefaultNavigationTimeout(60000);
    attachDiagnostics(anonPage, runtimeErrors);

    await page.goto(`${appUrl}/dashboard/bio`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('button:has-text("Publish website")', { timeout: 25000 });
    const [pub1Res] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Publish website")'),
    ]);
    assert.equal(pub1Res.status(), 200);
    await page.waitForSelector('text=Published. Your link is ready to share.', { timeout: 15000 });

    await anonPage.goto(`${appUrl}/${handle}`, { waitUntil: "domcontentloaded" });
    await anonPage.waitForSelector('h1:has-text("Maya Atelier Studio")', { timeout: 25000 });
    await auditResponsiveLayout(anonPage, "template-sunday-studio", screenshotDir);

    for (const [templateLabel, slugKey] of [
      ["Night Signal", "template-tokyo-cyber"],
      ["Sticker Club", "template-brutalist-raw"],
    ]) {
      await page.click('nav[aria-label="Website editor sections"] button:has-text("Appearance")');
      await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/bio/studio") && res.request().method() === "POST" && res.status() === 200,
          { timeout: 25000 },
        ),
        page.click(`label:has-text("${templateLabel}")`),
      ]);
      await waitForStudioSave(page);
      const [pubNext] = await Promise.all([
        page.waitForResponse(
          (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
          { timeout: 25000 },
        ),
        page.click('button:has-text("Publish edits")'),
      ]);
      assert.equal(pubNext.status(), 200);
      await anonPage.goto(`${appUrl}/${handle}`, { waitUntil: "domcontentloaded" });
      await anonPage.waitForSelector('h1:has-text("Maya Atelier Studio")', { timeout: 25000 });
      await auditResponsiveLayout(anonPage, slugKey, screenshotDir);
    }

    console.log("5. Verify public SEO JSON-LD, work detail, blog post, tracked link /r/[token], and inquiry submission...");
    await anonPage.waitForSelector('script[type="application/ld+json"]', { state: "attached", timeout: 25000 });
    const profileJsonLdRaw = await anonPage.locator('script[type="application/ld+json"]').first().textContent();
    const profileJsonLd = profileJsonLdRaw ? JSON.parse(profileJsonLdRaw) : null;
    assert.equal(profileJsonLd?.["@type"], "ProfilePage", "Public page must render ProfilePage JSON-LD");
    assert.equal(profileJsonLd?.mainEntity?.name, "Maya Atelier Studio", "ProfilePage JSON-LD must include creator name");

    const linkHref = await anonPage.locator('#links a:has-text("Studio Field Notes")').getAttribute("href");
    assert.ok(linkHref, "Published link must render an anchor href");
    if (linkHref.startsWith("/r/")) {
      const redirectRes = await visitorContext.request.get(`${appUrl}${linkHref}`, {
        maxRedirects: 0,
        headers: { "user-agent": VISITOR_USER_AGENT },
      });
      assert.ok(redirectRes.status() >= 300 && redirectRes.status() < 400, "Tracked /r/[token] must redirect cleanly");
      assert.equal(redirectRes.headers()["location"], "https://example.org/studio-notes");
    }

    const workHref = await anonPage.locator('a[href*="/work/"]').first().getAttribute("href");
    assert.ok(workHref && workHref.includes(`/${handle}/work/`), "Project card must link to detail route");
    await anonPage.goto(`${appUrl}${workHref}`, { waitUntil: "domcontentloaded" });
    await anonPage.waitForSelector('script[type="application/ld+json"]', { state: "attached", timeout: 25000 });
    const workJsonLdRaw = await anonPage.locator('script[type="application/ld+json"]').first().textContent();
    const workJsonLd = workJsonLdRaw ? JSON.parse(workJsonLdRaw) : null;
    assert.equal(workJsonLd?.["@type"], "CreativeWork", "Project detail page must emit CreativeWork JSON-LD");

    await anonPage.goto(`${appUrl}/${handle}`, { waitUntil: "load" });
    const journalLink = anonPage.locator('#journal a:has-text("Framing Quiet Architecture")');
    await journalLink.waitFor({ timeout: 25000 });
    await journalLink.scrollIntoViewIfNeeded();
    await Promise.all([
      anonPage.waitForURL((url) => url.pathname === `/${handle}/blog/framing-quiet-architecture`, {
        timeout: 45000,
        waitUntil: "commit",
      }),
      journalLink.click(),
    ]);
    await anonPage.waitForSelector('h2:has-text("Morning Light in Concrete Spaces")', { timeout: 45000 });
    await anonPage.waitForSelector('script[type="application/ld+json"]', { state: "attached", timeout: 25000 });
    const blogJsonLdRaw = await anonPage.locator('script[type="application/ld+json"]').first().textContent();
    const blogJsonLd = blogJsonLdRaw ? JSON.parse(blogJsonLdRaw) : null;
    assert.equal(blogJsonLd?.["@type"], "BlogPosting", "Journal article must emit BlogPosting JSON-LD");

    await anonPage.goto(`${appUrl}/${handle}`, { waitUntil: "load" });
    await anonPage.waitForSelector('#contact form[data-hydrated="true"]', { timeout: 25000 });
    await anonPage.waitForSelector("#inquiry-name", { timeout: 15000 });
    await anonPage.fill("#inquiry-name", "Jamie Batch02");
    await anonPage.fill("#inquiry-email", "jamie.b02@client.invalid");
    const budgetInput = anonPage.locator("#inquiry-budget");
    if (await budgetInput.count()) {
      const tagName = await budgetInput.evaluate((el) => el.tagName);
      if (tagName === "SELECT") {
        await budgetInput.selectOption("$1,000 - $5,000");
      } else {
        await budgetInput.fill("$2,500");
      }
    }
    await anonPage.fill("#inquiry-message", "Commission inquiry for autumn architectural essay.");
    const [contactRes] = await Promise.all([
      anonPage.waitForResponse(
        (res) => res.url().includes("/api/bio/contact") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      anonPage.click('#contact button[type="submit"]'),
    ]);
    assert.equal(contactRes.status(), 200);
    await anonPage.waitForSelector('text=Message Delivered', { timeout: 15000 });

    console.log("6. Verify Inquiries inbox (mobile back toggle, >500 DB search, pagination) & Dashboard Copy link + Analytics...");
    await page.goto(`${appUrl}/dashboard`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('button:has-text("Copy link")', { timeout: 45000 });
    await page.waitForSelector(`a[href="/${handle}"]`, { timeout: 30000 });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${appUrl}/dashboard/inquiries`, { waitUntil: "load" });
    await page.waitForSelector('button:has-text("New (1)")', { timeout: 45000 });
    const inquiryBtn = page.locator('button:has-text("Jamie Batch02")');
    await inquiryBtn.waitFor({ timeout: 30000 });
    const cardText = await inquiryBtn.textContent();
    assert.ok(!cardText?.includes("&bull;"), "Inquiry summary must not contain literal &bull;");
    await inquiryBtn.click();
    await page.waitForSelector('button:has-text("Back to all inquiries")', { timeout: 30000 });
    if (screenshotDir) {
      await page.screenshot({ path: path.join(screenshotDir, "inquiries-mobile-detail.png") });
    }
    await page.click('button:has-text("Back to all inquiries")');
    await page.setViewportSize({ width: 1440, height: 900 });

    // Seed >500 newer inquiry records + 1 oldest record to prove DB search finds matches beyond 500
    const { data: wsRow } = await adminDb
      .from("workspaces")
      .select("id")
      .eq("owner_id", createdUserIds[0])
      .single();
    assert.ok(wsRow?.id);
    const { data: bioRow } = await adminDb
      .from("bio_profiles")
      .select("id")
      .eq("workspace_id", wsRow.id)
      .single();
    assert.ok(bioRow?.id);

    const bulkRows = Array.from({ length: 520 }, (_, idx) => ({
      workspace_id: wsRow.id,
      bio_profile_id: bioRow.id,
      sender_name: `Volume Lead ${idx + 1}`,
      sender_email: `volume${idx + 1}@filler.invalid`,
      inquiry_type: "General",
      message: `Routine volume inquiry number ${idx + 1}.`,
      status: "read",
      created_at: new Date(Date.now() - (idx + 1) * 1000).toISOString(),
    }));
    bulkRows.push({
      workspace_id: wsRow.id,
      bio_profile_id: bioRow.id,
      sender_name: "Ancient Needle Lead",
      sender_email: "ancient.needle.b02@client.invalid",
      inquiry_type: "Editorial",
      message: "Historical archive inquiry placed past 520 rows.",
      status: "archived",
      created_at: "2024-01-15T12:00:00.000Z",
    });
    const { error: bulkInsertErr } = await adminDb.from("bio_contact_submissions").insert(bulkRows);
    assert.ifError(bulkInsertErr);

    // Search for oldest archived inquiry beyond row 520 via UI -> API Postgres .or()
    await page.fill('input[aria-label="Search inquiries"]', "ancient.needle.b02@client.invalid");
    const [deepSearchRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/inquiries") && res.url().includes("ancient.needle.b02"),
        { timeout: 30000 },
      ),
      page.click('button:has-text("Search")'),
    ]);
    assert.equal(deepSearchRes.status(), 200);
    await page.waitForSelector('button:has-text("Ancient Needle Lead")', { timeout: 30000 });

    const [clearSearchRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/inquiries") && !res.url().includes("ancient.needle.b02"),
        { timeout: 30000 },
      ),
      page.click('button:has-text("Clear")'),
    ]);
    assert.equal(clearSearchRes.status(), 200);
    await page.waitForSelector('button:has-text("Load more inquiries")', { timeout: 30000 });
    const [loadMoreRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/inquiries") && res.url().includes("offset=25"),
        { timeout: 30000 },
      ),
      page.click('button:has-text("Load more inquiries")'),
    ]);
    assert.equal(loadMoreRes.status(), 200);

    // Wait briefly for Next.js `after()` analytics inserts to commit, then assert non-zero metrics
    let analyticsOk = false;
    for (let attempt = 0; attempt < 8; attempt++) {
      await page.goto(`${appUrl}/dashboard/analytics`, { waitUntil: "load" });
      await page.waitForSelector('h1:has-text("Analytics")', { timeout: 45000 });
      const bodyText = await page.locator("main").innerText();
      if (
        !bodyText.includes("No visits recorded yet") &&
        bodyText.includes("00:00 UTC")
      ) {
        analyticsOk = true;
        break;
      }
      await page.waitForTimeout(750);
    }
    assert.ok(analyticsOk, "Real visitor page views, clicks, and UTC note must reflect on /dashboard/analytics");

    console.log("7. Verify Unpublish revokes public route and Republish restores it cleanly...");
    await page.goto(`${appUrl}/dashboard/bio`, { waitUntil: "load" });
    await page.waitForSelector('button:has-text("Unpublish")', { timeout: 45000 });
    page.once("dialog", (dialog) => void dialog.accept());
    const [unpubRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Unpublish")'),
    ]);
    assert.equal(unpubRes.status(), 200);
    const afterUnpub = await visitorContext.request.get(`${appUrl}/${handle}`);
    assert.equal(afterUnpub.status(), 404);

    // Verify Creator can republish after unpublishing without losing portfolio data
    await page.waitForSelector('button:has-text("Publish website")', { timeout: 15000 });
    const [repubAfterUnpubRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Publish website")'),
    ]);
    assert.equal(repubAfterUnpubRes.status(), 200);
    const afterRepublish = await visitorContext.request.get(`${appUrl}/${handle}`);
    assert.equal(afterRepublish.status(), 200, "Republishing after unpublish must restore HTTP 200 on public portfolio");

    page.once("dialog", (dialog) => void dialog.accept());
    const [finalUnpubRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/bio/studio/publication") && res.request().method() === "POST",
        { timeout: 25000 },
      ),
      page.click('button:has-text("Unpublish")'),
    ]);
    assert.equal(finalUnpubRes.status(), 200);

    assert.deepEqual(runtimeErrors, [], `Unexpected browser errors: ${runtimeErrors.join(" | ")}`);
    console.log("ALL_BATCH02_PRODUCT_E2E_SCENARIOS_PASSED");
  } catch (err) {
    if (screenshotDir) {
      await creatorContext?.pages()[0]?.screenshot({ path: path.join(screenshotDir, "batch02-failure-creator.png") }).catch(() => {});
      await visitorContext?.pages()[0]?.screenshot({ path: path.join(screenshotDir, "batch02-failure-visitor.png") }).catch(() => {});
    }
    throw err;
  } finally {
    if (uploadedAssetIds.length && creatorContext) {
      for (const id of uploadedAssetIds) {
        try {
          await creatorContext.request.delete(`${appUrl}/api/media/assets/${id}`, {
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
          await adminDb.from("analytics_events").delete().eq("workspace_id", ws.id);
          await adminDb.from("bio_contact_submissions").delete().eq("workspace_id", ws.id);
          await adminDb.from("bio_blog_posts").delete().eq("workspace_id", ws.id);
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
    await visitorContext?.close().catch(() => {});
    await creatorContext?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}

run().catch((err) => {
  console.error("BATCH02_PRODUCT_E2E_FAILED:", err);
  process.exitCode = 1;
});
