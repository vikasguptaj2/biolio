import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveClientIp } from "../lib/server/http/client-ip.ts";
import { markdownToSafeHtml, sanitizeHtml } from "../lib/server/sanitize/html.ts";
import { evaluateWorkspaceEntitlements } from "../lib/entitlements.ts";
import { CREATOR_PILOT, pausedFeature } from "../lib/creator-pilot.ts";
import { normalizePublicHttpsUrl, parsePublicVideoLink } from "../lib/video-links.ts";
import { AccountErasureError, executeAccountErasure, parseErasureProgress } from "../lib/server/account/erase.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readRel(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function existsRel(relPath) {
  return fs.existsSync(path.join(ROOT, relPath));
}

const VERIFIED_TYPED_FILES = [
  "lib/admin-auth.ts",
  "lib/server/admin/http.ts",
  "lib/server/admin/rate-limit.ts",
  "lib/server/account/erase.ts",
  "lib/server/http/client-ip.ts",
  "lib/server/http/guard.ts",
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
    crons.some((c) => c.path === "/api/jobs/reconcile" && c.schedule === "0 2 * * *"),
    "vercel.json must schedule /api/jobs/reconcile daily at 02:00 UTC",
  );
  assert.ok(
    crons.some((c) => c.path === "/api/jobs/purge" && c.schedule === "0 3 * * *"),
    "vercel.json must schedule /api/jobs/purge daily at 03:00 UTC",
  );
  assert.equal(
    crons.some((c) => c.path === "/api/jobs/drain" || c.path === "/api/jobs/refresh-tokens"),
    false,
    "vercel.json must not schedule paused Instagram automation cron workers",
  );
  for (const jobPath of [
    "app/api/jobs/reconcile/route.ts",
    "app/api/jobs/purge/route.ts",
    "app/api/jobs/drain/route.ts",
    "app/api/jobs/refresh-tokens/route.ts",
  ]) {
    const jobSrc = readRel(jobPath);
    assert.match(jobSrc, /if\s*\(\s*!envSecret\s*\)\s*return\s+false/, `${jobPath} must fail closed when CRON_SECRET is missing`);
    assert.match(jobSrc, /env\.CRON_SECRET/, `${jobPath} must validate requests against CRON_SECRET`);
    assert.match(jobSrc, /status:\s*401/, `${jobPath} must reject unauthorized requests with 401`);
  }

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

  const accountsService = readRel("lib/server/instadm/accounts/service.ts");
  assert.match(accountsService, /publicSiteOrigin/);
  assert.match(accountsService, /instadm_upsert_instagram_connection/);
  assert.match(accountsService, /instadm_disconnect_instagram_connection/);
  assert.match(accountsService, /instadm_get_instagram_credentials/);
  assert.match(accountsService, /instadm_rotate_instagram_credentials/);

  const igConnect = readRel("app/api/instagram/connect/route.ts");
  assert.match(igConnect, /publicSiteOrigin/);
  assert.match(igConnect, /startInstagramConnectOAuth/);

  const igCallback = readRel("app/api/instagram/callback/route.ts");
  assert.match(igCallback, /publicSiteOrigin/);
  assert.match(igCallback, /completeInstagramOAuthCallback/);

  const igDisconnect = readRel("app/api/instagram/disconnect/route.ts");
  assert.match(igDisconnect, /disconnectInstagramAccount/);

  const igRefresh = readRel("app/api/jobs/refresh-tokens/route.ts");
  assert.match(igRefresh, /runMaintenanceTask/);
  assert.match(igRefresh, /instagram_token_refresh/);
  assert.match(
    readRel("lib/server/instadm/maintenance/runner.ts"),
    /refreshExpiringInstagramTokens/
  );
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
  const gitignore = readRel(".gitignore");
  assert.match(gitignore, /^\.env\*\r?$/m, ".gitignore must ignore .env* secrets");
  assert.match(gitignore, /^!\.env\.example\r?$/m, ".gitignore must explicitly track .env.example for CI");

  const envExample = readRel(".env.example");
  assert.match(envExample, /\bNEXT_PUBLIC_SUPABASE_URL=/);
  assert.match(envExample, /\bNEXT_PUBLIC_SITE_URL=/);
  assert.match(envExample, /\bNEXT_PUBLIC_APP_URL=/);
  assert.match(envExample, /\bADMIN_EMAIL=/);
  assert.match(envExample, /\bADMIN_PASSWORD_HASH=/);
  assert.doesNotMatch(envExample, /\bADMIN_SUPER_PASSWORD\b/);
  assert.doesNotMatch(envExample, /ainjrwbmsndsypbblqqo/, ".env.example must not hardcode a real project ref");
  assert.doesNotMatch(envExample, /eyJhbGci/, ".env.example must not contain real JWT tokens");
  assert.doesNotMatch(envExample, /admin@gmail\.com/i, ".env.example must use a placeholder admin email");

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

  const finalMigration = readRel("supabase/migrations/20261204150000_phase01_final_hardening.sql");
  for (const requiredFragment of [
    "admin_manage_role",
    "mfa_enforced = false",
    "ALTER COLUMN ig_state SET DEFAULT 'locked'",
    "bio_links_url_check",
    "TO authenticated",
    "WITH CHECK",
    "REVOKE SELECT ON public.bio_profiles, public.bio_blog_posts FROM anon",
    "idx_fk_bio_links_profile_workspace",
    "idx_fk_subscriptions_plan",
  ]) {
    assert.ok(
      finalMigration.includes(requiredFragment),
      `20261204150000 final migration missing fragment: ${requiredFragment}`,
    );
  }

  const closureMigration = readRel("supabase/migrations/20261204180000_phase01_closure_hardening.sql");
  for (const requiredFragment of [
    "SECURITY INVOKER",
    "uidx_admin_user_roles_single_active",
    "admin_user_roles_single_super_admin_only",
    "pg_advisory_xact_lock",
    "feature.instagram_automation_enabled",
    "DROP FUNCTION IF EXISTS public.apply_workspace_plan_entitlements",
    "is_active_for_sale = false",
    "expire_due_bio_subscriptions",
  ]) {
    assert.ok(
      closureMigration.includes(requiredFragment),
      `20261204180000 closure migration missing fragment: ${requiredFragment}`,
    );
  }
  assert.doesNotMatch(
    closureMigration,
    /current_user\s+IN\s*\(\s*'service_role'\s*,\s*'postgres'\s*,\s*'supabase_admin'\s*\)/,
    "20261204180000 must not reintroduce current_user owner bypass",
  );
});

test("Runtime S28 verification: trusted client IP parsing, HTML XSS sanitization, video embeds, and pilot entitlements", async () => {
  const mkHeaders = (entries) => ({
    get(name) {
      const target = name.toLowerCase();
      for (const [k, v] of Object.entries(entries)) {
        if (k.toLowerCase() === target) return v;
      }
      return null;
    },
  });

  // 1. Proxy-header preference & spoofed left-most X-Forwarded-For defense
  assert.equal(
    resolveClientIp(mkHeaders({ "x-forwarded-for": "127.0.0.1, 203.0.113.9", "x-vercel-forwarded-for": "198.51.100.42" })),
    "198.51.100.42",
  );
  assert.equal(
    resolveClientIp(mkHeaders({ "cf-connecting-ip": "[2001:db8::1]:8443", "x-forwarded-for": "10.0.0.1" })),
    "2001:db8::1",
  );
  assert.equal(
    resolveClientIp(mkHeaders({ "x-real-ip": "192.0.2.55:44321" })),
    "192.0.2.55",
  );
  assert.equal(
    resolveClientIp(mkHeaders({ "x-forwarded-for": "spoofed-value, 198.51.100.7" })),
    "198.51.100.7",
  );
  assert.equal(resolveClientIp(mkHeaders({ "x-forwarded-for": "not an ip" })), "127.0.0.1");

  // 2. HTML sanitizer blocks unquoted, obfuscated, and attribute-smuggled XSS
  const dirty = '<p style="color:red">Hi <a href=javascript:alert(1) onmouseover=alert(1)>bad</a> <a href="jav&#x61;script:alert(2)">enc</a> <img src="https://cdn.example/img.jpg" srcset="evil" onerror="x" /></p><script>alert(1)</script>';
  const clean = sanitizeHtml(dirty);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /onmouseover/i);
  assert.doesNotMatch(clean, /onerror/i);
  assert.doesNotMatch(clean, /srcset/i);
  assert.doesNotMatch(clean, /\bstyle=/i);
  assert.match(clean, /href="#"/);
  assert.match(clean, /rel="noopener noreferrer"/);
  assert.match(clean, /src="https:\/\/cdn\.example\/img\.jpg"/);

  const mdHtml = markdownToSafeHtml("# Hello\n\nVisit [Bio](https://biolio.site)");
  assert.match(mdHtml, /<h1>Hello<\/h1>/);
  assert.match(mdHtml, /<a href="https:\/\/biolio\.site" rel="noopener noreferrer" target="_blank">Bio<\/a>/);

  // 3. Video embed & HTTPS normalization
  const yt = parsePublicVideoLink("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(yt?.embedUrl, "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ");
  assert.equal(normalizePublicHttpsUrl("http://example.com/work"), "https://example.com/work");
  assert.equal(normalizePublicHttpsUrl("https://user:pass@example.com"), null);

  // 4. Pilot entitlements & paused feature gate
  assert.equal(CREATOR_PILOT.automationPaused, true);
  assert.equal(CREATOR_PILOT.salesPaused, true);
  const ent = evaluateWorkspaceEntitlements({ bio_remove_branding: true });
  assert.equal(ent.isBioProductLocked, false);
  assert.equal(ent.isAutomationProductLocked, true);
  assert.equal(ent.igState, "locked");
  assert.equal(ent.automationMonthlyActionQuota, 0);
  assert.equal(ent.canRemoveBranding, true);

  const paused = pausedFeature("sales");
  assert.equal(paused.status, 409);
  const pausedJson = await paused.json();
  assert.equal(pausedJson.error?.code, "FEATURE_PAUSED");
});

test("Hardened purge cron, workspace ambiguity guard, contact flag check, and prepaid legal copy", () => {
  const purgeSrc = readRel("app/api/jobs/purge/route.ts");
  assert.match(purgeSrc, /rpc\(["']purge_expired_analytics["']\)/);
  assert.match(purgeSrc, /from\(["']rate_limits["']\)/);
  assert.doesNotMatch(purgeSrc, /occurred_at/);
  assert.doesNotMatch(purgeSrc, /skipped_or_not_migrated/);

  const guardSrc = readRel("lib/server/http/guard.ts");
  assert.match(guardSrc, /\.limit\(2\)/);
  assert.match(guardSrc, /WORKSPACE_AMBIGUOUS/);

  const contactSrc = readRel("app/api/bio/contact/route.ts");
  assert.match(contactSrc, /feature\.public_contact_inquiries/);
  assert.match(contactSrc, /resolveClientIp/);

  const adminAuthSrc = readRel("lib/admin-auth.ts");
  assert.match(adminAuthSrc, /export const ADMIN_STEP_UP_TTL_MS\s*=/);
  assert.match(adminAuthSrc, /verifyAdminCredentialsFromEnv/);
  assert.doesNotMatch(adminAuthSrc, /signInWithPassword/, "Single-founder admin auth must not fall back to Supabase Auth passwords");
  assert.doesNotMatch(readRel("app/api/admin/auth/route.ts"), /authenticateSupabaseAdmin/);

  const adminHttpSrc = readRel("lib/server/admin/http.ts");
  assert.match(adminHttpSrc, /error instanceof RouteAccessError/);
  assert.doesNotMatch(adminHttpSrc, /\(pgCode && statusOverrides\?\.\[pgCode\]\)/);

  const deleteSrc = readRel("app/api/account/delete/route.ts");
  assert.match(deleteSrc, /from\(["']bio_profiles["']\)/);
  assert.match(deleteSrc, /updateUserById/);
  assert.match(deleteSrc, /status:\s*"revoked"/);
  assert.doesNotMatch(deleteSrc, /status:\s*"disconnected"/);
  assert.match(deleteSrc, /executeAccountErasure/);

  const termsSrc = readRel("app/terms/page.tsx");
  assert.doesNotMatch(termsSrc, /renew automatically/i);

  const refundsSrc = readRel("app/refunds/page.tsx");
  assert.doesNotMatch(refundsSrc, /recurring Biolio subscription/i);
  assert.doesNotMatch(refundsSrc, /Monthly Renewals/i);
});

test("Account deletion idempotency, legal-hold guard, partial-failure resume, and session sign-out", async () => {
  const createHarness = (initialState = {}) => {
    const store = {
      deletionRequest: initialState.deletionRequest ?? null,
      igConnectionId: initialState.igConnectionId ?? "conn-1",
      auditInserts: 0,
      credDeletes: 0,
      connRevokes: 0,
      rulesPaused: 0,
      bioUnpublishes: 0,
      workspaceCloses: 0,
      profileAnonymizations: 0,
      authDisables: 0,
      signOuts: 0,
      failStep: initialState.failStep ?? null,
    };

    const deps = {
      async findLatestDeletionRequest() {
        return store.deletionRequest ? { ...store.deletionRequest } : null;
      },
      async createProcessingDeletionRequest(entry) {
        store.deletionRequest = {
          id: "dr-1",
          status: "processing",
          completion_summary: entry.summary,
          requester_email: entry.requesterEmail,
        };
        return "dr-1";
      },
      async updateDeletionRequestSummary(requestId, summary) {
        if (store.deletionRequest && store.deletionRequest.id === requestId) {
          store.deletionRequest.completion_summary = summary;
        }
      },
      async markDeletionRequestCompleted(requestId, requesterEmail, summary) {
        if (store.deletionRequest && store.deletionRequest.id === requestId) {
          store.deletionRequest.status = "completed";
          store.deletionRequest.requester_email = requesterEmail;
          store.deletionRequest.completion_summary = summary;
        }
      },
      async insertErasureAuditEvent() {
        if (store.failStep === "audit") throw new Error("audit failed");
        store.auditInserts += 1;
      },
      async findInstagramConnectionId() {
        return store.igConnectionId;
      },
      async deleteInstagramCredentials() {
        if (store.failStep === "ig") throw new Error("cred purge failed");
        store.credDeletes += 1;
      },
      async revokeInstagramConnection() {
        store.connRevokes += 1;
      },
      async disableAutomationRules() {
        store.rulesPaused += 1;
      },
      async unpublishAndAnonymizeBioProfile() {
        store.bioUnpublishes += 1;
      },
      async closeAndAnonymizeWorkspace() {
        store.workspaceCloses += 1;
      },
      async anonymizeUserProfile() {
        store.profileAnonymizations += 1;
      },
      async disableAuthIdentity() {
        if (store.failStep === "auth") throw new Error("auth service outage");
        store.authDisables += 1;
      },
      async signOutGlobal() {
        store.signOuts += 1;
      },
    };

    return { store, deps };
  };

  const baseInput = {
    userId: "user-123",
    userEmail: "creator@example.invalid",
    workspaceId: "ws-123",
    workspaceSlug: "creator-handle",
    actorRole: "owner",
    confirmSlug: "creator-handle",
    nowIso: "2026-12-04T18:00:00.000Z",
  };

  // 1. Mismatched handle fails before mutating anything
  {
    const { store, deps } = createHarness();
    await assert.rejects(
      () => executeAccountErasure(deps, { ...baseInput, confirmSlug: "wrong" }),
      (err) => err instanceof AccountErasureError && err.code === "CONFIRMATION_MISMATCH" && err.status === 422,
    );
    assert.equal(store.auditInserts, 0);
  }

  // 2. Active legal hold fails closed cleanly
  {
    const { store, deps } = createHarness({
      deletionRequest: { id: "dr-hold", status: "legal_hold", completion_summary: null },
    });
    await assert.rejects(
      () => executeAccountErasure(deps, baseInput),
      (err) => err instanceof AccountErasureError && err.code === "LEGAL_HOLD" && err.status === 409,
    );
    assert.equal(store.bioUnpublishes, 0);
  }

  // 3. Partial failure during Auth ban stays resumable and completes without duplicate audit/DB churn
  {
    const { store, deps } = createHarness({ failStep: "auth" });
    await assert.rejects(
      () => executeAccountErasure(deps, baseInput),
      (err) => err instanceof AccountErasureError && err.code === "ERASURE_INCOMPLETE" && err.status === 503,
    );
    assert.equal(store.auditInserts, 1);
    assert.equal(store.credDeletes, 1);
    assert.equal(store.connRevokes, 1);
    assert.equal(store.bioUnpublishes, 1);
    assert.equal(store.workspaceCloses, 1);
    assert.equal(store.profileAnonymizations, 1);
    assert.equal(store.authDisables, 0);
    assert.equal(store.signOuts, 0);
    assert.equal(store.deletionRequest?.status, "processing");
    const midProgress = parseErasureProgress(store.deletionRequest?.completion_summary ?? null);
    assert.equal(midProgress.lastFailedStep, "auth_disable");
    assert.equal(midProgress.workspaceClosed, true);

    // Retry after transient Auth recovery resumes cleanly from remaining step only
    store.failStep = null;
    const resumed = await executeAccountErasure(deps, baseInput);
    assert.equal(resumed.ok, true);
    assert.equal(resumed.status, "closed_anonymized");
    assert.equal(resumed.alreadyCompleted, false);
    assert.equal(store.auditInserts, 1);
    assert.equal(store.credDeletes, 1);
    assert.equal(store.bioUnpublishes, 1);
    assert.equal(store.authDisables, 1);
    assert.equal(store.signOuts, 1);
    assert.equal(store.deletionRequest?.status, "completed");

    // 4. Subsequent replay returns alreadyCompleted idempotently and clears session
    const replay = await executeAccountErasure(deps, baseInput);
    assert.equal(replay.alreadyCompleted, true);
    assert.equal(store.authDisables, 1);
    assert.equal(store.signOuts, 2);
  }
});
