/**
 * Pure domain types for Biolio InstaDM Phase 7 outbound delivery state machine.
 *
 * Strictly distinguishes four separate lifecycles:
 * 1. Overall automation delivery lifecycle (`LogicalDeliveryState`)
 * 2. Individual delivery-action lifecycle (`LogicalActionState`)
 * 3. Outbound PostgreSQL queue-job lifecycle (`OutboundJobLifecycleState`)
 * 4. External provider send-attempt lifecycle (`SendAttemptLifecycleState`)
 *
 * Kept `import type` only so Next.js, TypeScript, and Node `node --test` share
 * one authoritative contract without bundler or runtime path issues.
 */

import type {
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryActionKind,
  DeliveryActionOutcome,
  DisplayDeliveryStatusDto,
} from "../../../instadm/automation-schemas";

export type LogicalDeliveryState =
  | "PLANNED"
  | "PENDING"
  | "PROCESSING"
  | "AWAITING_OPENING"
  | "AWAITING_FOLLOW"
  | "SENT"
  | "SUPPRESSED"
  | "SKIPPED"
  | "CANCELED"
  | "FAILED"
  | "EXPIRED"
  | "OUTCOME_UNKNOWN";

export type LogicalActionState =
  | "BLOCKED"
  | "READY"
  | "RESERVED"
  | "DISPATCHING"
  | "DEFERRED"
  | "RETRY_SCHEDULED"
  | "PROVIDER_ACCEPTED"
  | "FAILED_PERMANENTLY"
  | "OUTCOME_UNKNOWN"
  | "CANCELED"
  | "DEAD_LETTERED";

export type OutboundJobLifecycleState =
  | "ready"
  | "delayed"
  | "leased"
  | "completed"
  | "dead_letter"
  | "outcome_unknown"
  | "paused";

export type OutboundJobKind = "start" | "postback" | "action_step" | "public_reply";

export type SendAttemptLifecycleState =
  | "reserved"
  | "dispatching"
  | "provider_accepted"
  | "definitive_failure"
  | "outcome_unknown"
  | "reconciled_accepted"
  | "reconciled_unsent"
  | "canceled";

export type ExtendedDbDeliveryStatus =
  | DbDeliveryStatus
  | "PLANNED"
  | "SUPPRESSED"
  | "EXPIRED";

export type DeliveryConfirmationSemantics = "provider_accepted_not_read_receipt";

export type TransitionRejectionCode =
  | "INVALID_PREVIOUS_STATE"
  | "TERMINAL_STATE_IMMUTABLE"
  | "OUTCOME_UNKNOWN_RETRY_FORBIDDEN"
  | "DEPENDENCY_NOT_SATISFIED"
  | "STALE_CONTINUATION_GENERATION"
  | "CAPABILITY_UNSUPPORTED"
  | "INTERACTION_EVIDENCE_REQUIRED"
  | "AUTHORIZATION_REQUIRED"
  | "STALE_WORKER_FENCE"
  | "NOT_DEFINITIVELY_UNSENT"
  | "INVALID_TARGET_STATE"
  | "ACTION_NOT_SUPPORTED_ON_TRIGGER";

export interface DeliveryTransitionRule {
  from: LogicalDeliveryState;
  to: LogicalDeliveryState;
  terminal: boolean;
  requiresGenerationMatch?: boolean;
  requiresInteractionEvidence?: boolean;
  requiresDispatchAuthorization?: boolean;
  requiresOperatorAuthorization?: boolean;
  requiresDefinitiveUnsent?: boolean;
  nextEligibleActionHint?: DeliveryActionKind | "none";
  notes: string;
}

export interface ActionTransitionRule {
  from: LogicalActionState;
  to: LogicalActionState;
  terminal: boolean;
  requiresDependencySatisfied?: boolean;
  requiresCapability?: boolean;
  requiresFenceMatch?: boolean;
  requiresDispatchAuthorization?: boolean;
  requiresOperatorAuthorization?: boolean;
  requiresDefinitiveUnsent?: boolean;
  confirmationSemantics?: DeliveryConfirmationSemantics;
  notes: string;
}

export interface SendAttemptTransitionRule {
  from: SendAttemptLifecycleState;
  to: SendAttemptLifecycleState;
  terminal: boolean;
  requiresFenceMatch?: boolean;
  requiresOperatorAuthorization?: boolean;
  confirmationSemantics?: DeliveryConfirmationSemantics;
  notes: string;
}

export interface DeliveryTransitionRequest {
  currentState: LogicalDeliveryState;
  expectedPreviousState: LogicalDeliveryState;
  targetState: LogicalDeliveryState;
  currentGeneration: number;
  expectedGeneration?: number;
  hasVerifiedInteraction?: boolean;
  dispatchAuthorized?: boolean;
  operatorAuthorized?: boolean;
  definitivelyUnsentConfirmed?: boolean;
}

export type DeliveryTransitionResult =
  | {
      ok: true;
      fromState: LogicalDeliveryState;
      toState: LogicalDeliveryState;
      nextDbStatus: ExtendedDbDeliveryStatus;
      nextDbStage: DbDeliveryStage;
      compatiblePhase6Status: DbDeliveryStatus;
      displayStatus: DisplayDeliveryStatusDto;
      nextGeneration: number;
      terminal: boolean;
      nextEligibleAction: DeliveryActionKind | "none";
      deliveryConfirmation?: DeliveryConfirmationSemantics;
    }
  | {
      ok: false;
      code: TransitionRejectionCode;
      reason: string;
    };

export interface ActionTransitionRequest {
  actionKind: DeliveryActionKind;
  triggerType: "COMMENT" | "MESSAGE";
  currentState: LogicalActionState;
  expectedPreviousState: LogicalActionState;
  targetState: LogicalActionState;
  dependenciesSatisfied: boolean;
  capabilitySupported?: boolean;
  currentGeneration: number;
  requiredGeneration?: number;
  hasVerifiedInteraction?: boolean;
  dispatchAuthorized?: boolean;
  operatorAuthorized?: boolean;
  definitivelyUnsentConfirmed?: boolean;
  expectedFenceToken?: number;
  actualFenceToken?: number;
}

export type ActionTransitionResult =
  | {
      ok: true;
      actionKind: DeliveryActionKind;
      fromState: LogicalActionState;
      toState: LogicalActionState;
      legacyOutcome: DeliveryActionOutcome | null;
      terminal: boolean;
      deliveryConfirmation?: DeliveryConfirmationSemantics;
    }
  | {
      ok: false;
      code: TransitionRejectionCode;
      reason: string;
    };

export interface SendAttemptTransitionRequest {
  currentState: SendAttemptLifecycleState;
  expectedPreviousState: SendAttemptLifecycleState;
  targetState: SendAttemptLifecycleState;
  expectedFenceToken?: number;
  actualFenceToken?: number;
  operatorAuthorized?: boolean;
}

export type SendAttemptTransitionResult =
  | {
      ok: true;
      fromState: SendAttemptLifecycleState;
      toState: SendAttemptLifecycleState;
      terminal: boolean;
      confirmationSemantics?: DeliveryConfirmationSemantics;
    }
  | {
      ok: false;
      code: TransitionRejectionCode;
      reason: string;
    };

export interface OutboundJobTransitionRequest {
  currentState: OutboundJobLifecycleState;
  expectedPreviousState: OutboundJobLifecycleState;
  targetState: OutboundJobLifecycleState;
  expectedFenceToken?: number;
  actualFenceToken?: number;
  operatorAuthorized?: boolean;
  definitivelyUnsentConfirmed?: boolean;
}

export type OutboundJobTransitionResult =
  | {
      ok: true;
      fromState: OutboundJobLifecycleState;
      toState: OutboundJobLifecycleState;
    }
  | {
      ok: false;
      code: TransitionRejectionCode;
      reason: string;
    };

export interface ContinuationEligibilityInput {
  deliveryState: LogicalDeliveryState;
  currentGeneration: number;
  eventGeneration: number;
  hasVerifiedInteraction: boolean;
  activeGateAttemptState?: SendAttemptLifecycleState | null;
  followGateEnabled: boolean;
  followPromptsUsed: number;
  maxFollowPrompts: number;
}

export type ContinuationEligibilityResult =
  | {
      eligible: true;
      mode: "ready_to_advance" | "early_interaction_hold";
      nextAction: "follow_check" | "content_dm";
    }
  | {
      eligible: false;
      code: TransitionRejectionCode | "FOLLOW_PROMPT_LIMIT_REACHED";
      reason: string;
    };
