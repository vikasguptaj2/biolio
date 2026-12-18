/**
 * Authoritative Stage 7.1 State Machine for Biolio InstaDM Outbound Delivery.
 *
 * Enforces explicit, separate lifecycles and guarded transition matrices for:
 * - Overall automation delivery lifecycle
 * - Individual delivery-action lifecycle (dependencies, capabilities, generations)
 * - External provider send-attempt lifecycle (pre-dispatch reservation + reconciliation)
 * - Outbound PostgreSQL queue-job lifecycle
 *
 * Invariants:
 * - Terminal states never silently return to active/ready states.
 * - `OUTCOME_UNKNOWN` never auto-transitions into normal retry/ready states;
 *   recovery requires explicit operator authorization + authoritative evidence.
 * - Provider acceptance (`PROVIDER_ACCEPTED` / `SENT`) explicitly records
 *   `provider_accepted_not_read_receipt` (never claims recipient read/seen).
 */

import type {
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryActionKind,
  DeliveryActionOutcome,
  DisplayDeliveryStatusDto,
} from "../../../instadm/automation-schemas";
import type {
  ActionTransitionRequest,
  ActionTransitionResult,
  ActionTransitionRule,
  ContinuationEligibilityInput,
  ContinuationEligibilityResult,
  DeliveryTransitionRequest,
  DeliveryTransitionResult,
  DeliveryTransitionRule,
  ExtendedDbDeliveryStatus,
  LogicalActionState,
  LogicalDeliveryState,
  OutboundJobLifecycleState,
  OutboundJobTransitionRequest,
  OutboundJobTransitionResult,
  SendAttemptLifecycleState,
  SendAttemptTransitionRequest,
  SendAttemptTransitionResult,
  SendAttemptTransitionRule,
} from "./types";

export const LOGICAL_DELIVERY_STATES: readonly LogicalDeliveryState[] = [
  "PLANNED",
  "PENDING",
  "PROCESSING",
  "AWAITING_OPENING",
  "AWAITING_FOLLOW",
  "SENT",
  "SUPPRESSED",
  "SKIPPED",
  "CANCELED",
  "FAILED",
  "EXPIRED",
  "OUTCOME_UNKNOWN",
] as const;

export const TERMINAL_DELIVERY_STATES: ReadonlySet<LogicalDeliveryState> =
  new Set<LogicalDeliveryState>([
    "SENT",
    "SUPPRESSED",
    "SKIPPED",
    "CANCELED",
    "FAILED",
    "EXPIRED",
  ]);

export const LOGICAL_ACTION_STATES: readonly LogicalActionState[] = [
  "BLOCKED",
  "READY",
  "RESERVED",
  "DISPATCHING",
  "DEFERRED",
  "RETRY_SCHEDULED",
  "PROVIDER_ACCEPTED",
  "FAILED_PERMANENTLY",
  "OUTCOME_UNKNOWN",
  "CANCELED",
  "DEAD_LETTERED",
] as const;

export const TERMINAL_ACTION_STATES: ReadonlySet<LogicalActionState> =
  new Set<LogicalActionState>([
    "PROVIDER_ACCEPTED",
    "FAILED_PERMANENTLY",
    "CANCELED",
  ]);

export const SEND_ATTEMPT_STATES: readonly SendAttemptLifecycleState[] = [
  "reserved",
  "dispatching",
  "provider_accepted",
  "definitive_failure",
  "outcome_unknown",
  "reconciled_accepted",
  "reconciled_unsent",
  "canceled",
] as const;

export const TERMINAL_SEND_ATTEMPT_STATES: ReadonlySet<SendAttemptLifecycleState> =
  new Set<SendAttemptLifecycleState>([
    "provider_accepted",
    "definitive_failure",
    "reconciled_accepted",
    "reconciled_unsent",
    "canceled",
  ]);

export const OUTBOUND_JOB_STATES: readonly OutboundJobLifecycleState[] = [
  "ready",
  "delayed",
  "leased",
  "completed",
  "dead_letter",
  "outcome_unknown",
  "paused",
] as const;

export const DELIVERY_TRANSITION_MATRIX: readonly DeliveryTransitionRule[] = [
  { from: "PLANNED", to: "PENDING", terminal: false, notes: "Enqueued initial outbound action." },
  { from: "PLANNED", to: "SUPPRESSED", terminal: true, nextEligibleActionHint: "none", notes: "Suppressed before dispatch (e.g. once_per_contact)." },
  { from: "PLANNED", to: "CANCELED", terminal: true, nextEligibleActionHint: "none", notes: "Canceled before queuing." },
  { from: "PLANNED", to: "EXPIRED", terminal: true, nextEligibleActionHint: "none", notes: "Eligibility deadline passed before enqueue." },

  { from: "PENDING", to: "PROCESSING", terminal: false, requiresDispatchAuthorization: true, notes: "Worker claimed and began dispatch." },
  { from: "PENDING", to: "SUPPRESSED", terminal: true, nextEligibleActionHint: "none", notes: "Suppressed prior to dispatch." },
  { from: "PENDING", to: "SKIPPED", terminal: true, nextEligibleActionHint: "none", notes: "Paused rule, inactive channel, or rate-deferral cap." },
  { from: "PENDING", to: "CANCELED", terminal: true, nextEligibleActionHint: "none", notes: "Canceled before external send." },
  { from: "PENDING", to: "EXPIRED", terminal: true, nextEligibleActionHint: "none", notes: "Messaging window expired before dispatch." },

  { from: "PROCESSING", to: "PENDING", terminal: false, requiresDefinitiveUnsent: true, notes: "Returned to queue after operational deferral or safe pre-send retry." },
  { from: "PROCESSING", to: "AWAITING_OPENING", terminal: false, nextEligibleActionHint: "content_dm", notes: "Opening gate message accepted by provider." },
  { from: "PROCESSING", to: "AWAITING_FOLLOW", terminal: false, nextEligibleActionHint: "follow_check", notes: "Follow gate or reminder accepted by provider." },
  { from: "PROCESSING", to: "SENT", terminal: true, nextEligibleActionHint: "public_reply", notes: "Primary content DM accepted by provider." },
  { from: "PROCESSING", to: "SKIPPED", terminal: true, requiresDefinitiveUnsent: true, nextEligibleActionHint: "none", notes: "Skipped pre-send on rule pause / channel inactive / rate deferral cap." },
  { from: "PROCESSING", to: "CANCELED", terminal: true, requiresDefinitiveUnsent: true, nextEligibleActionHint: "none", notes: "Definitively unsent delivery canceled." },
  { from: "PROCESSING", to: "FAILED", terminal: true, nextEligibleActionHint: "none", notes: "Permanent rejection or retry exhaustion prior to acceptance." },
  { from: "PROCESSING", to: "EXPIRED", terminal: true, requiresDefinitiveUnsent: true, nextEligibleActionHint: "none", notes: "Messaging window expired cleanly before dispatch." },
  { from: "PROCESSING", to: "OUTCOME_UNKNOWN", terminal: false, nextEligibleActionHint: "none", notes: "Ambiguous external call outcome; frozen pending reconciliation." },

  { from: "AWAITING_OPENING", to: "PROCESSING", terminal: false, requiresGenerationMatch: true, requiresInteractionEvidence: true, requiresDispatchAuthorization: true, nextEligibleActionHint: "follow_check", notes: "Verified user interaction advances opening gate." },
  { from: "AWAITING_OPENING", to: "SKIPPED", terminal: true, nextEligibleActionHint: "none", notes: "Channel became inactive prior to continuation dispatch." },
  { from: "AWAITING_OPENING", to: "CANCELED", terminal: true, nextEligibleActionHint: "none", notes: "Delivery continuation canceled before final DM." },
  { from: "AWAITING_OPENING", to: "EXPIRED", terminal: true, nextEligibleActionHint: "none", notes: "24h/7d continuation window expired without tap." },

  { from: "AWAITING_FOLLOW", to: "PROCESSING", terminal: false, requiresGenerationMatch: true, requiresInteractionEvidence: true, requiresDispatchAuthorization: true, nextEligibleActionHint: "follow_check", notes: "Verified follow-check tap queued for execution." },
  { from: "AWAITING_FOLLOW", to: "SKIPPED", terminal: true, nextEligibleActionHint: "none", notes: "Channel became inactive or max reminder budget stopped progression." },
  { from: "AWAITING_FOLLOW", to: "CANCELED", terminal: true, nextEligibleActionHint: "none", notes: "Follow continuation canceled before final DM." },
  { from: "AWAITING_FOLLOW", to: "EXPIRED", terminal: true, nextEligibleActionHint: "none", notes: "Messaging window expired while awaiting follow verification." },

  // Controlled operator reconciliation from OUTCOME_UNKNOWN only:
  { from: "OUTCOME_UNKNOWN", to: "SENT", terminal: true, requiresOperatorAuthorization: true, notes: "Evidence-verified reconciliation confirmed primary message acceptance." },
  { from: "OUTCOME_UNKNOWN", to: "AWAITING_OPENING", terminal: false, requiresOperatorAuthorization: true, notes: "Evidence-verified reconciliation confirmed opening gate acceptance." },
  { from: "OUTCOME_UNKNOWN", to: "AWAITING_FOLLOW", terminal: false, requiresOperatorAuthorization: true, notes: "Evidence-verified reconciliation confirmed follow gate acceptance." },
  { from: "OUTCOME_UNKNOWN", to: "FAILED", terminal: true, requiresOperatorAuthorization: true, requiresDefinitiveUnsent: true, notes: "Reconciliation closed interrupted attempt without resending." },
  { from: "OUTCOME_UNKNOWN", to: "CANCELED", terminal: true, requiresOperatorAuthorization: true, requiresDefinitiveUnsent: true, notes: "Authorized operator canceled interrupted attempt." },
];

export const ACTION_TRANSITION_MATRIX: readonly ActionTransitionRule[] = [
  { from: "BLOCKED", to: "READY", terminal: false, requiresDependencySatisfied: true, notes: "Prerequisite action / continuation generation satisfied." },
  { from: "BLOCKED", to: "CANCELED", terminal: true, notes: "Upstream canceled or failed; blocked action canceled without dispatch." },

  { from: "READY", to: "RESERVED", terminal: false, requiresDependencySatisfied: true, requiresCapability: true, requiresDispatchAuthorization: true, requiresFenceMatch: true, notes: "Attempt row and quota reserved before provider call." },
  { from: "READY", to: "DEFERRED", terminal: false, notes: "Rate limit / pause deferral before attempt reservation; does not burn attempts." },
  { from: "READY", to: "CANCELED", terminal: true, notes: "Canceled before external request initiation." },
  { from: "READY", to: "FAILED_PERMANENTLY", terminal: true, notes: "Pre-dispatch eligibility/capability check permanently failed." },

  { from: "DEFERRED", to: "READY", terminal: false, requiresDispatchAuthorization: true, notes: "Deferral window elapsed; ready for normal claim." },
  { from: "DEFERRED", to: "CANCELED", terminal: true, notes: "Canceled while deferred pre-send." },
  { from: "DEFERRED", to: "FAILED_PERMANENTLY", terminal: true, notes: "Eligibility expired or permanently rejected before send." },

  { from: "RESERVED", to: "DISPATCHING", terminal: false, requiresFenceMatch: true, requiresDispatchAuthorization: true, requiresDependencySatisfied: true, requiresCapability: true, notes: "Immediate pre-send gate passed; external call initiated." },
  { from: "RESERVED", to: "DEFERRED", terminal: false, requiresFenceMatch: true, notes: "Final pre-send kill-switch/pause check stopped before HTTP call." },
  { from: "RESERVED", to: "RETRY_SCHEDULED", terminal: false, requiresFenceMatch: true, requiresDefinitiveUnsent: true, notes: "Pre-send failure proved zero external call initiated." },
  { from: "RESERVED", to: "CANCELED", terminal: true, notes: "Reservation aborted prior to provider request." },
  { from: "RESERVED", to: "FAILED_PERMANENTLY", terminal: true, notes: "Pre-dispatch validation permanently rejected action before HTTP call." },

  { from: "DISPATCHING", to: "PROVIDER_ACCEPTED", terminal: true, requiresFenceMatch: true, confirmationSemantics: "provider_accepted_not_read_receipt", notes: "Provider confirmed message/reply acceptance (not read receipt)." },
  { from: "DISPATCHING", to: "RETRY_SCHEDULED", terminal: false, requiresFenceMatch: true, requiresDefinitiveUnsent: true, notes: "Provider returned definitive retryable rejection (e.g. HTTP 429) without acceptance." },
  { from: "DISPATCHING", to: "FAILED_PERMANENTLY", terminal: true, requiresFenceMatch: true, notes: "Provider returned definitive permanent rejection (auth, permission, window_closed, rejected)." },
  { from: "DISPATCHING", to: "DEAD_LETTERED", terminal: false, requiresFenceMatch: true, notes: "Definitive retryable rejection exhausted maximum attempts." },
  { from: "DISPATCHING", to: "OUTCOME_UNKNOWN", terminal: false, notes: "Network timeout, lost response, or interrupted DB finalization during dispatch." },

  { from: "RETRY_SCHEDULED", to: "READY", terminal: false, requiresDispatchAuthorization: true, notes: "Backoff elapsed; eligible for next attempt." },
  { from: "RETRY_SCHEDULED", to: "CANCELED", terminal: true, notes: "Canceled prior to retry." },
  { from: "RETRY_SCHEDULED", to: "FAILED_PERMANENTLY", terminal: true, notes: "Eligibility expired while waiting for retry." },

  { from: "DEAD_LETTERED", to: "READY", terminal: false, requiresOperatorAuthorization: true, requiresDefinitiveUnsent: true, notes: "Operator audited replay of definitively unsent action only." },
  { from: "DEAD_LETTERED", to: "CANCELED", terminal: true, requiresOperatorAuthorization: true, notes: "Operator canceled dead-lettered action." },

  { from: "OUTCOME_UNKNOWN", to: "PROVIDER_ACCEPTED", terminal: true, requiresOperatorAuthorization: true, confirmationSemantics: "provider_accepted_not_read_receipt", notes: "Authoritative evidence reconciliation confirmed acceptance." },
  { from: "OUTCOME_UNKNOWN", to: "FAILED_PERMANENTLY", terminal: true, requiresOperatorAuthorization: true, requiresDefinitiveUnsent: true, notes: "Reconciliation closed uncertain action without auto-resend." },
  { from: "OUTCOME_UNKNOWN", to: "CANCELED", terminal: true, requiresOperatorAuthorization: true, requiresDefinitiveUnsent: true, notes: "Authorized operator closed uncertain action." },
];

export const SEND_ATTEMPT_TRANSITION_MATRIX: readonly SendAttemptTransitionRule[] = [
  { from: "reserved", to: "dispatching", terminal: false, requiresFenceMatch: true, notes: "Attempt promoted to active dispatch right before provider request." },
  { from: "reserved", to: "canceled", terminal: true, notes: "Cancelled cleanly before HTTP invocation." },

  { from: "dispatching", to: "provider_accepted", terminal: true, requiresFenceMatch: true, confirmationSemantics: "provider_accepted_not_read_receipt", notes: "Provider accepted request; ID persisted." },
  { from: "dispatching", to: "definitive_failure", terminal: true, requiresFenceMatch: true, notes: "Provider definitively rejected without creating side effect." },
  { from: "dispatching", to: "outcome_unknown", terminal: false, notes: "Timeout, socket error, or lease expiry after request initiation." },

  { from: "outcome_unknown", to: "reconciled_accepted", terminal: true, requiresOperatorAuthorization: true, confirmationSemantics: "provider_accepted_not_read_receipt", notes: "Reconciliation matched authoritative provider evidence." },
  { from: "outcome_unknown", to: "reconciled_unsent", terminal: true, requiresOperatorAuthorization: true, notes: "Reconciliation recorded non-delivery without auto-resend." },
];

const DELIVERY_RULE_MAP = new Map<string, DeliveryTransitionRule>(
  DELIVERY_TRANSITION_MATRIX.map((r) => [`${r.from}->${r.to}`, r])
);

const ACTION_RULE_MAP = new Map<string, ActionTransitionRule>(
  ACTION_TRANSITION_MATRIX.map((r) => [`${r.from}->${r.to}`, r])
);

const SEND_ATTEMPT_RULE_MAP = new Map<string, SendAttemptTransitionRule>(
  SEND_ATTEMPT_TRANSITION_MATRIX.map((r) => [`${r.from}->${r.to}`, r])
);

const OUTBOUND_JOB_TRANSITIONS: Readonly<Record<OutboundJobLifecycleState, readonly OutboundJobLifecycleState[]>> = {
  ready: ["leased", "delayed", "paused", "completed"],
  delayed: ["leased", "ready", "paused", "completed"],
  leased: ["completed", "delayed", "dead_letter", "outcome_unknown"],
  paused: ["ready", "delayed", "completed"],
  dead_letter: ["ready", "completed"],
  outcome_unknown: ["completed"],
  completed: [],
};

export function isActionSupportedForTrigger(
  actionKind: DeliveryActionKind,
  triggerType: "COMMENT" | "MESSAGE"
): boolean {
  if (actionKind === "public_reply" && triggerType !== "COMMENT") {
    return false;
  }
  return true;
}

export function mapLogicalStateToDbDelivery(state: LogicalDeliveryState): {
  dbStatus: ExtendedDbDeliveryStatus;
  stage: DbDeliveryStage;
  compatiblePhase6Status: DbDeliveryStatus;
  displayStatus: DisplayDeliveryStatusDto;
} {
  switch (state) {
    case "PLANNED":
      return {
        dbStatus: "PLANNED",
        stage: "PENDING",
        compatiblePhase6Status: "QUEUED",
        displayStatus: "PENDING",
      };
    case "PENDING":
      return {
        dbStatus: "QUEUED",
        stage: "PENDING",
        compatiblePhase6Status: "QUEUED",
        displayStatus: "PENDING",
      };
    case "PROCESSING":
      return {
        dbStatus: "PROCESSING",
        stage: "CONTENT_PENDING",
        compatiblePhase6Status: "PROCESSING",
        displayStatus: "PENDING",
      };
    case "AWAITING_OPENING":
      return {
        dbStatus: "AWAITING_RESPONSE",
        stage: "AWAITING_OPENING",
        compatiblePhase6Status: "AWAITING_RESPONSE",
        displayStatus: "AWAITING_TAP",
      };
    case "AWAITING_FOLLOW":
      return {
        dbStatus: "AWAITING_RESPONSE",
        stage: "AWAITING_FOLLOW",
        compatiblePhase6Status: "AWAITING_RESPONSE",
        displayStatus: "AWAITING_FOLLOW",
      };
    case "SENT":
      return {
        dbStatus: "SENT",
        stage: "COMPLETED",
        compatiblePhase6Status: "SENT",
        displayStatus: "SENT",
      };
    case "SUPPRESSED":
      return {
        dbStatus: "SUPPRESSED",
        stage: "COMPLETED",
        compatiblePhase6Status: "SKIPPED",
        displayStatus: "SKIPPED",
      };
    case "SKIPPED":
      return {
        dbStatus: "SKIPPED",
        stage: "COMPLETED",
        compatiblePhase6Status: "SKIPPED",
        displayStatus: "SKIPPED",
      };
    case "CANCELED":
      return {
        dbStatus: "CANCELED",
        stage: "COMPLETED",
        compatiblePhase6Status: "CANCELED",
        displayStatus: "SKIPPED",
      };
    case "EXPIRED":
      return {
        dbStatus: "EXPIRED",
        stage: "COMPLETED",
        compatiblePhase6Status: "FAILED",
        displayStatus: "FAILED",
      };
    case "FAILED":
      return {
        dbStatus: "FAILED",
        stage: "COMPLETED",
        compatiblePhase6Status: "FAILED",
        displayStatus: "FAILED",
      };
    case "OUTCOME_UNKNOWN":
      return {
        dbStatus: "OUTCOME_UNKNOWN",
        stage: "COMPLETED",
        compatiblePhase6Status: "OUTCOME_UNKNOWN",
        displayStatus: "FAILED",
      };
  }
}

export function mapDbDeliveryToLogicalState(input: {
  dbStatus: ExtendedDbDeliveryStatus;
  stage: DbDeliveryStage;
  errorCode?: string | null;
}): LogicalDeliveryState {
  switch (input.dbStatus) {
    case "PLANNED":
      return "PLANNED";
    case "QUEUED":
      return "PENDING";
    case "PROCESSING":
      return "PROCESSING";
    case "AWAITING_RESPONSE":
      return input.stage === "AWAITING_FOLLOW"
        ? "AWAITING_FOLLOW"
        : "AWAITING_OPENING";
    case "SENT":
      return "SENT";
    case "SUPPRESSED":
      return "SUPPRESSED";
    case "SKIPPED":
      return input.errorCode === "ONCE_PER_CONTACT" ? "SUPPRESSED" : "SKIPPED";
    case "CANCELED":
      return "CANCELED";
    case "EXPIRED":
      return "EXPIRED";
    case "FAILED":
      return input.errorCode === "MESSAGING_WINDOW_CLOSED" ||
        input.errorCode === "MESSAGING_ELIGIBILITY_EXPIRED"
        ? "EXPIRED"
        : "FAILED";
    case "OUTCOME_UNKNOWN":
      return "OUTCOME_UNKNOWN";
  }
}

export function mapDbActionToLogicalState(row: {
  actionState?: string | null;
  outcome?: DeliveryActionOutcome | null;
  dependsOnSatisfied?: boolean;
}): LogicalActionState {
  if (row.actionState) {
    switch (row.actionState) {
      case "BLOCKED":
      case "READY":
      case "RESERVED":
      case "DISPATCHING":
      case "DEFERRED":
      case "RETRY_SCHEDULED":
      case "PROVIDER_ACCEPTED":
      case "FAILED_PERMANENTLY":
      case "OUTCOME_UNKNOWN":
      case "CANCELED":
      case "DEAD_LETTERED":
        return row.actionState;
    }
  }
  switch (row.outcome) {
    case "accepted":
      return "PROVIDER_ACCEPTED";
    case "outcome_unknown":
      return "OUTCOME_UNKNOWN";
    case "permanent_error":
      return "FAILED_PERMANENTLY";
    case "transient_error":
      return "RETRY_SCHEDULED";
    case "rate_limited":
      return "DEFERRED";
    case "in_flight":
      return "DISPATCHING";
    default:
      return row.dependsOnSatisfied === false ? "BLOCKED" : "READY";
  }
}

function mapLogicalActionToLegacyOutcome(
  state: LogicalActionState
): DeliveryActionOutcome | null {
  switch (state) {
    case "DISPATCHING":
      return "in_flight";
    case "PROVIDER_ACCEPTED":
      return "accepted";
    case "RETRY_SCHEDULED":
      return "transient_error";
    case "FAILED_PERMANENTLY":
    case "DEAD_LETTERED":
      return "permanent_error";
    case "OUTCOME_UNKNOWN":
      return "outcome_unknown";
    case "DEFERRED":
      return "rate_limited";
    case "BLOCKED":
    case "READY":
    case "RESERVED":
    case "CANCELED":
      return null;
  }
}

/**
 * Authoritatively validates and computes one delivery-level lifecycle transition.
 */
export function transitionDeliveryState(
  req: DeliveryTransitionRequest
): DeliveryTransitionResult {
  if (req.currentState !== req.expectedPreviousState) {
    return {
      ok: false,
      code: "INVALID_PREVIOUS_STATE",
      reason: `Expected delivery state ${req.expectedPreviousState}, found ${req.currentState}.`,
    };
  }

  if (TERMINAL_DELIVERY_STATES.has(req.currentState)) {
    return {
      ok: false,
      code: "TERMINAL_STATE_IMMUTABLE",
      reason: `Delivery is in terminal state ${req.currentState} and cannot transition to ${req.targetState}.`,
    };
  }

  if (
    req.currentState === "OUTCOME_UNKNOWN" &&
    (req.targetState === "PENDING" ||
      req.targetState === "PLANNED" ||
      req.targetState === "PROCESSING")
  ) {
    return {
      ok: false,
      code: "OUTCOME_UNKNOWN_RETRY_FORBIDDEN",
      reason: "Deliveries in OUTCOME_UNKNOWN cannot transition into retry/processing states automatically.",
    };
  }

  const rule = DELIVERY_RULE_MAP.get(`${req.currentState}->${req.targetState}`);
  if (!rule) {
    return {
      ok: false,
      code: "INVALID_TARGET_STATE",
      reason: `Delivery transition ${req.currentState} -> ${req.targetState} is not permitted.`,
    };
  }

  if (rule.requiresGenerationMatch) {
    if (
      typeof req.expectedGeneration !== "number" ||
      !Number.isInteger(req.expectedGeneration) ||
      req.expectedGeneration !== req.currentGeneration
    ) {
      return {
        ok: false,
        code: "STALE_CONTINUATION_GENERATION",
        reason: `Continuation generation mismatch (expected ${String(req.expectedGeneration)}, current ${req.currentGeneration}).`,
      };
    }
  }

  if (rule.requiresInteractionEvidence && !req.hasVerifiedInteraction) {
    return {
      ok: false,
      code: "INTERACTION_EVIDENCE_REQUIRED",
      reason: `Delivery transition ${req.currentState} -> ${req.targetState} requires verified provider user interaction.`,
    };
  }

  if (rule.requiresDispatchAuthorization && req.dispatchAuthorized !== true) {
    return {
      ok: false,
      code: "AUTHORIZATION_REQUIRED",
      reason: `Dispatch authorization is required for ${req.currentState} -> ${req.targetState}.`,
    };
  }

  if (rule.requiresOperatorAuthorization && req.operatorAuthorized !== true) {
    return {
      ok: false,
      code: "AUTHORIZATION_REQUIRED",
      reason: `Operator authorization is required to reconcile ${req.currentState} -> ${req.targetState}.`,
    };
  }

  if (rule.requiresDefinitiveUnsent && req.definitivelyUnsentConfirmed !== true) {
    return {
      ok: false,
      code: "NOT_DEFINITIVELY_UNSENT",
      reason: `Transition ${req.currentState} -> ${req.targetState} requires proof that no external side effect occurred.`,
    };
  }

  const mapped = mapLogicalStateToDbDelivery(req.targetState);
  const bumpsGeneration =
    (req.currentState === "AWAITING_OPENING" ||
      req.currentState === "AWAITING_FOLLOW") &&
    req.targetState === "PROCESSING";

  return {
    ok: true,
    fromState: req.currentState,
    toState: req.targetState,
    nextDbStatus: mapped.dbStatus,
    nextDbStage: mapped.stage,
    compatiblePhase6Status: mapped.compatiblePhase6Status,
    displayStatus: mapped.displayStatus,
    nextGeneration: bumpsGeneration
      ? req.currentGeneration + 1
      : req.currentGeneration,
    terminal: TERMINAL_DELIVERY_STATES.has(req.targetState),
    nextEligibleAction: rule.nextEligibleActionHint ?? "none",
    ...(req.targetState === "SENT" ||
    req.targetState === "AWAITING_OPENING" ||
    req.targetState === "AWAITING_FOLLOW"
      ? { deliveryConfirmation: "provider_accepted_not_read_receipt" as const }
      : {}),
  };
}

/**
 * Authoritatively validates and executes one delivery-action state transition.
 */
export function transitionActionState(
  req: ActionTransitionRequest
): ActionTransitionResult {
  if (req.currentState !== req.expectedPreviousState) {
    return {
      ok: false,
      code: "INVALID_PREVIOUS_STATE",
      reason: `Expected action state ${req.expectedPreviousState}, found ${req.currentState}.`,
    };
  }

  if (TERMINAL_ACTION_STATES.has(req.currentState)) {
    return {
      ok: false,
      code: "TERMINAL_STATE_IMMUTABLE",
      reason: `Action is in terminal state ${req.currentState} and cannot transition to ${req.targetState}.`,
    };
  }

  if (
    req.currentState === "OUTCOME_UNKNOWN" &&
    (req.targetState === "READY" ||
      req.targetState === "RESERVED" ||
      req.targetState === "DISPATCHING" ||
      req.targetState === "RETRY_SCHEDULED")
  ) {
    return {
      ok: false,
      code: "OUTCOME_UNKNOWN_RETRY_FORBIDDEN",
      reason: "Actions in OUTCOME_UNKNOWN cannot return to READY/RETRY/RESERVED without audited reconciliation.",
    };
  }

  if (!isActionSupportedForTrigger(req.actionKind, req.triggerType)) {
    return {
      ok: false,
      code: "ACTION_NOT_SUPPORTED_ON_TRIGGER",
      reason: `Action ${req.actionKind} is not valid for ${req.triggerType} triggers.`,
    };
  }

  const rule = ACTION_RULE_MAP.get(`${req.currentState}->${req.targetState}`);
  if (!rule) {
    return {
      ok: false,
      code: "INVALID_TARGET_STATE",
      reason: `Action transition ${req.currentState} -> ${req.targetState} is not permitted.`,
    };
  }

  if (rule.requiresDependencySatisfied && !req.dependenciesSatisfied) {
    return {
      ok: false,
      code: "DEPENDENCY_NOT_SATISFIED",
      reason: `Action ${req.actionKind} dependencies are not satisfied for ${req.currentState} -> ${req.targetState}.`,
    };
  }

  if (rule.requiresCapability && req.capabilitySupported === false) {
    return {
      ok: false,
      code: "CAPABILITY_UNSUPPORTED",
      reason: `Provider capability does not support action ${req.actionKind}.`,
    };
  }

  if (
    typeof req.requiredGeneration === "number" &&
    req.requiredGeneration !== req.currentGeneration
  ) {
    return {
      ok: false,
      code: "STALE_CONTINUATION_GENERATION",
      reason: `Action ${req.actionKind} bound to stale generation ${req.requiredGeneration} (current ${req.currentGeneration}).`,
    };
  }

  if (
    req.actionKind === "follow_check" &&
    req.targetState === "RESERVED" &&
    req.hasVerifiedInteraction === false
  ) {
    return {
      ok: false,
      code: "INTERACTION_EVIDENCE_REQUIRED",
      reason: "Follow verification requires a verified user interaction event.",
    };
  }

  if (rule.requiresDispatchAuthorization && req.dispatchAuthorized !== true) {
    return {
      ok: false,
      code: "AUTHORIZATION_REQUIRED",
      reason: `Dispatch authorization is required for action transition ${req.currentState} -> ${req.targetState}.`,
    };
  }

  if (rule.requiresOperatorAuthorization && req.operatorAuthorized !== true) {
    return {
      ok: false,
      code: "AUTHORIZATION_REQUIRED",
      reason: `Operator authorization is required for action transition ${req.currentState} -> ${req.targetState}.`,
    };
  }

  if (rule.requiresDefinitiveUnsent && req.definitivelyUnsentConfirmed !== true) {
    return {
      ok: false,
      code: "NOT_DEFINITIVELY_UNSENT",
      reason: `Action transition ${req.currentState} -> ${req.targetState} requires proof that no external send happened.`,
    };
  }

  if (rule.requiresFenceMatch) {
    if (
      typeof req.expectedFenceToken !== "number" ||
      typeof req.actualFenceToken !== "number" ||
      req.expectedFenceToken !== req.actualFenceToken
    ) {
      return {
        ok: false,
        code: "STALE_WORKER_FENCE",
        reason: `Worker fence token mismatch (expected ${String(req.expectedFenceToken)}, actual ${String(req.actualFenceToken)}).`,
      };
    }
  }

  return {
    ok: true,
    actionKind: req.actionKind,
    fromState: req.currentState,
    toState: req.targetState,
    legacyOutcome: mapLogicalActionToLegacyOutcome(req.targetState),
    terminal: TERMINAL_ACTION_STATES.has(req.targetState),
    ...(rule.confirmationSemantics
      ? { deliveryConfirmation: rule.confirmationSemantics }
      : {}),
  };
}

/**
 * Authoritatively validates external send-attempt state transitions.
 */
export function transitionSendAttemptState(
  req: SendAttemptTransitionRequest
): SendAttemptTransitionResult {
  if (req.currentState !== req.expectedPreviousState) {
    return {
      ok: false,
      code: "INVALID_PREVIOUS_STATE",
      reason: `Expected send attempt state ${req.expectedPreviousState}, found ${req.currentState}.`,
    };
  }

  if (TERMINAL_SEND_ATTEMPT_STATES.has(req.currentState)) {
    return {
      ok: false,
      code: "TERMINAL_STATE_IMMUTABLE",
      reason: `Send attempt in terminal state ${req.currentState} cannot transition to ${req.targetState}.`,
    };
  }

  const rule = SEND_ATTEMPT_RULE_MAP.get(`${req.currentState}->${req.targetState}`);
  if (!rule) {
    return {
      ok: false,
      code: "INVALID_TARGET_STATE",
      reason: `Send attempt transition ${req.currentState} -> ${req.targetState} is invalid.`,
    };
  }

  if (rule.requiresFenceMatch) {
    if (
      typeof req.expectedFenceToken !== "number" ||
      typeof req.actualFenceToken !== "number" ||
      req.expectedFenceToken !== req.actualFenceToken
    ) {
      return {
        ok: false,
        code: "STALE_WORKER_FENCE",
        reason: `Send attempt fence mismatch (expected ${String(req.expectedFenceToken)}, actual ${String(req.actualFenceToken)}).`,
      };
    }
  }

  if (rule.requiresOperatorAuthorization && req.operatorAuthorized !== true) {
    return {
      ok: false,
      code: "AUTHORIZATION_REQUIRED",
      reason: `Reconciling send attempt ${req.currentState} -> ${req.targetState} requires operator authorization.`,
    };
  }

  return {
    ok: true,
    fromState: req.currentState,
    toState: req.targetState,
    terminal: TERMINAL_SEND_ATTEMPT_STATES.has(req.targetState),
    ...(rule.confirmationSemantics
      ? { confirmationSemantics: rule.confirmationSemantics }
      : {}),
  };
}

/**
 * Authoritatively validates outbound PostgreSQL queue-job lifecycle transitions.
 */
export function transitionOutboundJobState(
  req: OutboundJobTransitionRequest
): OutboundJobTransitionResult {
  if (req.currentState !== req.expectedPreviousState) {
    return {
      ok: false,
      code: "INVALID_PREVIOUS_STATE",
      reason: `Expected job status ${req.expectedPreviousState}, found ${req.currentState}.`,
    };
  }

  if (req.currentState === "completed") {
    return {
      ok: false,
      code: "TERMINAL_STATE_IMMUTABLE",
      reason: "Completed outbound job cannot transition to another state.",
    };
  }

  if (
    req.currentState === "outcome_unknown" &&
    req.targetState !== "completed"
  ) {
    return {
      ok: false,
      code: "OUTCOME_UNKNOWN_RETRY_FORBIDDEN",
      reason: "Outbound jobs in outcome_unknown cannot return to ready, delayed, or leased.",
    };
  }

  const allowed = OUTBOUND_JOB_TRANSITIONS[req.currentState] ?? [];
  if (!allowed.includes(req.targetState)) {
    return {
      ok: false,
      code: "INVALID_TARGET_STATE",
      reason: `Outbound job transition ${req.currentState} -> ${req.targetState} is invalid.`,
    };
  }

  if (req.currentState === "leased") {
    if (
      typeof req.expectedFenceToken !== "number" ||
      typeof req.actualFenceToken !== "number" ||
      req.expectedFenceToken !== req.actualFenceToken
    ) {
      return {
        ok: false,
        code: "STALE_WORKER_FENCE",
        reason: `Queue job fence mismatch (expected ${String(req.expectedFenceToken)}, actual ${String(req.actualFenceToken)}).`,
      };
    }
  }

  if (req.currentState === "dead_letter" && req.targetState === "ready") {
    if (req.operatorAuthorized !== true) {
      return {
        ok: false,
        code: "AUTHORIZATION_REQUIRED",
        reason: "Dead-letter replay requires operator authorization.",
      };
    }
    if (req.definitivelyUnsentConfirmed !== true) {
      return {
        ok: false,
        code: "NOT_DEFINITIVELY_UNSENT",
        reason: "Dead-letter replay is restricted to definitively unsent actions.",
      };
    }
  }

  if (req.currentState === "outcome_unknown" && req.operatorAuthorized !== true) {
    return {
      ok: false,
      code: "AUTHORIZATION_REQUIRED",
      reason: "Closing an outcome_unknown job requires operator authorization.",
    };
  }

  return {
    ok: true,
    fromState: req.currentState,
    toState: req.targetState,
  };
}

/**
 * Evaluates whether a button tap / quick-reply continuation can advance a
 * delivery cleanly, including Stage 7.8 early interaction race detection when
 * acceptance has arrived at the provider before DB commit finishes.
 */
export function canAcceptContinuationInteraction(
  input: ContinuationEligibilityInput
): ContinuationEligibilityResult {
  if (!input.hasVerifiedInteraction) {
    return {
      eligible: false,
      code: "INTERACTION_EVIDENCE_REQUIRED",
      reason: "Continuation requires verified provider postback or quick-reply evidence.",
    };
  }

  if (input.eventGeneration !== input.currentGeneration) {
    return {
      eligible: false,
      code: "STALE_CONTINUATION_GENERATION",
      reason: `Event generation ${input.eventGeneration} does not match active generation ${input.currentGeneration}.`,
    };
  }

  if (
    input.deliveryState === "AWAITING_FOLLOW" &&
    input.followGateEnabled &&
    input.followPromptsUsed >= input.maxFollowPrompts
  ) {
    return {
      eligible: false,
      code: "FOLLOW_PROMPT_LIMIT_REACHED",
      reason: "Follow reminder limit reached for this delivery.",
    };
  }

  if (
    input.deliveryState === "AWAITING_OPENING" ||
    input.deliveryState === "AWAITING_FOLLOW"
  ) {
    return {
      eligible: true,
      mode: "ready_to_advance",
      nextAction: input.followGateEnabled ? "follow_check" : "content_dm",
    };
  }

  // Stage 7.8 early interaction race: gate send attempt succeeded/in-flight while delivery commit is catching up.
  if (
    input.deliveryState === "PROCESSING" &&
    (input.activeGateAttemptState === "provider_accepted" ||
      input.activeGateAttemptState === "dispatching")
  ) {
    return {
      eligible: true,
      mode: "early_interaction_hold",
      nextAction: input.followGateEnabled ? "follow_check" : "content_dm",
    };
  }

  return {
    eligible: false,
    code: "INVALID_PREVIOUS_STATE",
    reason: `Delivery in state ${input.deliveryState} cannot accept continuation interaction.`,
  };
}
