import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 9.6 account/workspace closure & Meta webhooks preserve OUTCOME_UNKNOWN and enforce idempotent deletion", () => {
  const migrationSrc = fs.readFileSync(
    path.join(
      WEB_ROOT,
      "supabase/migrations/20261218070000_instadm_phase9_lifecycle_hardening.sql"
    ),
    "utf8"
  );

  assert.match(migrationSrc, /instadm_cancel_unsent_connection_work/);
  assert.match(migrationSrc, /'DISPATCHING', 'PROVIDER_ACCEPTED', 'OUTCOME_UNKNOWN'/);
  assert.match(migrationSrc, /instadm_disconnect_instagram_connection/);
  assert.match(migrationSrc, /instadm_process_meta_deauthorize/);
  assert.match(migrationSrc, /instadm_process_meta_data_deletion/);
  assert.match(migrationSrc, /instadm_cleanup_closed_workspace/);
  assert.match(migrationSrc, /'duplicate',\s*true/);
  assert.match(migrationSrc, /EXCEPTION WHEN unique_violation THEN/);

  const deleteRouteSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/account/delete/route.ts"),
    "utf8"
  );
  assert.match(deleteRouteSrc, /instadm_cleanup_closed_workspace/);
  assert.doesNotMatch(
    deleteRouteSrc,
    /\.in\("status",\s*\["PLANNED",\s*"QUEUED",\s*"PROCESSING",\s*"AWAITING_RESPONSE"\]\)/
  );

  const reconcileSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/account/reconcile.ts"),
    "utf8"
  );
  assert.match(reconcileSrc, /instadm_cleanup_closed_workspace/);

  const accountServiceSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/accounts/service.ts"),
    "utf8"
  );
  assert.match(accountServiceSrc, /canceledDeliveriesCount/);
  assert.match(accountServiceSrc, /duplicate:\s*parsed\?\.duplicate\s*===\s*true/);
});
