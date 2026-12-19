import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ADMIN_INSTADM_TASK_KEYS,
  deriveInstanceSafetyBadges,
  formatAdminUtc,
  isValidMaintenanceTaskKey,
  parseAdminMaintenanceActionBody,
  summarizeAdminInstadmConnections,
  summarizeAdminMetaDeletions,
} from "../lib/server/admin/instadm-control-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 9.4 validates manual maintenance task triggers and rejects invalid payloads", () => {
  assert.equal(ADMIN_INSTADM_TASK_KEYS.length, 11);
  assert.equal(isValidMaintenanceTaskKey("worker_lease_recovery"), true);
  assert.equal(isValidMaintenanceTaskKey("unknown_task"), false);

  const badAction = parseAdminMaintenanceActionBody({
    action: "nuke_all",
    taskKey: "worker_lease_recovery",
    reason: "valid operational reason",
  });
  assert.equal(badAction.ok, false);

  const shortReason = parseAdminMaintenanceActionBody({
    action: "run_maintenance_task",
    taskKey: "worker_lease_recovery",
    reason: "hi",
  });
  assert.equal(shortReason.ok, false);

  const valid = parseAdminMaintenanceActionBody({
    action: "run_maintenance_task",
    taskKey: "credential_encryption_rotation",
    force: false,
    reason: "Rotate Buffer and Instagram ciphertext to primary key.",
  });
  assert.deepEqual(valid, {
    ok: true,
    action: "run_maintenance_task",
    taskKey: "credential_encryption_rotation",
    force: false,
    reason: "Rotate Buffer and Instagram ciphertext to primary key.",
  });
});

test("Stage 9.4 summarizes connection health, Meta deletion receipts & pilot safety badges honestly", () => {
  const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
  const connSummary = summarizeAdminInstadmConnections(
    [
      {
        providerMode: "sandbox",
        status: "connected",
        isPaused: false,
        cooldownUntil: "2026-12-18T12:30:00.000Z",
        disconnectedAt: null,
      },
      {
        providerMode: "live",
        status: "reauth_required",
        isPaused: true,
        cooldownUntil: null,
        disconnectedAt: null,
      },
      {
        providerMode: "live",
        status: "revoked",
        isPaused: true,
        cooldownUntil: null,
        disconnectedAt: "2026-12-17T00:00:00.000Z",
      },
    ],
    nowMs
  );

  assert.deepEqual(connSummary, {
    total: 3,
    connected: 1,
    sandbox: 1,
    live: 2,
    paused: 1,
    reauthRequired: 1,
    inCooldown: 1,
    revoked: 1,
  });

  assert.deepEqual(
    summarizeAdminMetaDeletions([
      { status: "completed" },
      { status: "pending" },
      { status: "failed" },
    ]),
    { total: 3, pending: 1, completed: 1, failed: 1 }
  );

  const safety = deriveInstanceSafetyBadges({
    controlFlags: {
      "feature.instagram_automation_enabled": false,
      "feature.instagram_webhook_ingestion_enabled": false,
      "feature.instadm_sandbox_enabled": true,
      "killswitch.instadm_global": false,
      "killswitch.automation_dispatch": false,
      "killswitch.instagram_webhooks": false,
    },
    automationPausedByConstant: true,
    workerHealthStatus: "healthy",
  });
  assert.equal(safety.liveAutomationPaused, true);
  assert.equal(safety.liveWebhooksPaused, true);
  assert.equal(safety.sandboxEnabled, true);
  assert.equal(safety.pilotSafetyLocked, true);
  assert.equal(formatAdminUtc("2026-12-18T12:00:00.000Z"), "2026-12-18 12:00:00 UTC");
  assert.equal(formatAdminUtc(null), "—");
});

test("Stage 9.4 admin routes, layout & service enforce RBAC, CSRF, no-store, instant=false & zero secrets", () => {
  const overviewRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/admin/instadm/overview/route.ts"),
    "utf8"
  );
  assert.match(overviewRoute, /requireAdminPermission\("automation\.read",\s*\{\s*stepUp:\s*false\s*\}\)/);
  assert.match(overviewRoute, /verifySameOrigin\(request\)/);
  assert.match(overviewRoute, /requireAdminPermission\("automation\.ops"\)/);
  assert.match(overviewRoute, /"Cache-Control":\s*"no-store"/);

  const controlService = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/admin/instadm-control.ts"),
    "utf8"
  );
  assert.doesNotMatch(controlService, /credentials_ciphertext|encrypted_access_token|encrypted_api_key/);
  assert.match(controlService, /admin_audit_logs/);

  const adminLayout = fs.readFileSync(
    path.join(WEB_ROOT, "app/admin/layout.tsx"),
    "utf8"
  );
  assert.match(adminLayout, /href:\s*"\/admin\/instadm"/);

  const adminPage = fs.readFileSync(
    path.join(WEB_ROOT, "app/admin/instadm/page.tsx"),
    "utf8"
  );
  assert.match(adminPage, /export const instant = false;/);
  assert.match(adminPage, /requireAdminPagePermission\("automation\.read"\)/);
});
