import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

test("InstaDM and MFA client components format dates deterministically in UTC to avoid SSR hydration mismatches", () => {
  const uiHelpersSrc = readSource("components/instadm/ui-helpers.ts");
  assert.ok(
    uiHelpersSrc.includes('"en-US"') && uiHelpersSrc.includes('timeZone: "UTC"'),
    "components/instadm/ui-helpers.ts must enforce deterministic \"en-US\"/UTC formatting"
  );

  const clientFiles = [
    "components/instadm/accounts-client.tsx",
    "components/instadm/team-client.tsx",
    "components/creator/mfa-settings-panel.tsx",
  ];

  for (const relPath of clientFiles) {
    const src = readSource(relPath);
    assert.equal(
      /\.toLocale(?:String|DateString|TimeString)\(\s*(?:undefined\s*,|\))/.test(src),
      false,
      `${relPath} must not call locale-dependent toLocaleString/toLocaleDateString without explicit locale and UTC timeZone`
    );
    const usesSharedUtcHelper =
      src.includes('@/components/instadm/ui-helpers') &&
      src.includes("formatUtcDateTime");
    const specifiesInlineUtc =
      src.includes('"en-US"') && src.includes('timeZone: "UTC"');
    assert.ok(
      usesSharedUtcHelper || specifiesInlineUtc,
      `${relPath} must format client-hydrated timestamps via shared ui-helpers UTC formatter or explicit "en-US" + UTC`
    );
  }
});

test("lib/server/instadm/access.ts memoizes feature_flags and default snapshot reads per request via React.cache", () => {
  const src = readSource("lib/server/instadm/access.ts");
  assert.match(src, /import\s*\{\s*cache\s*\}\s*from\s*"react"/);
  assert.match(src, /getCachedInstadmFlags\s*=\s*cache\(loadInstadmFlagsUncached\)/);
  assert.match(src, /getCachedDefaultInstadmAccessSnapshot\s*=\s*cache\(/);
});

test("scripts/verify-release.ps1 reuses existing e2e-admin row in non-reset full verification runs", () => {
  const src = readSource("scripts/verify-release.ps1");
  assert.equal(
    /if\s*\(\s*\$Mode\s*-ne\s*"full"\s*-and\s*\$dbContainer\s*\)/.test(src),
    false,
    "verify-release.ps1 must not skip e2e-admin lookup when -Mode full runs without -CleanInstallReset"
  );
  assert.match(src, /\$isFreshDbReset\s*=/);
  assert.match(src, /if\s*\(\s*-not\s*\$isFreshDbReset\s*-and\s*\$dbContainer\s*\)/);
});

test("admin workspace controls disable SSR action buttons until client hydration attaches handlers", () => {
  const hookSrc = readSource("components/auth/use-is-hydrated.ts");
  assert.match(hookSrc, /useSyncExternalStore<boolean>/);
  const src = readSource("components/admin/admin-controls.tsx");
  assert.match(src, /const\s+hydrated\s*=\s*useIsHydrated\(\)/);
  assert.match(src, /disabled=\{!hydrated\}/);
});

test("auth and onboarding client forms guard submits against pre-hydration and GET query leaks", () => {
  for (const relPath of [
    "app/forgot-password/page.tsx",
    "app/auth/reset-password/reset-password-form.tsx",
  ]) {
    const src = readSource(relPath);
    assert.match(src, /useIsHydrated\(\)/, `${relPath} must use useIsHydrated`);
    assert.match(src, /<form[^>]*method="post"/, `${relPath} must set method="post" on password/recovery form`);
    assert.match(src, /disabled=\{!hydrated\s*\|\|\s*loading\}/, `${relPath} must disable submit until hydrated`);
  }
  const onboardingSrc = readSource("app/onboarding/onboarding-form.tsx");
  assert.match(onboardingSrc, /useIsHydrated\(\)/);
  assert.match(onboardingSrc, /disabled=\{!hydrated\}/);
});

test("scripts/verify-release.ps1 runs fail-fast external connectivity preflight for full and Cloudinary runs", () => {
  const nextCfg = readSource("next.config.ts");
  assert.match(nextCfg, /NEXT_TURBOPACK_DEV_FS_CACHE\s*===\s*"false"/);
  assert.match(nextCfg, /turbopackFileSystemCacheForDev:\s*false/);
  const src = readSource("scripts/verify-release.ps1");
  assert.match(src, /function\s+Assert-ExternalHostsReachable/);
  assert.match(src, /registry\.npmjs\.org/);
  assert.match(src, /fonts\.googleapis\.com/);
  assert.match(src, /api\.cloudinary\.com/);
  assert.match(src, /OFFLINE_PREFLIGHT:/);
  assert.match(src, /UseProxy\s*=\s*\$false/);
  assert.match(src, /GET \$route -> ERROR/);
  assert.match(src, /NEXT_TURBOPACK_DEV_FS_CACHE/);
  assert.match(src, /"\/auth\/continue"/);
});

test("scripts/verify-instadm-phase2-db.mjs provisions users cleanly with transient retry and exitCode", () => {
  const src = readSource("scripts/verify-instadm-phase2-db.mjs");
  assert.match(src, /async function createUserWithRetry/);
  assert.match(src, /process\.exitCode\s*=\s*1/);
  assert.equal(/process\.exit\(1\)/.test(src), false);
});
