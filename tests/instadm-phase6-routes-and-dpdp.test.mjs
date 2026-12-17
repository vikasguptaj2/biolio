import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDeliveryCursorFilter,
  parseDeliveryActionRowToDto,
  parseDeliveryRowToDto,
  resolveActivityDbStatusFilter,
} from "../lib/server/instadm/activity/core.ts";
import {
  decodeCursor,
  encodeCursor,
  mapDbDeliveryStatusToDisplay,
} from "../lib/instadm/automation-schemas.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.12 activity core translates display statuses, compound cursors, and delivery actions cleanly", () => {
  assert.deepEqual(resolveActivityDbStatusFilter("AWAITING_TAP"), {
    dbStatuses: ["AWAITING_RESPONSE"],
    stage: "AWAITING_OPENING",
  });
  assert.deepEqual(resolveActivityDbStatusFilter("AWAITING_FOLLOW"), {
    dbStatuses: ["AWAITING_RESPONSE"],
    stage: "AWAITING_FOLLOW",
  });
  assert.deepEqual(resolveActivityDbStatusFilter("FAILED"), {
    dbStatuses: ["FAILED", "OUTCOME_UNKNOWN", "EXPIRED"],
  });

  const c = encodeCursor("2026-12-17T08:00:00.000Z", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  const pos = decodeCursor(c);
  assert.ok(pos);
  assert.equal(
    buildDeliveryCursorFilter(pos),
    "created_at.lt.2026-12-17T08:00:00.000Z,and(created_at.eq.2026-12-17T08:00:00.000Z,id.lt.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa)"
  );

  const dto = parseDeliveryRowToDto(
    {
      id: "del-1",
      workspace_id: "ws-1",
      connection_id: "conn-1",
      rule_id: "rule-1",
      contact_id: "cnt-1",
      contact_external_id: "ext-1",
      trigger_kind: "comment",
      matched_keyword: "GUIDE",
      trigger_text: "Send GUIDE!",
      status: "AWAITING_RESPONSE",
      stage: "AWAITING_FOLLOW",
      follow_prompts: 1,
      last_error_code: null,
      last_error_message: null,
      public_reply_sent_at: "2026-12-17T08:00:05.000Z",
      attempt_count: 1,
      created_at: "2026-12-17T08:00:00.000Z",
      sent_at: null,
    },
    {
      mapDisplayStatus: mapDbDeliveryStatusToDisplay,
      ruleName: "VIP Rule",
      contactUsername: "alice",
      channelUsername: "studio_sbx",
      providerMode: "sandbox",
    }
  );
  assert.equal(dto.status, "AWAITING_FOLLOW");
  assert.equal(dto.publicReplySent, true);
  assert.equal(dto.automationName, "VIP Rule");
  assert.equal(dto.contact.username, "alice");

  const actionDto = parseDeliveryActionRowToDto({
    id: "act-1",
    delivery_id: "del-1",
    attempt_number: 1,
    action_kind: "follow_gate_dm",
    step_tag: "prompt:0",
    outcome: "accepted",
    http_status: 200,
    provider_message_id: "sbx_dm_1",
    provider_error_code: null,
    provider_error_subcode: null,
    response_summary: null,
    created_at: "2026-12-17T08:00:01.000Z",
    completed_at: "2026-12-17T08:00:02.000Z",
  });
  assert.equal(actionDto.stepTag, "prompt:0");
  assert.equal(actionDto.outcome, "accepted");
});

test("Stage 6.12 route handlers enforce RBAC permissions, CSRF same-origin, /l/[slug] safety & DPDP Phase 6 coverage", () => {
  const routes = [
    ["app/api/instadm/automations/route.ts", "automations.read", true],
    ["app/api/instadm/automations/[id]/route.ts", "automations.write", true],
    ["app/api/instadm/automations/[id]/status/route.ts", "automations.write", true],
    ["app/api/instadm/automations/[id]/duplicate/route.ts", "automations.write", true],
    ["app/api/instadm/contacts/route.ts", "contacts.read", false],
    ["app/api/instadm/activity/route.ts", "activity.read", false],
    ["app/api/instadm/activity/[id]/route.ts", "activity.read", false],
    ["app/api/instadm/dashboard/route.ts", "analytics.read", false],
    ["app/api/instadm/integrations/buffer/route.ts", "buffer.manage", true],
    ["app/api/instadm/integrations/buffer/organizations/route.ts", "buffer.manage", true],
    ["app/api/instadm/integrations/buffer/channels/route.ts", "automations.read", false],
    ["app/api/instadm/integrations/buffer/posts/route.ts", "automations.read", false],
    ["app/api/instadm/sandbox/accounts/[id]/taps/route.ts", "inbox.reply", true],
    ["app/api/instadm/sandbox/workers/run/route.ts", "automations.write", true],
  ];

  for (const [relPath, expectedPerm, hasWrite] of routes) {
    const src = fs.readFileSync(path.join(WEB_ROOT, relPath), "utf8");
    assert.match(src, /requireInstadmWorkspaceAccess/, `${relPath} missing auth guard`);
    assert.match(src, new RegExp(expectedPerm.replace(".", "\\.")), `${relPath} missing ${expectedPerm}`);
    assert.match(src, /handleRouteError/, `${relPath} missing handleRouteError`);
    if (hasWrite) {
      assert.match(src, /verifySameOrigin/, `${relPath} missing verifySameOrigin on write`);
    }
  }

  const slugSrc = fs.readFileSync(path.join(WEB_ROOT, "app/l/[slug]/route.ts"), "utf8");
  assert.match(slugSrc, /registerTrackedLinkClick/);
  assert.match(slugSrc, /resolveClientIp/);
  assert.match(slugSrc, /status:\s*302/);
  assert.match(slugSrc, /"Referrer-Policy",\s*"no-referrer"/);
  assert.match(slugSrc, /"Cache-Control",\s*"(?:private,\s*)?no-store"/);

  const proxySrc = fs.readFileSync(path.join(WEB_ROOT, "proxy.ts"), "utf8");
  assert.match(proxySrc, /"l",/);
  assert.match(proxySrc, /auth\/\|l\/\|r\//);

  const exportSrc = fs.readFileSync(path.join(WEB_ROOT, "app/api/account/export/route.ts"), "utf8");
  assert.match(exportSrc, /instadm_tracked_links/);
  assert.match(exportSrc, /instadm_contacts/);
  assert.match(exportSrc, /instadm_deliveries/);
  assert.match(exportSrc, /instadm_buffer_integrations/);

  const deleteSrc = fs.readFileSync(path.join(WEB_ROOT, "app/api/account/delete/route.ts"), "utf8");
  assert.match(deleteSrc, /status:\s*"PAUSED"/);
  assert.match(deleteSrc, /instadm_buffer_integrations/);
});
