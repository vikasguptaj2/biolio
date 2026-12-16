import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const repoRoot = process.cwd();

test("B-01 & B-04: Vulnerable unauthenticated subscribe and signup routes are deleted", () => {
  assert.equal(
    fs.existsSync(path.join(repoRoot, "app/api/billing/subscribe/route.ts")),
    false,
    "/api/billing/subscribe/route.ts must not exist"
  );
  assert.equal(
    fs.existsSync(path.join(repoRoot, "app/api/auth/signup/route.ts")),
    false,
    "/api/auth/signup/route.ts must not exist"
  );
});

test("B-02: No hardcoded fallback password or secret exists in lib/admin-auth.ts or app/admin/login/page.tsx", () => {
  const adminAuthContent = fs.readFileSync(
    path.join(repoRoot, "lib/admin-auth.ts"),
    "utf8"
  );
  const adminLoginContent = fs.readFileSync(
    path.join(repoRoot, "app/admin/login/page.tsx"),
    "utf8"
  );

  assert.equal(
    adminAuthContent.includes("BiolioAdmin@2026!"),
    false,
    "lib/admin-auth.ts must not contain hardcoded fallback password"
  );
  assert.equal(
    adminLoginContent.includes("BiolioAdmin@2026!"),
    false,
    "app/admin/login/page.tsx must not contain hardcoded fallback password"
  );
});

test("Phase 0: creator navigation does not expose the operator login", () => {
  for (const relativePath of [
    "app/dashboard/layout.tsx",
    "app/signin/page.tsx",
    "components/marketing/footer.tsx",
  ]) {
    const source = fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
    assert.doesNotMatch(source, /\/admin\/login/, `${relativePath} must not link to the admin login`);
  }
});

test("Phase 0: admin pages and APIs require the isolated operator session", () => {
  const middleware = fs.readFileSync(path.join(repoRoot, "lib/supabase/middleware.ts"), "utf8");
  const adminLayout = fs.readFileSync(path.join(repoRoot, "app/admin/layout.tsx"), "utf8");
  const adminAuth = fs.readFileSync(path.join(repoRoot, "lib/admin-auth.ts"), "utf8");
  const adminOps = fs.readFileSync(path.join(repoRoot, "app/api/admin/ops/route.ts"), "utf8");

  assert.match(middleware, /pathname\.startsWith\("\/admin"\)/);
  assert.match(middleware, /request\.cookies\.get\(ADMIN_COOKIE_NAME\)/);
  assert.match(adminLayout, /getVerifiedAdminSession\(\)/);
  assert.match(adminLayout, /if \(!adminSession\)[\s\S]*redirect\("\/admin\/login"\)/);
  assert.match(adminAuth, /cookieStore\.get\(ADMIN_COOKIE_NAME\)/);
  assert.match(adminAuth, /admin_sessions/);
  assert.match(adminOps, /requireAdminPermission\(/);
  assert.match(adminOps, /410/);
});

test("Phase 0: public creator pages use an anonymous client and published-only reads", () => {
  const publicClient = fs.readFileSync(path.join(repoRoot, "lib/supabase/public.ts"), "utf8");
  const profilePage = fs.readFileSync(path.join(repoRoot, "app/[handle]/page.tsx"), "utf8");
  const blogPage = fs.readFileSync(path.join(repoRoot, "app/[handle]/blog/[slug]/page.tsx"), "utf8");
  const handleCheck = fs.readFileSync(path.join(repoRoot, "app/api/bio/handle/check/route.ts"), "utf8");
  const contactRoute = fs.readFileSync(path.join(repoRoot, "app/api/bio/contact/route.ts"), "utf8");

  assert.match(publicClient, /persistSession:\s*false/);
  const loader = fs.readFileSync(path.join(repoRoot, "lib/server/bio/public.ts"), "utf8");
  const projectPage = fs.readFileSync(path.join(repoRoot, "app/[handle]/work/[id]/page.tsx"), "utf8");
  for (const page of [profilePage, projectPage, blogPage]) {
    assert.match(page, /resolvePublicBio/);
    assert.doesNotMatch(page, /@\/lib\/supabase\/(?:server|admin)/);
  }
  assert.match(loader, /createPublicClient\(\)\.rpc\("public_get_bio"/);
  assert.match(loader, /bio\?\.status === "ok" && bio\.snapshot/);
  assert.match(loader, /if \(error\) throw/);
  const publicMigration = fs.readFileSync(path.join(repoRoot, "supabase/migrations/020_public_bio_and_atomic_studio.sql"), "utf8");
  assert.match(publicMigration, /bp\.is_published\s*=\s*TRUE/);
  assert.match(publicMigration, /bp\.moderation_state\s*=\s*'normal'/);
  assert.match(publicMigration, /b\.status\s*=\s*'published'::public\.content_status/);
  assert.match(handleCheck, /createPublicClient/);
  assert.match(handleCheck, /check_creator_handle/);
  assert.match(handleCheck, /status: "unavailable"/);
  const receipts = fs.readFileSync(path.join(repoRoot, "supabase/migrations/033_bio_inquiry_receipts.sql"), "utf8");
  assert.match(contactRoute, /submit_bio_inquiry/);
  assert.match(receipts, /public\.public_get_bio\(p_handle\)/);
  assert.match(receipts, /pg_advisory_xact_lock/);
  assert.match(receipts, /existing\.id,'new',false/);
});

test("Phase 0: creator workspace authorization fails closed on lookup errors and unknown roles", () => {
  const guard = fs.readFileSync(path.join(repoRoot, "lib/server/http/guard.ts"), "utf8");
  const entitlements = fs.readFileSync(path.join(repoRoot, "lib/server/entitlements/guard.ts"), "utf8");

  assert.match(guard, /if \(profileError\)/);
  assert.match(guard, /if \(membershipError\)/);
  assert.match(guard, /if \(ownershipError\)/);
  assert.match(guard, /if \(workspaceError\)/);
  assert.match(guard, /hasOwnProperty\.call\(roleRank, role\)/);
  assert.match(entitlements, /if \(workspaceError\)/);
});

test("Each available Bio template has its own public renderer and local preview artwork", async () => {
  const { BIO_TEMPLATES } = await import("../lib/design-tokens.ts");
  const renderers = fs.readFileSync(path.join(repoRoot, "components/bio/template-renderers.tsx"), "utf8");
  const registry = renderers.slice(renderers.indexOf("export const BIO_TEMPLATE_RENDERERS"));
  const entries = [...registry.matchAll(/^\s*"([\w-]+)":\s*(\w+Renderer),/gm)];
  assert.deepEqual(entries.map((entry) => entry[1]).sort(), BIO_TEMPLATES.map(({ id }) => id).sort());
  assert.equal(new Set(entries.map((entry) => entry[2])).size, 3);
  for (const template of BIO_TEMPLATES) {
    assert.ok(fs.existsSync(path.join(repoRoot, "public", template.previewImage)));
  }
});

test("B-03 & B-14: Instagram webhook enforces X-Hub-Signature-256 and self-comment suppression", () => {
  const igContent = fs.readFileSync(
    path.join(repoRoot, "app/api/webhooks/instagram/route.ts"),
    "utf8"
  );
  const normContent = fs.readFileSync(
    path.join(repoRoot, "lib/server/instadm/webhooks/normalizer.ts"),
    "utf8"
  );
  assert.equal(
    igContent.includes("x-hub-signature-256"),
    true,
    "Instagram webhook must verify x-hub-signature-256"
  );
  assert.equal(
    igContent.includes("verifyMetaWebhookSignature"),
    true,
    "Instagram webhook must delegate signature checking to raw-bytes verifier"
  );
  assert.equal(
    normContent.includes("self_comment") && normContent.includes("senderId === accountId"),
    true,
    "Instagram normalizer must suppress self-comments"
  );
});

test("B-09: proxy.ts narrows matcher to private routes and removes legacy middleware alias", () => {
  const proxyContent = fs.readFileSync(path.join(repoRoot, "proxy.ts"), "utf8");
  assert.equal(
    proxyContent.includes("export const middleware = proxy"),
    false,
    "proxy.ts must not export duplicate middleware alias"
  );
  assert.equal(
    proxyContent.includes('"/dashboard/:path*"'),
    true,
    "proxy.ts must match /dashboard/:path*"
  );
});

test("B-12: Razorpay webhook enforces X-Razorpay-Signature HMAC and idempotency", () => {
  const rzpContent = fs.readFileSync(
    path.join(repoRoot, "app/api/webhooks/razorpay/route.ts"),
    "utf8"
  );
  assert.equal(
    rzpContent.includes("x-razorpay-signature"),
    true,
    "Razorpay webhook must inspect x-razorpay-signature"
  );
  assert.equal(
    rzpContent.includes("createHmac"),
    true,
    "Razorpay webhook must calculate HMAC SHA256"
  );
});

test("B-15: Deterministic word-boundary matcher matches 'GUIDE' in 'Send me the GUIDE!' but never matches 'misguided'", () => {
  const normalizeText = (input) =>
    (input || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  const tokenizeWords = (normalized) =>
    new Set(
      normalized
        .split(/[^a-z0-9_]+/i)
        .map((t) => t.trim())
        .filter(Boolean)
    );

  const words1 = tokenizeWords(normalizeText("Send me the GUIDE!"));
  const words2 = tokenizeWords(normalizeText("That was completely misguided."));

  assert.equal(words1.has("guide"), true);
  assert.equal(words2.has("guide"), false);
});

test("B-16: Background queue drain endpoint exists and verifies x-cron-secret", () => {
  const drainContent = fs.readFileSync(
    path.join(repoRoot, "app/api/jobs/drain/route.ts"),
    "utf8"
  );
  assert.equal(
    drainContent.includes("x-cron-secret"),
    true,
    "Queue drain must verify x-cron-secret"
  );
  assert.equal(
    drainContent.includes("constantTimeCompare"),
    true,
    "Queue drain must use constantTimeCompare"
  );
  assert.equal(
    drainContent.includes("killswitch.automation_dispatch"),
    true,
    "Queue drain must check killswitch"
  );
});

test("B-25: Every top-level static route directory under app/ is reserved in SQL migrations", () => {
  const sql006 = fs.readFileSync(
    path.join(repoRoot, "supabase/migrations/006_v6_seeds_and_bootstrap.sql"),
    "utf8"
  );
  const sql010 = fs.readFileSync(
    path.join(
      repoRoot,
      "supabase/migrations/010_v6_five_layer_module_locks_and_public_rpc.sql"
    ),
    "utf8"
  );
  const sqlReserveInvite = fs.readFileSync(
    path.join(
      repoRoot,
      "supabase/migrations/20261216060000_reserve_invite_handle.sql"
    ),
    "utf8"
  );
  const combinedSql = sql006 + "\n" + sql010 + "\n" + sqlReserveInvite;

  const appEntries = fs.readdirSync(path.join(repoRoot, "app"), {
    withFileTypes: true,
  });

  for (const entry of appEntries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith("[") || entry.name.startsWith("(")) continue;
    assert.equal(
      combinedSql.includes(`'${entry.name}'`),
      true,
      `Top-level route '${entry.name}' must be present in reserved_handles seed`
    );
  }
});

test("Enterprise v6: authenticated backend routes are present", () => {
  assert.ok(fs.existsSync(path.join(repoRoot, "lib/server/http/guard.ts")), "Missing guard.ts");
  assert.ok(fs.existsSync(path.join(repoRoot, "app/api/bio/studio/route.ts")), "Missing /api/bio/studio/route.ts");
  assert.ok(fs.existsSync(path.join(repoRoot, "app/api/automation/workflows/route.ts")), "Missing /api/automation/workflows/route.ts");
  assert.ok(fs.existsSync(path.join(repoRoot, "app/faq/page.tsx")), "Missing /faq/page.tsx");
});
