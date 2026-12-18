import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildAuditCursorFilter,
  clampAuditLimit,
  decodeAuditCursor,
  encodeAuditCursor,
  normalizeAuditActionFilter,
  resolveAuditSummaryKey,
  sanitizeAuditMetadata,
} from "../lib/server/instadm/audit/core.ts";
import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 8.8 audit cursor, limit clamping, action filter, and metadata secret sanitization hold", () => {
  assert.equal(clampAuditLimit(undefined), 25);
  assert.equal(clampAuditLimit("200"), 50);
  assert.equal(clampAuditLimit("0"), 1);

  assert.deepEqual(normalizeAuditActionFilter("all"), { ok: true, prefix: null });
  assert.deepEqual(normalizeAuditActionFilter("Automation"), {
    ok: true,
    prefix: "automation",
  });
  assert.equal(normalizeAuditActionFilter("bad;drop").ok, false);

  const validId = "550e8400-e29b-41d4-a716-446655440000";
  const encoded = encodeAuditCursor("2026-12-18T10:00:00.000Z", validId);
  const decoded = decodeAuditCursor(encoded);
  assert.deepEqual(decoded, {
    sortAt: "2026-12-18T10:00:00.000Z",
    id: validId,
  });
  assert.match(buildAuditCursorFilter(decoded), /created_at\.lt\.2026-12-18T10:00:00\.000Z/);
  assert.equal(decodeAuditCursor("invalid-hex"), null);

  const sanitized = sanitizeAuditMetadata({
    provider_mode: "sandbox",
    access_token: "super_secret_tok",
    api_key: "key_123",
    ip_hmac: "hmac_val",
    rule_name: "Reel Guide",
    count: 3,
    ok: true,
  });
  assert.deepEqual(sanitized, {
    provider_mode: "sandbox",
    rule_name: "Reel Guide",
    count: 3,
    ok: true,
  });

  assert.equal(resolveAuditSummaryKey("automation.created"), "automationCreated");
  assert.equal(resolveAuditSummaryKey("workspace.updated"), "workspaceRenamed");
  assert.equal(resolveAuditSummaryKey("member.role_changed"), "memberRoleUpdated");
  assert.equal(resolveAuditSummaryKey("unseen.custom"), "generic");
});

test("Stage 8.8 settings, workspaces, and team EN/ES keys match identically & preserve Phase 3 defaults", () => {
  for (const ns of ["settings", "workspaces", "team"]) {
    assert.deepEqual(
      Object.keys(INSTADM_MESSAGES_EN[ns]).sort(),
      Object.keys(INSTADM_MESSAGES_ES[ns]).sort(),
      `Mismatch in ${ns} keys`
    );
  }
  assert.deepEqual(
    Object.keys(INSTADM_MESSAGES_EN.settings.auditSummaries).sort(),
    Object.keys(INSTADM_MESSAGES_ES.settings.auditSummaries).sort()
  );

  assert.equal(INSTADM_MESSAGES_EN.workspaces.createButton, "Create team workspace");
  assert.equal(INSTADM_MESSAGES_EN.team.createInviteButton, "Create invite");
  assert.equal(INSTADM_MESSAGES_EN.team.rotateResendButton, "Rotate & resend");
});

test("Stage 8.8 Audit API, Settings SSR page, Team & Workspaces honor RBAC, UTC, and hydration rules", () => {
  const auditRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/instadm/workspaces/[id]/audit/route.ts"),
    "utf8"
  );
  assert.match(auditRoute, /permission:\s*"audit\.read"/);

  const settingsPage = fs.readFileSync(
    path.join(WEB_ROOT, "app/dashboard/automation/settings/page.tsx"),
    "utf8"
  );
  assert.match(settingsPage, /export const instant = false;/);
  assert.match(settingsPage, /redirect\("\/signin"\)/);
  assert.match(settingsPage, /audit\.read/);

  for (const rel of [
    "components/instadm/workspace-settings-client.tsx",
    "components/instadm/team-client.tsx",
    "components/instadm/workspaces-client.tsx",
  ]) {
    const src = fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");
    assert.match(src, /useIsHydrated/, `${rel} must use useIsHydrated`);
    assert.match(src, /useInstadmI18n/, `${rel} must use useInstadmI18n`);
    assert.equal(
      /\.toLocale\w*\s*\(/.test(src),
      false,
      `${rel} must avoid locale-unsafe .toLocale*`
    );
  }
});
