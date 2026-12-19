import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 9.7 DPDP export projects all non-secret InstaDM datasets & never exposes secrets or raw payloads", () => {
  const exportSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/account/export/route.ts"),
    "utf8"
  );

  const requiredTables = [
    "instagram_connections",
    "automation_rules",
    "instadm_rule_versions",
    "instadm_tracked_links",
    "instadm_rule_version_links",
    "instadm_contacts",
    "instadm_deliveries",
    "instadm_delivery_actions",
    "instadm_link_clicks",
    "instadm_inbound_events",
    "instadm_sandbox_messages",
    "instadm_audit_logs",
    "instadm_buffer_integrations",
    "instadm_notification_preferences",
  ];
  for (const tbl of requiredTables) {
    assert.ok(exportSrc.includes(tbl), `Export missing ${tbl}`);
  }

  assert.match(exportSrc, /"Cache-Control":\s*"no-store"/);
  assert.doesNotMatch(
    exportSrc,
    /credentials_ciphertext|encrypted_access_token|encrypted_api_key|visitor_hash|rate_limit_key_hmac|,\s*payload\b|\bpayload,/
  );
});

test("Stage 9.7 retention cleanup protects OUTCOME_UNKNOWN, replay windows & runs via maintenance runner", () => {
  const retentionSql = fs.readFileSync(
    path.join(
      WEB_ROOT,
      "supabase/migrations/20261218080000_instadm_phase9_privacy_retention.sql"
    ),
    "utf8"
  );
  assert.match(retentionSql, /instadm_purge_expired_inbound_events/);
  assert.match(retentionSql, /instadm_run_privacy_retention_cleanup/);
  assert.match(retentionSql, /last_duplicate_at <= v_now - INTERVAL '24 hours'/);
  assert.match(retentionSql, /OUTCOME_UNKNOWN/);
  assert.match(retentionSql, /closed_anonymized/);

  const runnerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/maintenance/runner.ts"),
    "utf8"
  );
  assert.match(runnerSrc, /runPrivacyRetentionCleanupRpc/);
});
