import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");

test("Phase 10.8 DPDP export uses bounded <=500 pagination with exact counts and export_meta", () => {
  const src = read("app/api/account/export/route.ts");
  assert.match(src, /export_meta:/);
  assert.match(src, /truncated_tables:\s*truncatedTables/);
  assert.match(src, /complete:\s*truncatedTables\.length === 0/);
  assert.match(src, /fetchBoundedExportPages/);
  assert.match(src, /instadm_export_manual_message_sends/);
  assert.equal(/\.limit\(1001\)/.test(src), false);
  assert.equal(/\.limit\(500\)/.test(src), false);
  assert.equal(/\.limit\(1000\)/.test(src), false);
});

test("Phase 10.8 notifications check finalize RPC errors and cron/admin endpoints report truthful status", () => {
  const notifSvc = read("lib/server/instadm/notifications/service.ts");
  assert.match(notifSvc, /const \{ data: finData, error: finError \} = await db\.rpc/);
  assert.match(notifSvc, /reason: "finalize_rpc_failed"/);

  const reconcileSrc = read("app/api/jobs/reconcile/route.ts");
  assert.match(reconcileSrc, /suite\.failedTasks > 0/);
  assert.match(reconcileSrc, /providerErrors > 0/);
  assert.match(reconcileSrc, /status: overallStatus/);

  const purgeSrc = read("app/api/jobs/purge/route.ts");
  assert.match(purgeSrc, /failedSteps\.push\("abandoned_instadm_asset_cleanup"\)/);
  assert.match(purgeSrc, /skippedTaskKeys:/);

  const refreshSrc = read("app/api/jobs/refresh-tokens/route.ts");
  assert.match(refreshSrc, /isAlreadyRunning \? 409 : 200/);
  assert.match(refreshSrc, /isFailed \? 500 : isPartial \? 207 : 200/);

  const adminOverviewSrc = read("app/api/admin/instadm/overview/route.ts");
  assert.match(adminOverviewSrc, /result\.errorCode === "FLAGS_UNAVAILABLE"/);
  assert.match(adminOverviewSrc, /isFailed \? 500 : isPartial \? 207 : 200/);
});
