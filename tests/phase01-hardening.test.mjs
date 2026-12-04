import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function existsRel(relPath) {
  return fs.existsSync(path.join(ROOT, relPath));
}

const VERIFIED_TYPED_FILES = [
  "lib/admin-auth.ts",
  "lib/server/admin/rate-limit.ts",
  "lib/server/bio/public.ts",
  "lib/server/bio/studio.ts",
  "lib/server/analytics/record.ts",
  "app/sitemap.ts",
  "app/api/account/export/route.ts",
  "app/api/account/delete/route.ts",
  "app/api/admin/auth/route.ts",
  "app/api/admin/step-up/route.ts",
  "app/api/admin/identities/route.ts",
  "app/api/admin/flags/route.ts",
  "app/api/admin/settings/route.ts",
  "app/api/admin/users/route.ts",
  "app/api/admin/moderation/route.ts",
  "app/api/admin/billing/route.ts",
  "app/api/admin/promotions/route.ts",
  "app/api/admin/workspaces/[workspaceId]/route.ts",
  "app/api/billing/cancel/route.ts",
  "app/api/billing/invoices/route.ts",
  "app/api/billing/status/route.ts",
  "app/api/billing/coupon-preview/route.ts",
  "app/api/billing/checkout/route.ts",
  "app/api/jobs/purge/route.ts",
  "app/api/jobs/reconcile/route.ts",
  "app/api/jobs/drain/route.ts",
  "app/api/jobs/refresh-tokens/route.ts",
  "app/api/webhooks/instagram/route.ts",
  "app/api/webhooks/razorpay/route.ts",
  "app/api/automation/workflows/route.ts",
  "app/api/bio/inquiries/route.ts",
  "app/admin/page.tsx",
  "app/admin/workspaces/page.tsx",
  "app/admin/health/page.tsx",
  "app/admin/coupons/page.tsx",
  "app/admin/audit/page.tsx",
];

test("S08 single super-admin session binding and password-only step-up", () => {
  const adminAuth = readRel("lib/admin-auth.ts");
  assert.match(adminAuth, /\bresolveClientIp\b/);
  assert.match(adminAuth, /\bADMIN_IP_ALLOWLIST\b/);
  assert.match(adminAuth, /\bip_hash\b/);
  assert.match(adminAuth, /\buser_agent_hash\b/);
  assert.match(adminAuth, /super_admin/);
  assert.match(adminAuth, /updateAdminSessionStepUp\s*\(\s*sessionId\s*:\s*string/);
  assert.doesNotMatch(adminAuth, /\brequiresMfa\b/);
  assert.doesNotMatch(adminAuth, /\bmfaVerifiedAt\b/);
  assert.doesNotMatch(adminAuth, /@\/lib\/server\/admin\/mfa/);

  const identitiesRoute = readRel("app/api/admin/identities/route.ts");
  assert.match(identitiesRoute, /requireAdminPermission\(["']admin_team\.manage["']\)/);
  assert.match(identitiesRoute, /SINGLE_ADMIN_MODE/);
  assert.match(identitiesRoute, /410/);

  const adminLayout = readRel("app/admin/layout.tsx");
  assert.doesNotMatch(adminLayout, /\/admin\/security\/mfa/);
  assert.doesNotMatch(adminLayout, /\/admin\/identities/);
});

test("P0/P1/P2/P3 admin, billing, security, media, and accessibility fixes", () => {
  const promotionsRoute = readRel("app/api/admin/promotions/route.ts");
  assert.match(promotionsRoute, /20_000_000/);
  assert.match(promotionsRoute, /discountValue\s*\*\s*100/);

  const adminControls = readRel("components/admin/admin-controls.tsx");
  assert.match(adminControls, /Fixed Amount \(₹ INR\)/);
  assert.match(adminControls, /20000000/);
  assert.match(adminControls, /\bAdminStepUpButton\b/);
  assert.match(adminControls, /Re-verify privileged access/);

  const billingPage = readRel("app/admin/billing/page.tsx");
  assert.match(billingPage, /canRefund=\{actor\.permissions\.includes\(["']billing\.refund["']\)\}/);

  for (const pagePath of ["app/admin/coupons/page.tsx", "app/admin/flags/page.tsx"]) {
    const src = readRel(pagePath);
    assert.match(src, /text-\[#211b29\]/);
    assert.doesNotMatch(src, /discount_applied_minor/);
  }

  const nextConfig = readRel("next.config.ts");
  assert.match(nextConfig, /poweredByHeader:\s*false/);
  assert.match(nextConfig, /upgrade-insecure-requests/);
  assert.match(nextConfig, /Strict-Transport-Security/);
  assert.match(nextConfig, /isDevelopment/);

  const vercelJson = JSON.parse(readRel("vercel.json"));
  const crons = Array.isArray(vercelJson.crons) ? vercelJson.crons : [];
  assert.ok(
    crons.some((c) => c.path === "/api/jobs/reconcile" && c.schedule === "*/15 * * * *"),
    "vercel.json must schedule /api/jobs/reconcile every 15 minutes",
  );
  assert.ok(
    crons.some((c) => c.path === "/api/jobs/purge" && c.schedule === "0 3 * * *"),
    "vercel.json must schedule /api/jobs/purge daily at 03:00 UTC",
  );

  const mediaAssetRoute = readRel("app/api/media/assets/[id]/route.ts");
  assert.match(mediaAssetRoute, /select\(["'][^"']*moderation_state[^"']*["']\)/);
  assert.match(mediaAssetRoute, /moderation_state\s*===\s*["']normal["']/);

  const footer = readRel("components/marketing/footer.tsx");
  assert.doesNotMatch(footer, /ainjrwbmsndsypbblqqo/);
});

test("Public handle routes, analytics blogPostId, account export/delete, and Instagram RPCs", () => {
  for (const publicRoute of [
    "app/[handle]/page.tsx",
    "app/[handle]/blog/[slug]/page.tsx",
    "app/[handle]/work/[id]/page.tsx",
  ]) {
    const src = readRel(publicRoute);
    assert.match(src, /export const instant = false;/);
    assert.doesNotMatch(src, /<Suspense\b/);
  }

  const proxySrc = readRel("proxy.ts");
  assert.match(proxySrc, /fetchPublicBioByHandle/);
  assert.match(proxySrc, /status:\s*404/);
  assert.match(proxySrc, /"\/dashboard\/:path\*"/);

  const blogSlugPage = readRel("app/[handle]/blog/[slug]/page.tsx");
  assert.match(blogSlugPage, /blogPostId:\s*post\.id/);

  for (const handleFile of [
    "app/[handle]/page.tsx",
    "app/[handle]/blog/[slug]/page.tsx",
    "app/page.tsx",
    "app/sitemap.ts",
    "lib/server/bio/public.ts",
  ]) {
    const src = readRel(handleFile);
    assert.match(src, /\{2,29\}/, `${handleFile} should use unified handle regex {2,29}`);
  }

  const exportRoute = readRel("app/api/account/export/route.ts");
  assert.match(exportRoute, /from\(["']subscriptions["']\)/);
  assert.doesNotMatch(exportRoute, /workspace_subscriptions/);

  const deleteRoute = readRel("app/api/account/delete/route.ts");
  assert.match(deleteRoute, /security_events/);
  assert.match(deleteRoute, /account\.erasure_request/);
  assert.match(deleteRoute, /delete_instagram_credentials/);

  const igConnect = readRel("app/api/instagram/connect/route.ts");
  assert.match(igConnect, /publicSiteOrigin/);

  const igCallback = readRel("app/api/instagram/callback/route.ts");
  assert.match(igCallback, /publicSiteOrigin/);
  assert.match(igCallback, /upsert_instagram_credentials/);

  const igDisconnect = readRel("app/api/instagram/disconnect/route.ts");
  assert.match(igDisconnect, /delete_instagram_credentials/);

  const igRefresh = readRel("app/api/jobs/refresh-tokens/route.ts");
  assert.match(igRefresh, /(?:get|upsert)_instagram_credentials/);
});

test("App Router error/not-found boundaries and form label accessibility", () => {
  for (const boundaryFile of [
    "app/not-found.tsx",
    "app/error.tsx",
    "app/global-error.tsx",
    "app/[handle]/not-found.tsx",
    "app/dashboard/error.tsx",
    "app/admin/error.tsx",
  ]) {
    assert.equal(existsRel(boundaryFile), true, `Missing boundary file: ${boundaryFile}`);
  }

  for (const formFile of [
    "app/signin/page.tsx",
    "app/signup/page.tsx",
    "app/admin/login/page.tsx",
    "app/forgot-password/page.tsx",
    "app/onboarding/onboarding-form.tsx",
    "app/dashboard/settings/settings-form.tsx",
  ]) {
    const src = readRel(formFile);
    assert.match(src, /htmlFor=/, `${formFile} should wire explicit htmlFor labels`);
  }
});

test("TypeScript typecheck parity, canonical types, and verified unsafe-cast cleanup", () => {
  const pkg = JSON.parse(readRel("package.json"));
  assert.equal(pkg.scripts.typecheck, "next typegen && tsc --noEmit");

  const compatTypes = readRel("types/database.types.ts");
  assert.match(compatTypes, /\.\.\/src\/types\/database\.types/);

  const canonicalTypes = readRel("src/types/database.types.ts");
  assert.match(canonicalTypes, /\blast_seen_at\b/);

  for (const relPath of VERIFIED_TYPED_FILES) {
    const src = readRel(relPath);
    assert.doesNotMatch(src, /\bas\s+never\b/, `${relPath} must not contain 'as never'`);
    assert.doesNotMatch(src, /createClient\s+as\s+any\b/, `${relPath} must not cast createClient as any`);
  }
});

test("Phase 01 reconciliation migration and env template invariants", () => {
  const envExample = readRel(".env.example");
  assert.match(envExample, /\bADMIN_EMAIL=/);
  assert.match(envExample, /\bADMIN_PASSWORD_HASH=/);
  assert.doesNotMatch(envExample, /\bADMIN_SUPER_PASSWORD\b/);

  const migration = readRel("supabase/migrations/20261203153000_phase01_reconcile_and_hardening.sql");
  for (const requiredFragment of [
    "admin_sessions",
    "last_seen_at",
    "admin_bootstrap_super_admin",
    "mfa_enforced = false",
    "free_default",
    "Starter (Biolio Bio Free)",
    "project_workspace_entitlements",
    "v_ig_state := 'locked'",
    "is_module_unlocked",
    "admin_get_health_snapshot",
    "upsert_instagram_credentials",
    "get_instagram_credentials",
    "delete_instagram_credentials",
    "feature_flags",
    "reserved_handles",
    "deny_all_client_access",
    "idx_analytics_events_workspace_time",
  ]) {
    assert.ok(
      migration.includes(requiredFragment),
      `20261203153000 migration missing fragment: ${requiredFragment}`,
    );
  }
});
