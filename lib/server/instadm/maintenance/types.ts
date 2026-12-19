export const MAINTENANCE_TASK_KEYS = [
  "instagram_token_refresh",
  "credential_encryption_rotation",
  "worker_lease_recovery",
  "next_post_scope_reconciliation",
  "buffer_post_reconciliation",
  "account_deletion_reconciliation",
  "meta_data_deletion_reconciliation",
  "mfa_recovery_reconciliation",
  "expired_invite_oauth_cleanup",
  "privacy_retention_cleanup",
  "abandoned_instadm_asset_cleanup",
] as const;

export type MaintenanceTaskKey = (typeof MAINTENANCE_TASK_KEYS)[number];

export type MaintenanceTaskStatus =
  | "idle"
  | "running"
  | "succeeded"
  | "partial_failure"
  | "failed"
  | "skipped"
  | "paused";

export type MaintenanceRunStatus = Exclude<MaintenanceTaskStatus, "idle"> | "running";

export type MaintenanceFailureClass =
  | "transient"
  | "auth"
  | "rate_limited"
  | "paused_by_policy"
  | "budget_exceeded"
  | "config_unavailable"
  | "permanent"
  | "partial"
  | "lease_expired";

export type MaintenanceTriggerSource =
  | "cron_reconcile"
  | "cron_purge"
  | "cron_refresh_tokens"
  | "worker_iteration"
  | "admin_manual"
  | "system_reap"
  | "test";

export interface MaintenanceTaskClaimResult {
  ok: boolean;
  code: string | null;
  reclaimedStale: boolean;
  taskKey: MaintenanceTaskKey;
  runId: string | null;
  workerId: string | null;
  leaseToken: string | null;
  fenceToken: number | null;
  leaseExpiresAt: string | null;
  cadenceSeconds: number | null;
  nextEligibleAt: string | null;
  currentLeaseOwner: string | null;
}

export interface MaintenanceTaskCompletionPayload {
  taskKey: MaintenanceTaskKey;
  runId: string;
  workerId: string;
  leaseToken: string;
  fenceToken: number;
  status: Exclude<MaintenanceTaskStatus, "idle" | "running">;
  failureClass?: MaintenanceFailureClass | null;
  itemsScanned?: number;
  itemsProcessed?: number;
  itemsFailed?: number;
  errorCode?: string | null;
  errorSummary?: string | null;
  metrics?: Record<string, unknown>;
  nextEligibleDelaySeconds?: number | null;
}

export interface MaintenanceTaskCompletionResult {
  ok: boolean;
  code: string | null;
  taskKey: MaintenanceTaskKey;
  runId: string;
  status: string | null;
  durationMs: number | null;
  consecutiveFailures: number | null;
  nextEligibleAt: string | null;
}

export interface MaintenanceHandlerResult {
  status: Exclude<MaintenanceTaskStatus, "idle" | "running">;
  failureClass?: MaintenanceFailureClass | null;
  itemsScanned?: number;
  itemsProcessed?: number;
  itemsFailed?: number;
  errorCode?: string | null;
  errorSummary?: string | null;
  metrics?: Record<string, unknown>;
  nextEligibleDelaySeconds?: number | null;
}

export interface MaintenanceExecutionContext {
  taskKey: MaintenanceTaskKey;
  runId: string;
  workerId: string;
  fenceToken: number;
  deadlineMs: number | null;
  renewLease: (leaseSeconds?: number) => Promise<boolean>;
}

export type MaintenanceTaskHandler = (
  ctx: MaintenanceExecutionContext
) => Promise<MaintenanceHandlerResult>;

export interface MaintenanceTaskExecutionResult {
  taskKey: MaintenanceTaskKey;
  claimed: boolean;
  claimCode: string | null;
  reclaimedStale: boolean;
  staleCommit: boolean;
  runId: string | null;
  status: MaintenanceTaskStatus;
  failureClass: MaintenanceFailureClass | null;
  itemsScanned: number;
  itemsProcessed: number;
  itemsFailed: number;
  errorCode: string | null;
  errorSummary: string | null;
  metrics: Record<string, unknown>;
  nextEligibleAt: string | null;
}

export interface MaintenanceSuiteResult {
  ok: boolean;
  workerId: string;
  triggerSource: MaintenanceTriggerSource;
  budgetExceeded: boolean;
  completedTasks: number;
  partialTasks: number;
  failedTasks: number;
  skippedTasks: number;
  pausedTasks: number;
  reclaimedStaleLeases: number;
  results: Partial<Record<MaintenanceTaskKey, MaintenanceTaskExecutionResult>>;
}

export interface MaintenanceTaskSummaryDto {
  taskKey: MaintenanceTaskKey;
  category: string;
  description: string;
  cadenceSeconds: number;
  leaseSeconds: number;
  status: MaintenanceTaskStatus;
  isEnabled: boolean;
  fenceToken: number;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  currentRunId: string | null;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastSucceededAt: string | null;
  nextEligibleAt: string;
  consecutiveFailures: number;
  lastErrorCode: string | null;
  lastErrorSummary: string | null;
  lastMetrics: Record<string, unknown>;
  updatedAt: string;
}

export interface MaintenanceRunSummaryDto {
  id: string;
  taskKey: MaintenanceTaskKey;
  triggerSource: MaintenanceTriggerSource;
  workerId: string;
  fenceToken: number;
  status: MaintenanceRunStatus;
  failureClass: MaintenanceFailureClass | null;
  itemsScanned: number;
  itemsProcessed: number;
  itemsFailed: number;
  durationMs: number | null;
  errorCode: string | null;
  errorSummary: string | null;
  metrics: Record<string, unknown>;
  startedAt: string;
  finishedAt: string | null;
}

export interface MaintenanceOverviewDto {
  observedAt: string;
  tasks: MaintenanceTaskSummaryDto[];
  recentRuns: MaintenanceRunSummaryDto[];
}
