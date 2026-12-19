import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");

test("Phase 10.7 analytics UTC midnight window alignment and UI error-vs-zero guard", () => {
  const migSrc = read(
    "supabase/migrations/20261219020000_instadm_phase10_analytics_utc_window.sql"
  );
  assert.match(migSrc, /v_today_utc DATE := \(v_now AT TIME ZONE 'UTC'\)::date;/);
  assert.match(migSrc, /v_start_day_utc DATE := v_today_utc - \(v_days - 1\);/);
  assert.match(migSrc, /v_from TIMESTAMPTZ := \(v_start_day_utc::timestamp AT TIME ZONE 'UTC'\);/);

  const clientSrc = read("components/instadm/analytics-client.tsx");
  assert.match(clientSrc, /data-testid="analytics-error-state"/);
  assert.match(clientSrc, /messages\.common\.retry/);
});

test("Phase 10.7 inbox enforces cursor pagination, newest-first window, and scroll preservation", () => {
  const sbxSrc = read(
    "lib/server/instadm/providers/sandbox/sandbox-instagram.provider.ts"
  );
  assert.match(sbxSrc, /listConversationsPage\(/);
  assert.match(sbxSrc, /listMessagesPage\(/);
  assert.match(sbxSrc, /maxScanRows = 2000/);
  assert.equal(/\.limit\(200\)/.test(sbxSrc), false);

  const inboxSrc = read("components/instadm/inbox-client.tsx");
  assert.match(inboxSrc, /data-testid="inbox-load-more-convs"/);
  assert.match(inboxSrc, /data-testid="inbox-load-older-msgs"/);
  assert.match(inboxSrc, /prevScrollHeight/);
  assert.match(inboxSrc, /activeConvIdRef\.current !== conversationId/);
  assert.equal(/recipientId:/.test(inboxSrc), false, "inbox-client must not send client recipientId");
});
