import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_TRANSITION_MATRIX,
  canAcceptContinuationInteraction,
  DELIVERY_TRANSITION_MATRIX,
  LOGICAL_ACTION_STATES,
  LOGICAL_DELIVERY_STATES,
  mapDbActionToLogicalState,
  mapDbDeliveryToLogicalState,
  mapLogicalStateToDbDelivery,
  OUTBOUND_JOB_STATES,
  SEND_ATTEMPT_STATES,
  SEND_ATTEMPT_TRANSITION_MATRIX,
  TERMINAL_ACTION_STATES,
  TERMINAL_DELIVERY_STATES,
  transitionActionState,
  transitionDeliveryState,
  transitionOutboundJobState,
  transitionSendAttemptState,
} from "../lib/server/instadm/delivery/state-machine.ts";

test("Stage 7.1 enumerates complete separated lifecycles and Phase 6 DB status compatibility", () => {
  assert.equal(LOGICAL_DELIVERY_STATES.length, 12);
  assert.equal(LOGICAL_ACTION_STATES.length, 11);
  assert.equal(OUTBOUND_JOB_STATES.length, 7);
  assert.equal(SEND_ATTEMPT_STATES.length, 8);

  assert.ok(DELIVERY_TRANSITION_MATRIX.length >= 20);
  assert.ok(ACTION_TRANSITION_MATRIX.length >= 20);
  assert.ok(SEND_ATTEMPT_TRANSITION_MATRIX.length >= 6);

  // Delivery DB compatibility mapping preserves Phase 6 statuses without losing logical specificity
  assert.deepEqual(mapLogicalStateToDbDelivery("AWAITING_OPENING"), {
    dbStatus: "AWAITING_RESPONSE",
    stage: "AWAITING_OPENING",
    compatiblePhase6Status: "AWAITING_RESPONSE",
    displayStatus: "AWAITING_TAP",
  });
  assert.deepEqual(mapLogicalStateToDbDelivery("EXPIRED"), {
    dbStatus: "EXPIRED",
    stage: "COMPLETED",
    compatiblePhase6Status: "FAILED",
    displayStatus: "FAILED",
  });
  assert.equal(
    mapDbDeliveryToLogicalState({
      dbStatus: "SKIPPED",
      stage: "COMPLETED",
      errorCode: "ONCE_PER_CONTACT",
    }),
    "SUPPRESSED"
  );
  assert.equal(
    mapDbActionToLogicalState({ outcome: "outcome_unknown" }),
    "OUTCOME_UNKNOWN"
  );
  assert.equal(
    mapDbActionToLogicalState({ actionState: null, outcome: null, dependsOnSatisfied: false }),
    "BLOCKED"
  );
});

test("Stage 7.1 delivery transition matrix enforces expected states, terminal immutability, generation & auth", () => {
  // Valid happy path: PENDING -> PROCESSING -> AWAITING_OPENING -> PROCESSING (gen bumps 0 -> 1) -> SENT
  const r1 = transitionDeliveryState({
    currentState: "PENDING",
    expectedPreviousState: "PENDING",
    targetState: "PROCESSING",
    currentGeneration: 0,
    dispatchAuthorized: true,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.nextGeneration, 0);

  const r2 = transitionDeliveryState({
    currentState: "PROCESSING",
    expectedPreviousState: "PROCESSING",
    targetState: "AWAITING_OPENING",
    currentGeneration: 0,
  });
  assert.equal(r2.ok, true);
  if (r2.ok) {
    assert.equal(r2.deliveryConfirmation, "provider_accepted_not_read_receipt");
  }

  // Missing verified interaction or stale generation must fail
  const badNoTap = transitionDeliveryState({
    currentState: "AWAITING_OPENING",
    expectedPreviousState: "AWAITING_OPENING",
    targetState: "PROCESSING",
    currentGeneration: 0,
    expectedGeneration: 0,
    hasVerifiedInteraction: false,
    dispatchAuthorized: true,
  });
  assert.equal(badNoTap.ok, false);
  if (!badNoTap.ok) {
    assert.equal(badNoTap.code, "INTERACTION_EVIDENCE_REQUIRED");
  }

  const badStaleGen = transitionDeliveryState({
    currentState: "AWAITING_OPENING",
    expectedPreviousState: "AWAITING_OPENING",
    targetState: "PROCESSING",
    currentGeneration: 1,
    expectedGeneration: 0,
    hasVerifiedInteraction: true,
    dispatchAuthorized: true,
  });
  assert.equal(badStaleGen.ok, false);
  if (!badStaleGen.ok) {
    assert.equal(badStaleGen.code, "STALE_CONTINUATION_GENERATION");
  }

  const r3 = transitionDeliveryState({
    currentState: "AWAITING_OPENING",
    expectedPreviousState: "AWAITING_OPENING",
    targetState: "PROCESSING",
    currentGeneration: 0,
    expectedGeneration: 0,
    hasVerifiedInteraction: true,
    dispatchAuthorized: true,
  });
  assert.equal(r3.ok, true);
  if (r3.ok) {
    assert.equal(r3.nextGeneration, 1);
  }

  const r4 = transitionDeliveryState({
    currentState: "PROCESSING",
    expectedPreviousState: "PROCESSING",
    targetState: "SENT",
    currentGeneration: 1,
  });
  assert.equal(r4.ok, true);
  if (r4.ok) {
    assert.equal(r4.terminal, true);
    assert.equal(r4.deliveryConfirmation, "provider_accepted_not_read_receipt");
  }

  // Every terminal state refuses returning to active execution
  for (const termState of TERMINAL_DELIVERY_STATES) {
    const rev = transitionDeliveryState({
      currentState: termState,
      expectedPreviousState: termState,
      targetState: "PENDING",
      currentGeneration: 1,
      operatorAuthorized: true,
    });
    assert.equal(rev.ok, false);
    if (!rev.ok) {
      assert.equal(rev.code, "TERMINAL_STATE_IMMUTABLE");
    }
  }

  // OUTCOME_UNKNOWN cannot return to PENDING / PROCESSING even with worker claim
  const badUnknownRetry = transitionDeliveryState({
    currentState: "OUTCOME_UNKNOWN",
    expectedPreviousState: "OUTCOME_UNKNOWN",
    targetState: "PENDING",
    currentGeneration: 0,
    dispatchAuthorized: true,
  });
  assert.equal(badUnknownRetry.ok, false);
  if (!badUnknownRetry.ok) {
    assert.equal(badUnknownRetry.code, "OUTCOME_UNKNOWN_RETRY_FORBIDDEN");
  }

  // Operator reconciliation requires authorization + definitive unsent proof when closing FAILED
  const unauthReconcile = transitionDeliveryState({
    currentState: "OUTCOME_UNKNOWN",
    expectedPreviousState: "OUTCOME_UNKNOWN",
    targetState: "SENT",
    currentGeneration: 0,
    operatorAuthorized: false,
  });
  assert.equal(unauthReconcile.ok, false);
  if (!unauthReconcile.ok) {
    assert.equal(unauthReconcile.code, "AUTHORIZATION_REQUIRED");
  }

  const authReconcile = transitionDeliveryState({
    currentState: "OUTCOME_UNKNOWN",
    expectedPreviousState: "OUTCOME_UNKNOWN",
    targetState: "SENT",
    currentGeneration: 0,
    operatorAuthorized: true,
  });
  assert.equal(authReconcile.ok, true);
});

test("Stage 7.1 action state machine enforces dependencies, capabilities, worker fencing & non-retryable unknown outcomes", () => {
  // Blocked content DM cannot become READY if dependencies are unsatisfied
  const blockedFail = transitionActionState({
    actionKind: "content_dm",
    triggerType: "COMMENT",
    currentState: "BLOCKED",
    expectedPreviousState: "BLOCKED",
    targetState: "READY",
    dependenciesSatisfied: false,
    currentGeneration: 0,
  });
  assert.equal(blockedFail.ok, false);
  if (!blockedFail.ok) {
    assert.equal(blockedFail.code, "DEPENDENCY_NOT_SATISFIED");
  }

  // public_reply blocked on MESSAGE trigger
  const pubOnDm = transitionActionState({
    actionKind: "public_reply",
    triggerType: "MESSAGE",
    currentState: "READY",
    expectedPreviousState: "READY",
    targetState: "RESERVED",
    dependenciesSatisfied: true,
    capabilitySupported: true,
    currentGeneration: 0,
    dispatchAuthorized: true,
    expectedFenceToken: 2,
    actualFenceToken: 2,
  });
  assert.equal(pubOnDm.ok, false);
  if (!pubOnDm.ok) {
    assert.equal(pubOnDm.code, "ACTION_NOT_SUPPORTED_ON_TRIGGER");
  }

  // Conflicting stale worker fence is rejected on RESERVED -> DISPATCHING and DISPATCHING -> PROVIDER_ACCEPTED
  const staleFence = transitionActionState({
    actionKind: "opening_dm",
    triggerType: "COMMENT",
    currentState: "RESERVED",
    expectedPreviousState: "RESERVED",
    targetState: "DISPATCHING",
    dependenciesSatisfied: true,
    capabilitySupported: true,
    currentGeneration: 0,
    dispatchAuthorized: true,
    expectedFenceToken: 2,
    actualFenceToken: 3,
  });
  assert.equal(staleFence.ok, false);
  if (!staleFence.ok) {
    assert.equal(staleFence.code, "STALE_WORKER_FENCE");
  }

  // Ambiguous outcome on DISPATCHING moves to OUTCOME_UNKNOWN cleanly, then refuses normal retries
  const toUnknown = transitionActionState({
    actionKind: "content_dm",
    triggerType: "COMMENT",
    currentState: "DISPATCHING",
    expectedPreviousState: "DISPATCHING",
    targetState: "OUTCOME_UNKNOWN",
    dependenciesSatisfied: true,
    currentGeneration: 1,
  });
  assert.equal(toUnknown.ok, true);

  for (const autoTarget of ["READY", "RESERVED", "DISPATCHING", "RETRY_SCHEDULED"]) {
    const blockedRetry = transitionActionState({
      actionKind: "content_dm",
      triggerType: "COMMENT",
      currentState: "OUTCOME_UNKNOWN",
      expectedPreviousState: "OUTCOME_UNKNOWN",
      targetState: autoTarget,
      dependenciesSatisfied: true,
      currentGeneration: 1,
      operatorAuthorized: true,
    });
    assert.equal(blockedRetry.ok, false);
    if (!blockedRetry.ok) {
      assert.equal(blockedRetry.code, "OUTCOME_UNKNOWN_RETRY_FORBIDDEN");
    }
  }

  // Terminal action states never revert
  for (const termAction of TERMINAL_ACTION_STATES) {
    const illegal = transitionActionState({
      actionKind: "content_dm",
      triggerType: "MESSAGE",
      currentState: termAction,
      expectedPreviousState: termAction,
      targetState: "READY",
      dependenciesSatisfied: true,
      currentGeneration: 0,
      operatorAuthorized: true,
    });
    assert.equal(illegal.ok, false);
    if (!illegal.ok) {
      assert.equal(illegal.code, "TERMINAL_STATE_IMMUTABLE");
    }
  }

  // Dead-letter replay only succeeds with both operator authorization AND definitivelyUnsentConfirmed
  const unsafeReplay = transitionActionState({
    actionKind: "public_reply",
    triggerType: "COMMENT",
    currentState: "DEAD_LETTERED",
    expectedPreviousState: "DEAD_LETTERED",
    targetState: "READY",
    dependenciesSatisfied: true,
    currentGeneration: 1,
    operatorAuthorized: true,
    definitivelyUnsentConfirmed: false,
  });
  assert.equal(unsafeReplay.ok, false);
  if (!unsafeReplay.ok) {
    assert.equal(unsafeReplay.code, "NOT_DEFINITIVELY_UNSENT");
  }

  const safeReplay = transitionActionState({
    actionKind: "public_reply",
    triggerType: "COMMENT",
    currentState: "DEAD_LETTERED",
    expectedPreviousState: "DEAD_LETTERED",
    targetState: "READY",
    dependenciesSatisfied: true,
    currentGeneration: 1,
    operatorAuthorized: true,
    definitivelyUnsentConfirmed: true,
  });
  assert.equal(safeReplay.ok, true);
});

test("Stage 7.1 send-attempt, outbound-job & continuation eligibility guard duplicate sends and early tap races", () => {
  // Concurrent duplicate promotion on same reserved attempt fails once state advances or fence mismatches
  const firstPromote = transitionSendAttemptState({
    currentState: "reserved",
    expectedPreviousState: "reserved",
    targetState: "dispatching",
    expectedFenceToken: 5,
    actualFenceToken: 5,
  });
  assert.equal(firstPromote.ok, true);

  const duplicatePromote = transitionSendAttemptState({
    currentState: "dispatching",
    expectedPreviousState: "reserved",
    targetState: "dispatching",
    expectedFenceToken: 5,
    actualFenceToken: 5,
  });
  assert.equal(duplicatePromote.ok, false);
  if (!duplicatePromote.ok) {
    assert.equal(duplicatePromote.code, "INVALID_PREVIOUS_STATE");
  }

  // Outbound job outcome_unknown refuses auto-retry
  const jobRetryUnknown = transitionOutboundJobState({
    currentState: "outcome_unknown",
    expectedPreviousState: "outcome_unknown",
    targetState: "ready",
    operatorAuthorized: true,
  });
  assert.equal(jobRetryUnknown.ok, false);
  if (!jobRetryUnknown.ok) {
    assert.equal(jobRetryUnknown.code, "OUTCOME_UNKNOWN_RETRY_FORBIDDEN");
  }

  // Continuation accepts valid early interaction hold when gate attempt succeeded before DB finalize
  const earlyTap = canAcceptContinuationInteraction({
    deliveryState: "PROCESSING",
    currentGeneration: 0,
    eventGeneration: 0,
    hasVerifiedInteraction: true,
    activeGateAttemptState: "provider_accepted",
    followGateEnabled: false,
    followPromptsUsed: 0,
    maxFollowPrompts: 3,
  });
  assert.deepEqual(earlyTap, {
    eligible: true,
    mode: "early_interaction_hold",
    nextAction: "content_dm",
  });

  // Unknown-outcome processing never accepts early interaction bypass
  const unknownBypass = canAcceptContinuationInteraction({
    deliveryState: "OUTCOME_UNKNOWN",
    currentGeneration: 0,
    eventGeneration: 0,
    hasVerifiedInteraction: true,
    activeGateAttemptState: "outcome_unknown",
    followGateEnabled: false,
    followPromptsUsed: 0,
    maxFollowPrompts: 3,
  });
  assert.equal(unknownBypass.eligible, false);
});
