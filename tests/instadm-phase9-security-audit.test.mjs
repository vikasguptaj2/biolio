import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");
}

test("Stage 9.10 all Phase 9 admin and InstaDM routes enforce auth, CSRF, no-store, and pilot invariants", () => {
  const adminRoutes = [
    "app/api/admin/instadm/overview/route.ts",
    "app/api/admin/instadm/queues/route.ts",
    "app/api/admin/settings/diagnostics/route.ts",
    "app/api/admin/ops/route.ts",
    "app/api/admin/flags/route.ts",
    "app/api/admin/settings/route.ts",
  ];

  for (const rel of adminRoutes) {
    const src = read(rel);
    assert.match(src, /requireAdminPermission/, `${rel} must call requireAdminPermission`);
    assert.match(src, /Cache-Control":\s*"no-store"/, `${rel} must return Cache-Control: no-store`);
    assert.match(src, /adminErrorResponse/, `${rel} must use adminErrorResponse`);
    if (/\bexport async function (POST|PATCH|DELETE)\b/.test(src)) {
      assert.match(src, /verifySameOrigin/, `${rel} mutating handlers must enforce verifySameOrigin`);
    }
  }

  const instadmRoutes = [
    "app/api/instadm/media/sign/route.ts",
    "app/api/instadm/media/finalize/route.ts",
    "app/api/instadm/settings/notifications/route.ts",
  ];

  for (const rel of instadmRoutes) {
    const src = read(rel);
    assert.match(src, /requireInstadmWorkspaceAccess/, `${rel} must enforce workspace RBAC`);
    assert.match(src, /verifySameOrigin/, `${rel} must enforce verifySameOrigin`);
    assert.match(src, /no-store/, `${rel} must prevent caching`);
  }

  const pilotSrc = read("lib/creator-pilot.ts");
  assert.match(pilotSrc, /automationPaused:\s*true/);

  const vercelJson = JSON.parse(read("vercel.json"));
  assert.equal(Array.isArray(vercelJson.crons), true);
  assert.equal(vercelJson.crons.length, 2);
});

test("Stage 9.10 observability, security hygiene & privacy disclosure surfaces leak zero secrets", () => {
  const diagnosticsSrc = read("lib/server/admin/settings-diagnostics-core.ts");
  assert.match(diagnosticsSrc, /assertSafeDiagnosticsPayload/);
  assert.match(diagnosticsSrc, /REDACTED/);

  const controlSrc = read("lib/server/admin/instadm-control-core.ts");
  assert.match(controlSrc, /parseAdminMaintenanceActionBody/);

  const notifCoreSrc = read("lib/server/instadm/notifications/core.ts");
  assert.match(notifCoreSrc, /escapeHtmlText/);
  assert.match(notifCoreSrc, /REDACTED/);

  const privacySrc = read("app/privacy/page.tsx");
  assert.doesNotMatch(privacySrc, /\/dashboard\/automation/);
  assert.match(privacySrc, /Purpose-Isolated Media Storage/);

  const auditMigration = read(
    "supabase/migrations/20261218110000_instadm_phase9_indexes_and_audit.sql"
  );
  assert.match(auditMigration, /FORCE ROW LEVEL SECURITY/);
  assert.match(auditMigration, /idx_instadm_maint_runs_status_started/);
  assert.match(auditMigration, /idx_instadm_data_deletion_status_requested/);
  assert.match(auditMigration, /idx_instadm_deliveries_ws_status_updated/);
  assert.match(auditMigration, /idx_ig_connections_mode_status_disc_exp/);
});
