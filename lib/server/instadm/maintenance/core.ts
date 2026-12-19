import type {
  MaintenanceExecutionContext,
  MaintenanceFailureClass,
  MaintenanceHandlerResult,
  MaintenanceTaskClaimResult,
  MaintenanceTaskCompletionPayload,
  MaintenanceTaskCompletionResult,
  MaintenanceTaskExecutionResult,
  MaintenanceTaskHandler,
  MaintenanceTaskKey,
  MaintenanceTriggerSource,
  MaintenanceSuiteResult,
} from "./types";

const REDACT_BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;
const REDACT_QUERY_SECRET_RE =
  /([?&](?:access_token|refresh_token|client_secret|code|token|key|secret)=)[^&\s]+/gi;
const REDACT_LONG_HEX_RE = /\b[0-9a-f]{40,}\b/gi;

export function sanitizeMaintenanceSummary(raw: unknown): string {
  const rawStr =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : raw && typeof raw === "object" && "message" in raw
          ? String((raw as { message: unknown }).message)
          : String(raw || "Unknown error");

  return rawStr
    .replace(REDACT_BEARER_RE, "$1[REDACTED]")
    .replace(REDACT_QUERY_SECRET_RE, "$1[REDACTED]")
    .replace(REDACT_LONG_HEX_RE, "[REDACTED_HASH]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 480);
}

export function classifyMaintenanceFailure(error: unknown): {
  failureClass: MaintenanceFailureClass;
  errorCode: string;
  summary: string;
  nextEligibleDelaySeconds?: number;
} {
  const summary = sanitizeMaintenanceSummary(error);
  const code =
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code.trim().slice(0, 80)
      : "MAINTENANCE_EXECUTION_ERROR";

  const upper = `${code} ${summary}`.toUpperCase();

  if (upper.includes("FEATURE_PAUSED") || upper.includes("KILLSWITCH") || upper.includes("PAUSED")) {
    return {
      failureClass: "paused_by_policy",
      errorCode: code || "PAUSED_BY_POLICY",
      summary,
      nextEligibleDelaySeconds: 900,
    };
  }
  if (upper.includes("NOT_CONFIGURED") || upper.includes("MISSING") || upper.includes("ENV")) {
    return {
      failureClass: "config_unavailable",
      errorCode: code || "CONFIG_UNAVAILABLE",
      summary,
      nextEligibleDelaySeconds: 1800,
    };
  }
  if (upper.includes("RATE_LIMIT") || upper.includes("429") || upper.includes("THROTTLE")) {
    return {
      failureClass: "rate_limited",
      errorCode: code || "RATE_LIMITED",
      summary,
      nextEligibleDelaySeconds: 900,
    };
  }
  if (
    upper.includes("AUTH") ||
    upper.includes("401") ||
    upper.includes("403") ||
    upper.includes("REVOKED") ||
    upper.includes("EXPIRED_TOKEN")
  ) {
    return {
      failureClass: "auth",
      errorCode: code || "AUTH_ERROR",
      summary,
      nextEligibleDelaySeconds: 1800,
    };
  }
  if (upper.includes("DEADLINE") || upper.includes("BUDGET")) {
    return {
      failureClass: "budget_exceeded",
      errorCode: code || "BUDGET_EXCEEDED",
      summary,
      nextEligibleDelaySeconds: 300,
    };
  }
  if (
    upper.includes("TIMEOUT") ||
    upper.includes("ABORT") ||
    upper.includes("ECONN") ||
    upper.includes("NETWORK") ||
    upper.includes("UNAVAILABLE") ||
    upper.includes("503") ||
    upper.includes("502") ||
    upper.includes("504")
  ) {
    return {
      failureClass: "transient",
      errorCode: code || "TRANSIENT_ERROR",
      summary,
    };
  }

  return {
    failureClass: "transient",
    errorCode: code || "MAINTENANCE_EXECUTION_ERROR",
    summary,
  };
}

export function calculateMaintenanceRetryDelaySeconds(
  failureClass: MaintenanceFailureClass | null,
  consecutiveFailures: number,
  cadenceSeconds: number
): number {
  const safeCadence = Math.max(60, Math.min(86400, Math.trunc(cadenceSeconds || 1800)));
  if (failureClass === "paused_by_policy" || failureClass === "config_unavailable") {
    return Math.min(safeCadence, 1800);
  }
  if (failureClass === "partial" || failureClass === "budget_exceeded") {
    return Math.min(safeCadence, 300);
  }
  const exp = Math.min(Math.max(0, Math.trunc(consecutiveFailures)), 6);
  return Math.min(Math.max(safeCadence, 300), 14400, 120 * 2 ** exp);
}

export function normalizeMaintenanceOutcome(
  raw: MaintenanceHandlerResult
): MaintenanceHandlerResult {
  const scanned = Math.max(0, Math.trunc(raw.itemsScanned ?? 0));
  const processed = Math.max(0, Math.trunc(raw.itemsProcessed ?? 0));
  const failed = Math.max(0, Math.trunc(raw.itemsFailed ?? 0));
  let status = raw.status;
  let failureClass = raw.failureClass ?? null;

  if (status === "succeeded" && failed > 0) {
    status = processed > 0 ? "partial_failure" : "failed";
    failureClass = failureClass ?? (processed > 0 ? "partial" : "transient");
  }

  return {
    status,
    failureClass,
    itemsScanned: scanned,
    itemsProcessed: processed,
    itemsFailed: failed,
    errorCode: raw.errorCode ? raw.errorCode.trim().slice(0, 80) : null,
    errorSummary: raw.errorSummary ? sanitizeMaintenanceSummary(raw.errorSummary) : null,
    metrics: raw.metrics ?? {},
    nextEligibleDelaySeconds:
      typeof raw.nextEligibleDelaySeconds === "number" && Number.isFinite(raw.nextEligibleDelaySeconds)
        ? Math.max(0, Math.trunc(raw.nextEligibleDelaySeconds))
        : null,
  };
}

export interface MaintenanceOrchestratorDeps {
  claimTask: (params: {
    taskKey: MaintenanceTaskKey;
    workerId: string;
    triggerSource: MaintenanceTriggerSource;
    triggeredByUserId?: string | null;
    leaseSeconds?: number | null;
    force?: boolean;
  }) => Promise<MaintenanceTaskClaimResult>;
  renewLease: (params: {
    taskKey: MaintenanceTaskKey;
    runId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    leaseSeconds?: number;
  }) => Promise<boolean>;
  completeTask: (
    payload: MaintenanceTaskCompletionPayload
  ) => Promise<MaintenanceTaskCompletionResult>;
  nowMs?: () => number;
}

export async function runMaintenanceTaskCore(
  params: {
    taskKey: MaintenanceTaskKey;
    workerId: string;
    triggerSource: MaintenanceTriggerSource;
    triggeredByUserId?: string | null;
    leaseSeconds?: number | null;
    force?: boolean;
    deadlineMs?: number | null;
    handler: MaintenanceTaskHandler;
  },
  deps: MaintenanceOrchestratorDeps
): Promise<MaintenanceTaskExecutionResult> {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const deadlineMs =
    typeof params.deadlineMs === "number" && Number.isFinite(params.deadlineMs)
      ? params.deadlineMs
      : null;

  if (deadlineMs !== null && nowMs() >= deadlineMs) {
    return {
      taskKey: params.taskKey,
      claimed: false,
      claimCode: "BUDGET_EXCEEDED",
      reclaimedStale: false,
      staleCommit: false,
      runId: null,
      status: "skipped",
      failureClass: "budget_exceeded",
      itemsScanned: 0,
      itemsProcessed: 0,
      itemsFailed: 0,
      errorCode: "BUDGET_EXCEEDED",
      errorSummary: "Maintenance time budget exhausted before claiming task.",
      metrics: {},
      nextEligibleAt: null,
    };
  }

  const claim = await deps.claimTask({
    taskKey: params.taskKey,
    workerId: params.workerId,
    triggerSource: params.triggerSource,
    triggeredByUserId: params.triggeredByUserId ?? null,
    leaseSeconds: params.leaseSeconds ?? null,
    force: params.force ?? false,
  });

  if (!claim.ok || !claim.runId || !claim.leaseToken || claim.fenceToken === null) {
    return {
      taskKey: params.taskKey,
      claimed: false,
      claimCode: claim.code ?? "CLAIM_SKIPPED",
      reclaimedStale: claim.reclaimedStale,
      staleCommit: false,
      runId: null,
      status: "skipped",
      failureClass: claim.code === "TASK_DISABLED" ? "paused_by_policy" : null,
      itemsScanned: 0,
      itemsProcessed: 0,
      itemsFailed: 0,
      errorCode: claim.code ?? "CLAIM_SKIPPED",
      errorSummary:
        claim.code === "ALREADY_RUNNING"
          ? `Task already running under worker ${claim.currentLeaseOwner ?? "unknown"}.`
          : claim.code === "NOT_DUE"
            ? "Task is not due yet."
            : "Task claim skipped.",
      metrics: {
        ...(claim.nextEligibleAt ? { next_eligible_at: claim.nextEligibleAt } : {}),
        ...(claim.currentLeaseOwner ? { current_lease_owner: claim.currentLeaseOwner } : {}),
      },
      nextEligibleAt: claim.nextEligibleAt,
    };
  }

  const ctx: MaintenanceExecutionContext = {
    taskKey: params.taskKey,
    runId: claim.runId,
    workerId: params.workerId,
    fenceToken: claim.fenceToken,
    deadlineMs,
    async renewLease(leaseSeconds) {
      return deps.renewLease({
        taskKey: params.taskKey,
        runId: claim.runId!,
        workerId: params.workerId,
        leaseToken: claim.leaseToken!,
        fenceToken: claim.fenceToken!,
        leaseSeconds,
      });
    },
  };

  let normalized: MaintenanceHandlerResult;
  try {
    const rawOutcome = await params.handler(ctx);
    normalized = normalizeMaintenanceOutcome(rawOutcome);
  } catch (err) {
    const classified = classifyMaintenanceFailure(err);
    normalized = {
      status: "failed",
      failureClass: classified.failureClass,
      itemsScanned: 0,
      itemsProcessed: 0,
      itemsFailed: 1,
      errorCode: classified.errorCode,
      errorSummary: classified.summary,
      metrics: {},
      nextEligibleDelaySeconds: classified.nextEligibleDelaySeconds ?? null,
    };
  }

  const commit = await deps.completeTask({
    taskKey: params.taskKey,
    runId: claim.runId,
    workerId: params.workerId,
    leaseToken: claim.leaseToken,
    fenceToken: claim.fenceToken,
    status: normalized.status,
    failureClass: normalized.failureClass ?? null,
    itemsScanned: normalized.itemsScanned ?? 0,
    itemsProcessed: normalized.itemsProcessed ?? 0,
    itemsFailed: normalized.itemsFailed ?? 0,
    errorCode: normalized.errorCode ?? null,
    errorSummary: normalized.errorSummary ?? null,
    metrics: normalized.metrics ?? {},
    nextEligibleDelaySeconds: normalized.nextEligibleDelaySeconds ?? null,
  });

  if (!commit.ok) {
    return {
      taskKey: params.taskKey,
      claimed: true,
      claimCode: claim.code,
      reclaimedStale: claim.reclaimedStale,
      staleCommit: true,
      runId: claim.runId,
      status: "failed",
      failureClass: "lease_expired",
      itemsScanned: normalized.itemsScanned ?? 0,
      itemsProcessed: normalized.itemsProcessed ?? 0,
      itemsFailed: Math.max(1, normalized.itemsFailed ?? 0),
      errorCode: commit.code ?? "STALE_WORKER_COMMIT",
      errorSummary: "Maintenance lease or fence token expired before task commit.",
      metrics: normalized.metrics ?? {},
      nextEligibleAt: commit.nextEligibleAt,
    };
  }

  return {
    taskKey: params.taskKey,
    claimed: true,
    claimCode: claim.code,
    reclaimedStale: claim.reclaimedStale,
    staleCommit: false,
    runId: claim.runId,
    status: normalized.status,
    failureClass: normalized.failureClass ?? null,
    itemsScanned: normalized.itemsScanned ?? 0,
    itemsProcessed: normalized.itemsProcessed ?? 0,
    itemsFailed: normalized.itemsFailed ?? 0,
    errorCode: normalized.errorCode ?? null,
    errorSummary: normalized.errorSummary ?? null,
    metrics: normalized.metrics ?? {},
    nextEligibleAt: commit.nextEligibleAt,
  };
}

export async function runMaintenanceSuiteCore(
  params: {
    taskKeys: readonly MaintenanceTaskKey[];
    workerId: string;
    triggerSource: MaintenanceTriggerSource;
    triggeredByUserId?: string | null;
    force?: boolean;
    budgetMs?: number;
    handlers: Partial<Record<MaintenanceTaskKey, MaintenanceTaskHandler>>;
  },
  deps: MaintenanceOrchestratorDeps
): Promise<MaintenanceSuiteResult> {
  const nowMs = deps.nowMs ?? (() => Date.now());
  const budgetMs = Math.max(1000, Math.min(params.budgetMs ?? 20_000, 120_000));
  const deadlineMs = nowMs() + budgetMs;

  const results: Partial<Record<MaintenanceTaskKey, MaintenanceTaskExecutionResult>> = {};
  let completedTasks = 0;
  let partialTasks = 0;
  let failedTasks = 0;
  let skippedTasks = 0;
  let pausedTasks = 0;
  let reclaimedStaleLeases = 0;
  let budgetExceeded = false;

  for (const taskKey of params.taskKeys) {
    if (nowMs() >= deadlineMs) {
      budgetExceeded = true;
      skippedTasks += 1;
      results[taskKey] = {
        taskKey,
        claimed: false,
        claimCode: "BUDGET_EXCEEDED",
        reclaimedStale: false,
        staleCommit: false,
        runId: null,
        status: "skipped",
        failureClass: "budget_exceeded",
        itemsScanned: 0,
        itemsProcessed: 0,
        itemsFailed: 0,
        errorCode: "BUDGET_EXCEEDED",
        errorSummary: "Maintenance suite time budget reached; deferring remaining tasks.",
        metrics: {},
        nextEligibleAt: null,
      };
      continue;
    }

    const handler = params.handlers[taskKey];
    if (!handler) {
      skippedTasks += 1;
      results[taskKey] = {
        taskKey,
        claimed: false,
        claimCode: "NO_HANDLER_REGISTERED",
        reclaimedStale: false,
        staleCommit: false,
        runId: null,
        status: "skipped",
        failureClass: "config_unavailable",
        itemsScanned: 0,
        itemsProcessed: 0,
        itemsFailed: 0,
        errorCode: "NO_HANDLER_REGISTERED",
        errorSummary: `No handler registered for task ${taskKey}.`,
        metrics: {},
        nextEligibleAt: null,
      };
      continue;
    }

    const res = await runMaintenanceTaskCore(
      {
        taskKey,
        workerId: params.workerId,
        triggerSource: params.triggerSource,
        triggeredByUserId: params.triggeredByUserId,
        force: params.force,
        deadlineMs,
        handler,
      },
      deps
    );

    results[taskKey] = res;
    if (res.reclaimedStale) reclaimedStaleLeases += 1;

    switch (res.status) {
      case "succeeded":
        completedTasks += 1;
        break;
      case "partial_failure":
        partialTasks += 1;
        break;
      case "failed":
        failedTasks += 1;
        break;
      case "paused":
        pausedTasks += 1;
        break;
      default:
        skippedTasks += 1;
        break;
    }
  }

  return {
    ok: failedTasks === 0 && partialTasks === 0,
    workerId: params.workerId,
    triggerSource: params.triggerSource,
    budgetExceeded,
    completedTasks,
    partialTasks,
    failedTasks,
    skippedTasks,
    pausedTasks,
    reclaimedStaleLeases,
    results,
  };
}
