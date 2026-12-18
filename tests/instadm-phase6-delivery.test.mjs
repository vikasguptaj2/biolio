import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDeliveryActionIdempotencyKey,
  mapFailureToDeliveryAndActionOutcomes,
  shouldReleasePrivateReplySlotOnError,
  validateDeliveryPreconditions,
} from "../lib/server/instadm/engine/delivery-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.9 precondition guard protects terminal deliveries, paused rules on start, and lets active taps continue", () => {
  // Duplicate start attempt on already SENT or AWAITING_RESPONSE delivery returns ALREADY_HANDLED
  assert.deepEqual(
    validateDeliveryPreconditions({
      step: "start",
      deliveryStatus: "SENT",
      connectionStatus: "connected",
      connectionDisconnectedAt: null,
      connectionPaused: false,
      ruleStatus: "ACTIVE",
    }),
    { proceed: false, reason: "ALREADY_HANDLED" }
  );

  // Rule paused before start -> SKIPPED AUTOMATION_PAUSED
  assert.deepEqual(
    validateDeliveryPreconditions({
      step: "start",
      deliveryStatus: "QUEUED",
      connectionStatus: "connected",
      connectionDisconnectedAt: null,
      connectionPaused: false,
      ruleStatus: "PAUSED",
    }),
    { proceed: false, reason: "AUTOMATION_PAUSED" }
  );

  // Tap continuation still finishes an in-flight AWAITING_RESPONSE delivery even if rule was paused later
  assert.deepEqual(
    validateDeliveryPreconditions({
      step: "postback",
      deliveryStatus: "AWAITING_RESPONSE",
      connectionStatus: "connected",
      connectionDisconnectedAt: null,
      connectionPaused: false,
      ruleStatus: "PAUSED",
    }),
    { proceed: true }
  );

  // Paused/disconnected channel halts both start and postback
  assert.deepEqual(
    validateDeliveryPreconditions({
      step: "postback",
      deliveryStatus: "AWAITING_RESPONSE",
      connectionStatus: "expired",
      connectionDisconnectedAt: null,
      connectionPaused: false,
      ruleStatus: "ACTIVE",
    }),
    { proceed: false, reason: "CHANNEL_INACTIVE" }
  );
});

test("Stage 6.9 error mapping preserves outcome_unknown lock and releases rolling budget only on definitive rejections", () => {
  assert.equal(shouldReleasePrivateReplySlotOnError("transient"), false);
  assert.equal(shouldReleasePrivateReplySlotOnError("outcome_unknown"), false);
  assert.equal(shouldReleasePrivateReplySlotOnError("comment_ineligible"), true);
  assert.equal(shouldReleasePrivateReplySlotOnError("auth"), true);

  assert.deepEqual(
    mapFailureToDeliveryAndActionOutcomes({
      category: "outcome_unknown",
      retryable: false,
      outcomeUnknown: true,
    }),
    {
      jobOutcome: "outcome_unknown",
      actionOutcome: "outcome_unknown",
      needsReauth: false,
    }
  );

  assert.deepEqual(
    mapFailureToDeliveryAndActionOutcomes({
      category: "auth",
      retryable: false,
      outcomeUnknown: false,
    }),
    {
      jobOutcome: "permanent_error",
      actionOutcome: "permanent_error",
      needsReauth: true,
    }
  );

  assert.deepEqual(
    mapFailureToDeliveryAndActionOutcomes({
      category: "rate_limit",
      retryable: true,
      outcomeUnknown: false,
    }),
    {
      jobOutcome: "transient_error",
      actionOutcome: "rate_limited",
      needsReauth: false,
    }
  );

  const key = buildDeliveryActionIdempotencyKey({
    deliveryId: "d1",
    actionKind: "follow_gate_dm",
    stepTag: "prompt:1",
    attemptNumber: 2,
  });
  assert.equal(key, "d1:follow_gate_dm:prompt:1:a2");
});

test("Stage 6.9 delivery engine and rate limiter enforce PostgreSQL slot accounting, action audit, and best-effort replies", () => {
  const rateSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/send-rate-limiter.ts"),
    "utf8"
  );
  assert.match(rateSrc, /PRIVATE_REPLIES_PER_HOUR = 750/);
  assert.match(rateSrc, /instadm_acquire_account_rate_slot/);
  assert.match(rateSrc, /instadm_release_account_rate_slot/);

  const delivSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/delivery-service.ts"),
    "utf8"
  );
  assert.match(delivSrc, /import "server-only"/);
  assert.match(delivSrc, /instadm_record_delivery_action/);
  assert.match(delivSrc, /markConnectionNeedsReauth/);
  assert.match(delivSrc, /shouldReleasePrivateReplySlotOnError/);
});
