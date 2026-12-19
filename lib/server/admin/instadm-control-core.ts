import type { MaintenanceOverviewDto, MaintenanceTaskKey } from "../instadm/maintenance/types";
import type { WorkerHealthAssessment, WorkerHealthState } from "../instadm/queue/health-core";

const TASK_KEY_ALLOWLIST: Record<MaintenanceTaskKey, true> = {
  instagram_token_refresh: true,
  credential_encryption_rotation: true,
  worker_lease_recovery: true,
  next_post_scope_reconciliation: true,
  buffer_post_reconciliation: true,
  account_deletion_reconciliation: true,
  meta_data_deletion_reconciliation: true,
  mfa_recovery_reconciliation: true,
  expired_invite_oauth_cleanup: true,
  privacy_retention_cleanup: true,
  abandoned_instadm_asset_cleanup: true,
};

export const ADMIN_INSTADM_TASK_KEYS = Object.keys(
  TASK_KEY_ALLOWLIST
) as readonly MaintenanceTaskKey[];

export interface AdminInstadmConnectionSummary {
  total: number;
  connected: number;
  sandbox: number;
  live: number;
  paused: number;
  reauthRequired: number;
  inCooldown: number;
  revoked: number;
}

export interface AdminInstadmConnectionRow {
  id: string;
  workspaceId: string;
  igUsername: string;
  providerMode: string;
  loginProduct: string;
  status: string;
  isPaused: boolean;
  tokenExpiresAt: string | null;
  tokenRefreshFailures: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  cooldownUntil: string | null;
  cooldownReason: string | null;
  disconnectedAt: string | null;
  updatedAt: string;
}

export interface AdminInstadmWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  workspaceKind: string;
  instadmPaused: boolean;
  createdAt: string;
}

export interface AdminInstadmFlagRow {
  key: string;
  description: string | null;
  isEnabled: boolean;
}

export interface AdminMetaDeletionRow {
  id: string;
  confirmationCode: string;
  status: string;
  connectionsRevoked: number;
  requestedAt: string;
  completedAt: string | null;
  summary: string | null;
}

export interface AdminMetaDeletionSummary {
  total: number;
  pending: number;
  completed: number;
  failed: number;
}

export interface AdminKeyringStatusDto {
  configured: boolean;
  primaryKeyId: string | null;
  previousKeysCount: number;
  instagramTotal: number;
  instagramOnPrimary: number;
  instagramRemaining: number;
  bufferTotal: number;
  bufferOnPrimary: number;
  bufferRemaining: number;
  totalRemainingRotation: number;
}

export interface AdminAuditEntryRow {
  id: string;
  actorUserId: string | null;
  actorRole: string | null;
  permissionUsed: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  reason: string;
  resultStatus: string;
  createdAt: string;
}

export interface AdminInstadmSafetyBadges {
  liveAutomationPaused: boolean;
  liveWebhooksPaused: boolean;
  sandboxEnabled: boolean;
  globalKillswitchActive: boolean;
  dispatchKillswitchActive: boolean;
  webhooksKillswitchActive: boolean;
  workerHealthStatus: WorkerHealthState;
  pilotSafetyLocked: boolean;
}

export interface AdminInstadmOverviewPayload {
  observedAt: string;
  safety: AdminInstadmSafetyBadges;
  queueHealth: Record<string, unknown>;
  healthAssessment: WorkerHealthAssessment;
  webhookTelemetry: {
    channel_type: string;
    verified_at: string | null;
    last_event_at: string | null;
    last_rejected_at: string | null;
    last_reject_reason: string | null;
    last_duplicate_at: string | null;
    total_received: number;
    total_enqueued: number;
    total_duplicates: number;
    total_ignored: number;
    total_rejected: number;
    updated_at: string;
  } | null;
  outboundDiagnostics: Record<string, unknown>;
  maintenance: MaintenanceOverviewDto;
  keyring: AdminKeyringStatusDto;
  flags: AdminInstadmFlagRow[];
  workspaceCounts: {
    total: number;
    instadmPaused: number;
    suspended: number;
  };
  workspaces: AdminInstadmWorkspaceRow[];
  connectionSummary: AdminInstadmConnectionSummary;
  connections: AdminInstadmConnectionRow[];
  metaDeletionSummary: AdminMetaDeletionSummary;
  metaDeletions: AdminMetaDeletionRow[];
  recentAudit: AdminAuditEntryRow[];
}

export type ParsedAdminMaintenanceAction =
  | {
      ok: true;
      action: "run_maintenance_task";
      taskKey: MaintenanceTaskKey;
      force: boolean;
      reason: string;
    }
  | {
      ok: false;
      code: string;
      message: string;
    };

export function isValidMaintenanceTaskKey(value: unknown): value is MaintenanceTaskKey {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(TASK_KEY_ALLOWLIST, value)
  );
}

export function parseAdminMaintenanceActionBody(
  body: Record<string, unknown>
): ParsedAdminMaintenanceAction {
  const action = typeof body.action === "string" ? body.action.trim() : "";
  if (action !== "run_maintenance_task") {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Unsupported administrative action; expected 'run_maintenance_task'.",
    };
  }

  if (!isValidMaintenanceTaskKey(body.taskKey)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "A valid canonical maintenance taskKey is required.",
    };
  }

  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 5 || reason.length > 500) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      message: "Provide an operational reason between 5 and 500 characters.",
    };
  }

  const force = body.force === false ? false : true;
  return {
    ok: true,
    action: "run_maintenance_task",
    taskKey: body.taskKey,
    force,
    reason,
  };
}

export function summarizeAdminInstadmConnections(
  rows: ReadonlyArray<{
    providerMode: string;
    status: string;
    isPaused: boolean;
    cooldownUntil: string | null;
    disconnectedAt: string | null;
  }>,
  nowMs: number = Date.now()
): AdminInstadmConnectionSummary {
  const summary: AdminInstadmConnectionSummary = {
    total: rows.length,
    connected: 0,
    sandbox: 0,
    live: 0,
    paused: 0,
    reauthRequired: 0,
    inCooldown: 0,
    revoked: 0,
  };

  for (const row of rows) {
    const active = row.disconnectedAt === null && row.status !== "not_connected";
    if (row.providerMode === "sandbox") summary.sandbox += 1;
    if (row.providerMode === "live") summary.live += 1;
    if (row.status === "connected" && active) summary.connected += 1;
    if (row.isPaused && active) summary.paused += 1;
    if (row.status === "reauth_required" || row.status === "expired") {
      summary.reauthRequired += 1;
    }
    if (row.status === "revoked") summary.revoked += 1;
    if (row.cooldownUntil && active) {
      const cdMs = Date.parse(row.cooldownUntil);
      if (Number.isFinite(cdMs) && cdMs > nowMs) {
        summary.inCooldown += 1;
      }
    }
  }

  return summary;
}

export function summarizeAdminMetaDeletions(
  rows: ReadonlyArray<{ status: string }>
): AdminMetaDeletionSummary {
  const summary: AdminMetaDeletionSummary = {
    total: rows.length,
    pending: 0,
    completed: 0,
    failed: 0,
  };
  for (const row of rows) {
    if (row.status === "completed") summary.completed += 1;
    else if (row.status === "failed") summary.failed += 1;
    else summary.pending += 1;
  }
  return summary;
}

export function deriveInstanceSafetyBadges(input: {
  controlFlags: Record<string, unknown>;
  automationPausedByConstant: boolean;
  workerHealthStatus: WorkerHealthState;
}): AdminInstadmSafetyBadges {
  const liveEnabledFlag = input.controlFlags["feature.instagram_automation_enabled"] === true;
  const webhooksEnabledFlag =
    input.controlFlags["feature.instagram_webhook_ingestion_enabled"] === true;
  const sandboxEnabled = input.controlFlags["feature.instadm_sandbox_enabled"] === true;
  const globalKillswitchActive = input.controlFlags["killswitch.instadm_global"] === true;
  const dispatchKillswitchActive = input.controlFlags["killswitch.automation_dispatch"] === true;
  const webhooksKillswitchActive = input.controlFlags["killswitch.instagram_webhooks"] === true;

  const liveAutomationPaused =
    input.automationPausedByConstant ||
    !liveEnabledFlag ||
    globalKillswitchActive ||
    dispatchKillswitchActive;
  const liveWebhooksPaused =
    input.automationPausedByConstant ||
    !webhooksEnabledFlag ||
    globalKillswitchActive ||
    webhooksKillswitchActive;

  return {
    liveAutomationPaused,
    liveWebhooksPaused,
    sandboxEnabled,
    globalKillswitchActive,
    dispatchKillswitchActive,
    webhooksKillswitchActive,
    workerHealthStatus: input.workerHealthStatus,
    pilotSafetyLocked: input.automationPausedByConstant && !liveEnabledFlag,
  };
}

export function formatAdminUtc(iso: string | null | undefined): string {
  if (!iso || typeof iso !== "string") return "—";
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return "—";
  return `${new Date(parsed).toISOString().replace("T", " ").slice(0, 19)} UTC`;
}
