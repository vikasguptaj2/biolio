import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildRecordOutcomeRpcFields,
  getActiveCooldownRemainingSeconds,
  isDeliveryTerminalOrLocked,
  isMessagingEligibilityExpired,
} from "../lib/server/instadm/engine/delivery-core.ts";
import { verifyPostbackDeliveryOwnership } from "../lib/server/instadm/engine/inbound-event-handler-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 7.5 postback ownership allows early interaction hold in PROCESSING while rejecting terminal/completed stages", () => {
  const base = {
    id: "del-1",
    workspaceId: "ws-1",
    connectionId: "conn-1",
    contactExternalId: "igsid-1",
    status: "PROCESSING",
    stage: "PENDING",
  };

  assert.equal(
    verifyPostbackDeliveryOwnership({
      delivery: base,
      expectedWorkspaceId: "ws-1",
      expectedConnectionId: "conn-1",
      senderExternalId: "igsid-1",
    }),
    true
  );

  assert.equal(
    verifyPostbackDeliveryOwnership({
      delivery: { ...base, stage: "COMPLETED" },
      expectedWorkspaceId: "ws-1",
      expectedConnectionId: "conn-1",
      senderExternalId: "igsid-1",
    }),
    false
  );

  assert.equal(
    verifyPostbackDeliveryOwnership({
      delivery: { ...base, status: "OUTCOME_UNKNOWN", stage: "AWAITING_OPENING" },
      expectedWorkspaceId: "ws-1",
      expectedConnectionId: "conn-1",
      senderExternalId: "igsid-1",
    }),
    false
  );
});

test("Stage 7.5 delivery core enforces terminal/locked guards, eligibility expiry, cooldowns & outcome RPC mappings", () => {
  for (const locked of [
    "OUTCOME_UNKNOWN",
    "CANCELED",
    "FAILED",
    "SKIPPED",
    "SUPPRESSED",
    "EXPIRED",
  ]) {
    assert.equal(isDeliveryTerminalOrLocked(locked), true);
  }
  for (const active of ["PLANNED", "QUEUED", "PROCESSING", "AWAITING_RESPONSE", "SENT"]) {
    assert.equal(isDeliveryTerminalOrLocked(active), false);
  }

  const nowMs = Date.parse("2026-12-18T12:00:00.000Z");
  assert.equal(isMessagingEligibilityExpired(null, nowMs), false);
  assert.equal(isMessagingEligibilityExpired("2026-12-18T11:59:59.000Z", nowMs), true);
  assert.equal(isMessagingEligibilityExpired("2026-12-18T13:00:00.000Z", nowMs), false);

  assert.equal(getActiveCooldownRemainingSeconds(null, nowMs), null);
  assert.equal(getActiveCooldownRemainingSeconds("2026-12-18T11:55:00.000Z", nowMs), null);
  assert.equal(getActiveCooldownRemainingSeconds("2026-12-18T12:01:30.000Z", nowMs), 90);
  assert.equal(getActiveCooldownRemainingSeconds("2026-12-19T12:00:00.000Z", nowMs), 3600);

  const acc = buildRecordOutcomeRpcFields(
    {
      ok: true,
      outcome: "confirmed_acceptance",
      providerMode: "sandbox",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: "sbx_mid_1",
      httpStatus: 200,
      errorCode: null,
      errorSubcode: null,
      sanitizedSummary: "Accepted",
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: false,
    },
    {
      nextDeliveryStatus: "AWAITING_RESPONSE",
      nextDeliveryStage: "AWAITING_OPENING",
      incrementFollowPrompts: false,
    }
  );
  assert.equal(acc.providerOutcome, "confirmed_acceptance");
  assert.equal(acc.nextDeliveryStatus, "AWAITING_RESPONSE");
  assert.equal(acc.needsReauth, false);

  // Public reply acceptance must NOT override primary delivery status/stage
  const pubAcc = buildRecordOutcomeRpcFields(
    {
      ok: true,
      outcome: "confirmed_acceptance",
      providerMode: "live",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: "cmt_reply_1",
      httpStatus: 200,
      errorCode: null,
      errorSubcode: null,
      sanitizedSummary: "Public reply accepted",
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: false,
    },
    {
      nextDeliveryStatus: "SENT",
      nextDeliveryStage: "COMPLETED",
      incrementFollowPrompts: false,
      isPublicReplyAction: true,
    }
  );
  assert.equal(pubAcc.nextDeliveryStatus, undefined);
  assert.equal(pubAcc.nextDeliveryStage, undefined);

  const authFail = buildRecordOutcomeRpcFields(
    {
      ok: false,
      outcome: "auth_failure",
      providerMode: "live",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: null,
      httpStatus: 401,
      errorCode: "META_AUTH_190",
      errorSubcode: "463",
      sanitizedSummary: "Token expired",
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: true,
    },
    { incrementFollowPrompts: false }
  );
  assert.equal(authFail.providerOutcome, "auth_failure");
  assert.equal(authFail.needsReauth, true);

  const rlFail = buildRecordOutcomeRpcFields(
    {
      ok: false,
      outcome: "rate_limited",
      providerMode: "live",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: null,
      httpStatus: 429,
      errorCode: "META_RATE_LIMITED",
      errorSubcode: null,
      sanitizedSummary: "Too many calls",
      retryAfterSeconds: 45,
      cooldownSeconds: 60,
      definitivelyUnsent: true,
    },
    { incrementFollowPrompts: false }
  );
  assert.equal(rlFail.providerOutcome, "rate_limited");
  assert.equal(rlFail.retryAfterSeconds, 45);
  assert.equal(rlFail.cooldownSeconds, 60);
});

test("Stage 7.5 execution engine, inbound DAG planner, and channel session contracts use Phase 7 atomic RPCs", () => {
  const deliverySrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/delivery-service.ts"),
    "utf8"
  );
  assert.match(deliverySrc, /export async function executeLeasedOutboundJob/);
  assert.match(deliverySrc, /instadm_reserve_outbound_dispatch/);
  assert.match(deliverySrc, /instadm_mark_dispatch_started/);
  assert.match(deliverySrc, /instadm_record_dispatch_outcome/);
  assert.match(deliverySrc, /p_allow_late_acceptance_save: true/);
  assert.match(deliverySrc, /listImmutableSlugsForRuleVersion/);
  assert.match(deliverySrc, /dispatchOutboundViaProvider/);

  const handlerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/inbound-event-handler.ts"),
    "utf8"
  );
  assert.match(handlerSrc, /createCompleteDeliveryDagPlan/);
  assert.match(handlerSrc, /instadm_plan_delivery_with_actions/);
  assert.match(handlerSrc, /instadm_record_postback_continuation_v2/);
  assert.match(handlerSrc, /listImmutableSlugsForRuleVersion/);

  const accSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/accounts/service.ts"),
    "utf8"
  );
  assert.match(accSrc, /loginProduct,/);
  assert.match(accSrc, /grantedScopes:/);
});
