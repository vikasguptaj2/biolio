/**
 * Pure worker health classification and operational alerting helpers (`node --test` safe).
 * Zero `server-only` or runtime `.ts` imports.
 */

export type WorkerHealthState =
  | "healthy"
  | "degraded"
  | "stale_heartbeat"
  | "offline"
  | "paused"
  | "config_unavailable";

export interface WorkerLeaseHealthSnapshot {
  workerId: string;
  queueName: string;
  hostname: string | null;
  status: string;
  lastHeartbeatAt: string;
  leaseExpiresAt: string;
  processedCount: number;
}

export interface WorkerDerivedStatus extends WorkerLeaseHealthSnapshot {
  classification: "active" | "stale_heartbeat" | "draining" | "stopped";
  heartbeatAgeSeconds: number;
}

export interface WorkerAlertItem {
  severity: "critical" | "warning" | "info";
  code: string;
  message: string;
}

export interface WorkerHealthAssessment {
  status: WorkerHealthState;
  observedAt: string;
  freshWorkers: number;
  staleWorkers: number;
  stoppedWorkers: number;
  oldestPendingAgeSeconds: number | null;
  avgDispatchMs1h: number;
  alerts: WorkerAlertItem[];
  workers: WorkerDerivedStatus[];
}

export const WORKER_STALE_HEARTBEAT_SECONDS = 90;
export const WORKER_BACKLOG_LAG_DEGRADED_SECONDS = 300;

export interface EvaluateWorkerHealthInput {
  nowMs?: number;
  configValid: boolean;
  sandboxAllowed: boolean;
  liveAllowed: boolean;
  globalKillswitch: boolean;
  dispatchKillswitch: boolean;
  workers: WorkerLeaseHealthSnapshot[];
  inboundPending: number;
  outboundPending: number;
  oldestInboundPendingAt: string | null;
  oldestOutboundPendingAt: string | null;
  inboundExpiredLeases: number;
  outboundExpiredLeases: number;
  inboundDeadLetter: number;
  outboundDeadLetter: number;
  outboundUnknown: number;
  cooldownCount: number;
  accepted1h: number;
  failed1h: number;
  unknown1h: number;
  avgDispatchMs1h: number;
  maintenanceFailingTasks: number;
  maintenanceStaleLeases: number;
}

export function computeOldestPendingAgeSeconds(
  timestamps: Array<string | null | undefined>,
  nowMs: number
): number | null {
  let oldestMs: number | null = null;
  for (const raw of timestamps) {
    if (!raw) continue;
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) continue;
    if (oldestMs === null || parsed < oldestMs) {
      oldestMs = parsed;
    }
  }
  if (oldestMs === null) return null;
  return Math.max(0, Math.round((nowMs - oldestMs) / 1000));
}

export function classifySingleWorkerLease(
  worker: WorkerLeaseHealthSnapshot,
  nowMs: number
): WorkerDerivedStatus {
  const hbMs = Date.parse(worker.lastHeartbeatAt);
  const expMs = Date.parse(worker.leaseExpiresAt);
  const ageSeconds = Number.isFinite(hbMs)
    ? Math.max(0, Math.round((nowMs - hbMs) / 1000))
    : 999_999;

  let classification: WorkerDerivedStatus["classification"];
  if (worker.status === "stopped") {
    classification = "stopped";
  } else if (worker.status === "draining") {
    classification =
      !Number.isFinite(expMs) || expMs <= nowMs ? "stale_heartbeat" : "draining";
  } else if (
    !Number.isFinite(expMs) ||
    expMs <= nowMs ||
    ageSeconds > WORKER_STALE_HEARTBEAT_SECONDS
  ) {
    classification = "stale_heartbeat";
  } else {
    classification = "active";
  }

  return {
    ...worker,
    classification,
    heartbeatAgeSeconds: ageSeconds,
  };
}

export function evaluateWorkerHealthState(
  input: EvaluateWorkerHealthInput
): WorkerHealthAssessment {
  const nowMs = input.nowMs ?? Date.now();
  const observedAt = new Date(nowMs).toISOString();

  const derivedWorkers = input.workers.map((w) =>
    classifySingleWorkerLease(w, nowMs)
  );
  const freshWorkers = derivedWorkers.filter(
    (w) => w.classification === "active"
  ).length;
  const staleWorkers = derivedWorkers.filter(
    (w) => w.classification === "stale_heartbeat"
  ).length;
  const stoppedWorkers = derivedWorkers.filter(
    (w) => w.classification === "stopped"
  ).length;

  const oldestPendingAgeSeconds = computeOldestPendingAgeSeconds(
    [input.oldestInboundPendingAt, input.oldestOutboundPendingAt],
    nowMs
  );
  const totalPending = Math.max(0, input.inboundPending) + Math.max(0, input.outboundPending);
  const totalExpiredLeases =
    Math.max(0, input.inboundExpiredLeases) +
    Math.max(0, input.outboundExpiredLeases);
  const totalDeadLetter =
    Math.max(0, input.inboundDeadLetter) + Math.max(0, input.outboundDeadLetter);

  const alerts: WorkerAlertItem[] = [];

  if (!input.configValid) {
    alerts.push({
      severity: "critical",
      code: "CONFIG_UNAVAILABLE",
      message: "InstaDM worker runtime mode configuration or feature flags failed closed.",
    });
  }
  if (input.globalKillswitch || input.dispatchKillswitch) {
    alerts.push({
      severity: "warning",
      code: input.globalKillswitch ? "KILLSWITCH_GLOBAL" : "KILLSWITCH_DISPATCH",
      message: input.globalKillswitch
        ? "Global InstaDM killswitch is active."
        : "Outbound automation dispatch killswitch is active.",
    });
  }
  if (staleWorkers > 0) {
    alerts.push({
      severity: "warning",
      code: "STALE_WORKER_HEARTBEAT",
      message: `${staleWorkers} worker lease(s) missed heartbeat or expired and await reclamation.`,
    });
  }
  if (input.outboundUnknown > 0) {
    alerts.push({
      severity: "critical",
      code: "OUTCOME_UNKNOWN_PENDING",
      message: `${input.outboundUnknown} outbound send attempt(s) require manual operator reconciliation.`,
    });
  }
  if (totalDeadLetter > 0) {
    alerts.push({
      severity: "warning",
      code: "DEAD_LETTER_BACKLOG",
      message: `${totalDeadLetter} queue job(s) are in dead_letter storage.`,
    });
  }
  if (totalExpiredLeases > 0) {
    alerts.push({
      severity: "warning",
      code: "EXPIRED_QUEUE_LEASES",
      message: `${totalExpiredLeases} leased queue job(s) passed lease expiry.`,
    });
  }
  if (
    oldestPendingAgeSeconds !== null &&
    oldestPendingAgeSeconds > WORKER_BACKLOG_LAG_DEGRADED_SECONDS
  ) {
    alerts.push({
      severity: "warning",
      code: "QUEUE_LAG_HIGH",
      message: `Oldest pending queue item age is ${oldestPendingAgeSeconds}s.`,
    });
  }
  if (input.cooldownCount > 0) {
    alerts.push({
      severity: "info",
      code: "CONNECTION_COOLDOWN_ACTIVE",
      message: `${input.cooldownCount} connection(s) are temporarily in rate-limit cooldown.`,
    });
  }
  if (input.maintenanceFailingTasks > 0 || input.maintenanceStaleLeases > 0) {
    alerts.push({
      severity: "warning",
      code: "MAINTENANCE_DEGRADED",
      message: `Maintenance reported ${input.maintenanceFailingTasks} failing task(s) and ${input.maintenanceStaleLeases} stale lease(s).`,
    });
  }

  let status: WorkerHealthState;
  if (!input.configValid) {
    status = "config_unavailable";
  } else if (
    input.globalKillswitch ||
    input.dispatchKillswitch ||
    (!input.sandboxAllowed && !input.liveAllowed)
  ) {
    status = "paused";
  } else if (freshWorkers === 0) {
    status = staleWorkers > 0 ? "stale_heartbeat" : "offline";
    if (status === "offline" && totalPending > 0) {
      alerts.push({
        severity: "critical",
        code: "NO_ACTIVE_WORKERS_WITH_BACKLOG",
        message: `${totalPending} queued job(s) waiting with zero active workers.`,
      });
    }
  } else if (
    staleWorkers > 0 ||
    totalExpiredLeases > 0 ||
    input.outboundUnknown > 0 ||
    totalDeadLetter > 0 ||
    (oldestPendingAgeSeconds !== null &&
      oldestPendingAgeSeconds > WORKER_BACKLOG_LAG_DEGRADED_SECONDS) ||
    input.cooldownCount > 0 ||
    (input.failed1h >= 5 && input.failed1h > input.accepted1h) ||
    input.maintenanceFailingTasks > 0 ||
    input.maintenanceStaleLeases > 0
  ) {
    status = "degraded";
  } else {
    status = "healthy";
  }

  return {
    status,
    observedAt,
    freshWorkers,
    staleWorkers,
    stoppedWorkers,
    oldestPendingAgeSeconds,
    avgDispatchMs1h: Math.max(0, Math.round(input.avgDispatchMs1h)),
    alerts,
    workers: derivedWorkers,
  };
}
