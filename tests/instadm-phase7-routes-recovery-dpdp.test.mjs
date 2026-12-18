import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mapDbDeliveryStatusToDisplay,
  normalizeDeliveryStatusFilter,
} from "../lib/instadm/automation-schemas.ts";
import {
  normalizeDeliveryRecoveryRequest,
  parseDeliveryActionRowToDto,
  parseDeliveryRowToDto,
  parseSendAttemptRpcPayload,
  resolveActivityDbStatusFilter,
} from "../lib/server/instadm/activity/core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 7.7 Phase 7 delivery status normalization & filter mapping handles PLANNED, SUPPRESSED, and EXPIRED cleanly", () => {
  assert.equal(mapDbDeliveryStatusToDisplay("PLANNED", "PENDING"), "PENDING");
  assert.equal(mapDbDeliveryStatusToDisplay("SUPPRESSED", "COMPLETED"), "SKIPPED");
  assert.equal(mapDbDeliveryStatusToDisplay("EXPIRED", "COMPLETED"), "FAILED");

  assert.equal(normalizeDeliveryStatusFilter("expired"), "EXPIRED");
  assert.equal(normalizeDeliveryStatusFilter("suppressed"), "SUPPRESSED");
  assert.equal(normalizeDeliveryStatusFilter("planned"), "PLANNED");

  assert.deepEqual(resolveActivityDbStatusFilter("FAILED"), {
    dbStatuses: ["FAILED", "OUTCOME_UNKNOWN", "EXPIRED"],
  });
  assert.deepEqual(resolveActivityDbStatusFilter("SKIPPED"), {
    dbStatuses: ["SKIPPED", "CANCELED", "SUPPRESSED"],
  });
  assert.deepEqual(resolveActivityDbStatusFilter("EXPIRED"), {
    dbStatuses: ["EXPIRED"],
  });
});

test("Stage 7.7 delivery/action DTOs and send-attempt/recovery-audit parsers expose full Phase 7 lineage", () => {
  const dto = parseDeliveryRowToDto(
    {
      id: "del-p7-1",
      workspace_id: "ws-1",
      connection_id: "conn-1",
      rule_id: "rule-1",
      rule_version_id: "ver-1",
      contact_id: "cnt-1",
      contact_external_id: "ig-user-1",
      trigger_kind: "comment",
      matched_keyword: "LINK",
      trigger_text: "Send link",
      status: "EXPIRED",
      stage: "COMPLETED",
      follow_prompts: 0,
      last_error_code: "MESSAGING_ELIGIBILITY_EXPIRED",
      last_error_message: "Window elapsed.",
      delivery_confirmation: null,
      messaging_eligibility_expires_at: "2026-12-17T08:00:00.000Z",
      reconciled_at: "2026-12-18T00:00:00.000Z",
      reconciled_by: "usr-1",
      attempt_count: 1,
      created_at: "2026-12-10T08:00:00.000Z",
      sent_at: null,
      failed_at: "2026-12-17T08:01:00.000Z",
    },
    {
      mapDisplayStatus: mapDbDeliveryStatusToDisplay,
      ruleName: "Guide Delivery",
      contactUsername: "reader",
      channelUsername: "creator_sbx",
      providerMode: "sandbox",
    }
  );
  assert.equal(dto.status, "FAILED");
  assert.equal(dto.errorCode, "MESSAGING_ELIGIBILITY_EXPIRED");
  assert.equal(dto.ruleVersionId, "ver-1");
  assert.equal(dto.reconciledBy, "usr-1");

  const actionDto = parseDeliveryActionRowToDto({
    id: "act-p7-1",
    delivery_id: "del-p7-1",
    attempt_number: 1,
    action_kind: "content_dm",
    action_state: "OUTCOME_UNKNOWN",
    depends_on_action_id: "act-parent-1",
    step_tag: "content",
    outcome: "outcome_unknown",
    http_status: 504,
    provider_message_id: null,
    provider_error_code: "META_GATEWAY_TIMEOUT",
    provider_error_subcode: null,
    response_summary: "Upstream timeout",
    outcome_unknown_at: "2026-12-17T08:00:10.000Z",
    created_at: "2026-12-17T08:00:00.000Z",
    completed_at: null,
  });
  assert.equal(actionDto.actionState, "OUTCOME_UNKNOWN");
  assert.equal(actionDto.dependsOnActionId, "act-parent-1");
  assert.equal(actionDto.outcomeUnknownAt, "2026-12-17T08:00:10.000Z");

  const parsedRpc = parseSendAttemptRpcPayload({
    attempts: [
      {
        id: "att-1",
        delivery_id: "del-p7-1",
        action_id: "act-p7-1",
        attempt_number: 1,
        action_kind: "content_dm",
        provider_mode: "sandbox",
        status: "outcome_unknown",
        provider_outcome: "outcome_unknown",
        http_status: 504,
        provider_error_code: "META_GATEWAY_TIMEOUT",
        sanitized_summary: "Gateway timeout after write",
        reserved_at: "2026-12-17T08:00:00.000Z",
      },
    ],
    recovery_audit: [
      {
        id: "aud-1",
        operation: "reconcile_outcome_unknown",
        previous_delivery_state: "OUTCOME_UNKNOWN",
        new_delivery_state: "SENT",
        previous_action_state: "OUTCOME_UNKNOWN",
        new_action_state: "PROVIDER_ACCEPTED",
        evidence_type: "meta_inbox_verified",
        reason: "Confirmed delivered in Meta Business Suite",
        created_at: "2026-12-18T00:00:00.000Z",
      },
    ],
  });
  assert.equal(parsedRpc.sendAttempts.length, 1);
  assert.equal(parsedRpc.sendAttempts[0].status, "outcome_unknown");
  assert.equal(parsedRpc.recoveryAudit.length, 1);
  assert.equal(parsedRpc.recoveryAudit[0].evidenceType, "meta_inbox_verified");
});

test("Stage 7.7 normalizeDeliveryRecoveryRequest validates reconciliation and unsent cancellation strictly", () => {
  const validReconcile = normalizeDeliveryRecoveryRequest({
    action: "reconcile_unknown",
    attemptId: "11111111-1111-4111-8111-111111111111",
    resolution: "confirmed_accepted",
    evidenceType: "meta_inbox_verified",
    evidenceRef: "mid.12345",
    reason: "Observed in inbox",
  });
  assert.equal(validReconcile.ok, true);

  const missingEvidence = normalizeDeliveryRecoveryRequest({
    action: "reconcile_unknown",
    attemptId: "11111111-1111-4111-8111-111111111111",
    resolution: "confirmed_not_sent",
    evidenceType: "   ",
  });
  assert.equal(missingEvidence.ok, false);

  const validCancel = normalizeDeliveryRecoveryRequest({
    action: "cancel_unsent",
    actionId: "22222222-2222-4222-8222-222222222222",
    reason: "Campaign stopped",
  });
  assert.equal(validCancel.ok, true);

  const badAction = normalizeDeliveryRecoveryRequest({ action: "force_retry" });
  assert.equal(badAction.ok, false);
});

test("Stage 7.7 protected recovery routes & DPDP export/delete endpoints enforce auth, CSRF & Phase 7 cleanup", () => {
  const activityIdRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/instadm/activity/[id]/route.ts"),
    "utf8"
  );
  assert.match(activityIdRoute, /export async function GET/);
  assert.match(activityIdRoute, /export async function POST/);
  assert.match(activityIdRoute, /verifySameOrigin/);
  assert.match(activityIdRoute, /automations\.write/);
  assert.match(activityIdRoute, /executeWorkspaceDeliveryRecovery/);

  const adminQueueRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/admin/instadm/queues/route.ts"),
    "utf8"
  );
  assert.match(adminQueueRoute, /verifySameOrigin/);
  assert.match(adminQueueRoute, /automation\.ops/);
  assert.match(adminQueueRoute, /replay_unsent_dead_letter/);
  assert.match(adminQueueRoute, /cancel_unsent_action/);
  assert.match(adminQueueRoute, /reconcile_attempt/);

  const exportRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/account/export/route.ts"),
    "utf8"
  );
  assert.match(exportRoute, /instadm_rule_version_links/);
  assert.match(exportRoute, /rule_version_links/);

  const deleteRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/account/delete/route.ts"),
    "utf8"
  );
  assert.match(deleteRoute, /instadm_rule_version_links/);
  assert.match(deleteRoute, /WORKSPACE_CLOSED/);
  assert.match(deleteRoute, /cooldown_until:\s*null/);
});
