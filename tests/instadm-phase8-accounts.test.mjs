import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 8.5 accounts EN & ES dictionaries share exact keys and preserve Phase 4/5 labels", () => {
  const enKeys = Object.keys(INSTADM_MESSAGES_EN.accounts).sort();
  const esKeys = Object.keys(INSTADM_MESSAGES_ES.accounts).sort();
  assert.deepEqual(enKeys, esKeys);

  assert.equal(INSTADM_MESSAGES_EN.accounts.modeSandbox, "Sandbox Simulator Mode");
  assert.equal(INSTADM_MESSAGES_EN.accounts.emptyTitle, "No Instagram accounts connected yet");
  assert.equal(INSTADM_MESSAGES_EN.accounts.tokenHealthy, "Token healthy");
  assert.equal(INSTADM_MESSAGES_EN.accounts.connectSandbox, "Connect sandbox account");
});

test("Stage 8.5 Accounts UI enforces UTC formatters, hydration guard, standalone links & Phase 4-7 selectors", () => {
  const src = fs.readFileSync(
    path.join(WEB_ROOT, "components/instadm/accounts-client.tsx"),
    "utf8"
  );
  assert.match(src, /useIsHydrated/);
  assert.match(src, /formatUtcDateTime/);
  assert.match(src, /useInstadmI18n/);
  assert.equal(/\.toLocale\w*\s*\(/.test(src), false);

  for (const id of [
    "instadm-operating-mode",
    "sandbox-username-input",
    "connect-sandbox-btn",
    "ig-account-card",
    "toggle-pause-btn",
    "refresh-token-btn",
    "resubscribe-webhook-btn",
    "member-readonly-notice",
    "accounts-feedback-banner",
    "accounts-open-inbox-link",
    "accounts-open-content-link",
    "inbox-reply-send",
    "sim-run-workers-btn",
    "webhook-diagnostics-panel",
  ]) {
    assert.ok(src.includes(id), `Expected accounts-client.tsx to preserve "${id}"`);
  }

  assert.match(src, /\/dashboard\/automation\/inbox/);
  assert.match(src, /\/dashboard\/automation\/content/);
});
