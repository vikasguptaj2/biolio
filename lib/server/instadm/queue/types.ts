import type {
  WebhookChannelType,
  WebhookEventKind,
  WebhookProviderMode,
} from "../webhooks/types";

export type InboundQueueJobStatus =
  | "ready"
  | "delayed"
  | "leased"
  | "completed"
  | "dead_letter"
  | "paused";

export type OutboundQueueJobStatus =
  | "ready"
  | "delayed"
  | "leased"
  | "sent"
  | "dead_letter"
  | "paused"
  | "outcome_unknown";

export type QueueFailureCategory =
  | "rate_limit"
  | "transient"
  | "auth"
  | "permission"
  | "rejected"
  | "window_closed"
  | "private_reply_used"
  | "comment_ineligible"
  | "unsupported_account"
  | "outcome_unknown"
  | "permanent_validation"
  | "unknown_transient";

export interface InboundQueueJob {
  id: string;
  inboundEventId: string;
  workspaceId: string;
  connectionId: string;
  idempotencyKey: string;
  status: InboundQueueJobStatus;
  priority: number;
  attemptCount: number;
  maxAttempts: number;
  leaseOwner: string;
  leaseToken: string;
  fenceToken: number;
  leaseExpiresAt: string;
  lastErrorCode: string | null;
  createdAt: string;
  channelType: WebhookChannelType;
  providerMode: WebhookProviderMode;
  eventKind: WebhookEventKind;
  externalAccountId: string | null;
  externalEventId: string | null;
  dedupKey: string;
  correlationId: string;
  signatureVerified: boolean;
  payload: Record<string, unknown>;
  payloadSummary: Record<string, unknown>;
  eventOccurredAt: string | null;
  receivedAt: string;
}

export interface InboundJobExecutionContext {
  workerId: string;
  signal?: AbortSignal;
  renewLease: (extendSeconds?: number) => Promise<boolean>;
}

export type InboundJobExecutionResult =
  | {
      outcome: "processed";
    }
  | {
      outcome: "ignored";
      ignoreReason?: string;
    };

/**
 * Consumer contract implemented in Phase 6 (rule matching, delivery creation,
 * gate evaluation). Keeping this interface cleanly separated lets Phase 5 prove
 * durable enqueue, claiming, lease fencing, retries, and dead-letter recovery.
 */
export type InboundJobConsumerHandler = (
  job: InboundQueueJob,
  context: InboundJobExecutionContext
) => Promise<InboundJobExecutionResult>;

export interface QueueFailureClassification {
  category: QueueFailureCategory;
  retryable: boolean;
  outcomeUnknown: boolean;
  code: string;
  message: string;
  suggestedDelaySeconds: number | null;
}

export interface WorkspaceQueueSummaryDto {
  workspaceId: string;
  providerMode: string;
  inboundQueue: {
    ready: number;
    delayed: number;
    leased: number;
    completed: number;
    deadLetter: number;
    paused: number;
    pendingTotal: number;
    oldestPendingAt: string | null;
  };
  outboundQueue: {
    ready: number;
    delayed: number;
    leased: number;
    sent: number;
    deadLetter: number;
    outcomeUnknown: number;
  };
  recentInboundFailures: Array<{
    jobId: string;
    inboundEventId: string;
    connectionId: string;
    eventKind: string;
    providerMode: string;
    correlationId: string;
    status: string;
    attemptCount: number;
    maxAttempts: number;
    lastErrorCode: string | null;
    availableAt: string | null;
    deadLetteredAt: string | null;
    updatedAt: string;
  }>;
  workers: {
    activeInboundWorkers: number;
    lastInboundHeartbeatAt: string | null;
  };
}
