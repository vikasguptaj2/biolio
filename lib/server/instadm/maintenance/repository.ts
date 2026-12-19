import "server-only";
import type { Json } from "@/src/types/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  MaintenanceFailureClass,
  MaintenanceOverviewDto,
  MaintenanceRunStatus,
  MaintenanceRunSummaryDto,
  MaintenanceTaskClaimResult,
  MaintenanceTaskCompletionPayload,
  MaintenanceTaskCompletionResult,
  MaintenanceTaskKey,
  MaintenanceTaskStatus,
  MaintenanceTaskSummaryDto,
  MaintenanceTriggerSource,
} from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

export async function claimMaintenanceTaskRpc(
  params: {
    taskKey: MaintenanceTaskKey;
    workerId: string;
    triggerSource: MaintenanceTriggerSource;
    triggeredByUserId?: string | null;
    leaseSeconds?: number | null;
    force?: boolean;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<MaintenanceTaskClaimResult> {
  const { data, error } = await adminDb.rpc("instadm_claim_maintenance_task", {
    p_task_key: params.taskKey,
    p_worker_id: params.workerId,
    p_trigger_source: params.triggerSource,
    p_triggered_by_user_id: params.triggeredByUserId ?? undefined,
    p_lease_seconds: params.leaseSeconds ?? undefined,
    p_force: params.force ?? false,
  });

  if (error) {
    throw new Error(`CLAIM_MAINTENANCE_TASK_FAILED: ${error.message}`);
  }

  const row = asObject(data);
  return {
    ok: row.ok === true,
    code: typeof row.code === "string" ? row.code : null,
    reclaimedStale: row.reclaimed_stale === true,
    taskKey: (typeof row.task_key === "string"
      ? row.task_key
      : params.taskKey) as MaintenanceTaskKey,
    runId: typeof row.run_id === "string" ? row.run_id : null,
    workerId: typeof row.worker_id === "string" ? row.worker_id : null,
    leaseToken: typeof row.lease_token === "string" ? row.lease_token : null,
    fenceToken:
      typeof row.fence_token === "number" ? row.fence_token : null,
    leaseExpiresAt:
      typeof row.lease_expires_at === "string" ? row.lease_expires_at : null,
    cadenceSeconds:
      typeof row.cadence_seconds === "number" ? row.cadence_seconds : null,
    nextEligibleAt:
      typeof row.next_eligible_at === "string" ? row.next_eligible_at : null,
    currentLeaseOwner:
      typeof row.current_lease_owner === "string"
        ? row.current_lease_owner
        : null,
  };
}

export async function renewMaintenanceLeaseRpc(
  params: {
    taskKey: MaintenanceTaskKey;
    runId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    leaseSeconds?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<boolean> {
  const { data, error } = await adminDb.rpc("instadm_renew_maintenance_lease", {
    p_task_key: params.taskKey,
    p_run_id: params.runId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_lease_seconds: params.leaseSeconds ?? 180,
  });

  if (error) {
    throw new Error(`RENEW_MAINTENANCE_LEASE_FAILED: ${error.message}`);
  }
  const row = asObject(data);
  return row.ok === true;
}

export async function completeMaintenanceTaskRpc(
  payload: MaintenanceTaskCompletionPayload,
  adminDb: AdminDbClient = createAdminClient()
): Promise<MaintenanceTaskCompletionResult> {
  const { data, error } = await adminDb.rpc("instadm_complete_maintenance_task", {
    p_task_key: payload.taskKey,
    p_run_id: payload.runId,
    p_worker_id: payload.workerId,
    p_lease_token: payload.leaseToken,
    p_fence_token: payload.fenceToken,
    p_status: payload.status,
    p_failure_class: payload.failureClass ?? undefined,
    p_items_scanned: payload.itemsScanned ?? 0,
    p_items_processed: payload.itemsProcessed ?? 0,
    p_items_failed: payload.itemsFailed ?? 0,
    p_error_code: payload.errorCode ?? undefined,
    p_error_summary: payload.errorSummary ?? undefined,
    p_metrics: (payload.metrics ?? {}) as Json,
    p_next_eligible_delay_seconds:
      payload.nextEligibleDelaySeconds ?? undefined,
  });

  if (error) {
    throw new Error(`COMPLETE_MAINTENANCE_TASK_FAILED: ${error.message}`);
  }

  const row = asObject(data);
  return {
    ok: row.ok === true,
    code: typeof row.code === "string" ? row.code : null,
    taskKey: (typeof row.task_key === "string"
      ? row.task_key
      : payload.taskKey) as MaintenanceTaskKey,
    runId: typeof row.run_id === "string" ? row.run_id : payload.runId,
    status: typeof row.status === "string" ? row.status : null,
    durationMs: typeof row.duration_ms === "number" ? row.duration_ms : null,
    consecutiveFailures:
      typeof row.consecutive_failures === "number"
        ? row.consecutive_failures
        : null,
    nextEligibleAt:
      typeof row.next_eligible_at === "string" ? row.next_eligible_at : null,
  };
}

export async function reclaimExpiredMaintenanceLeasesRpc(
  adminDb: AdminDbClient = createAdminClient()
): Promise<{ ok: boolean; reclaimedTasks: number }> {
  const { data, error } = await adminDb.rpc(
    "instadm_reclaim_expired_maintenance_leases"
  );
  if (error) {
    throw new Error(`RECLAIM_MAINTENANCE_LEASES_FAILED: ${error.message}`);
  }
  const row = asObject(data);
  return {
    ok: row.ok === true,
    reclaimedTasks: Number(row.reclaimed_tasks ?? 0),
  };
}

export async function cleanupExpiredAuthAndInvitesRpc(
  params: { batchLimit?: number; runRetentionDays?: number } = {},
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  deletedOauthNonces: number;
  deletedMfaUsedCodes: number;
  deletedInvitations: number;
  deletedMaintenanceRuns: number;
}> {
  const { data, error } = await adminDb.rpc(
    "instadm_cleanup_expired_auth_and_invites",
    {
      p_batch_limit: params.batchLimit ?? 500,
      p_run_retention_days: params.runRetentionDays ?? 30,
    }
  );
  if (error) {
    throw new Error(`CLEANUP_AUTH_INVITES_FAILED: ${error.message}`);
  }
  const row = asObject(data);
  return {
    ok: row.ok === true,
    deletedOauthNonces: Number(row.deleted_oauth_nonces ?? 0),
    deletedMfaUsedCodes: Number(row.deleted_mfa_used_codes ?? 0),
    deletedInvitations: Number(row.deleted_invitations ?? 0),
    deletedMaintenanceRuns: Number(row.deleted_maintenance_runs ?? 0),
  };
}

export async function reconcileMetaDataDeletionRequestsRpc(
  limit = 100,
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  requestsScanned: number;
  requestsCompleted: number;
  orphanedCredentialsPurged: number;
  rulesPaused: number;
}> {
  const { data, error } = await adminDb.rpc(
    "instadm_reconcile_meta_data_deletion_requests",
    { p_limit: limit }
  );
  if (error) {
    throw new Error(`RECONCILE_META_DELETION_FAILED: ${error.message}`);
  }
  const row = asObject(data);
  return {
    ok: row.ok === true,
    requestsScanned: Number(row.requests_scanned ?? 0),
    requestsCompleted: Number(row.requests_completed ?? 0),
    orphanedCredentialsPurged: Number(row.orphaned_credentials_purged ?? 0),
    rulesPaused: Number(row.rules_paused ?? 0),
  };
}

export async function runPrivacyRetentionCleanupRpc(
  batchLimit = 500,
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  ok: boolean;
  deletedInboundEvents: number;
  deletedRateWindows: number;
  deletedCompletedOutboundJobs: number;
  deletedCompletedInboundJobs: number;
  anonymizedClosedContacts: number;
}> {
  const { data, error } = await adminDb.rpc("instadm_run_privacy_retention_cleanup", {
    p_batch_limit: Math.min(Math.max(Math.trunc(batchLimit), 1), 2000),
  });
  if (error) {
    throw new Error(`PRIVACY_RETENTION_CLEANUP_FAILED: ${error.message}`);
  }
  const row = asObject(data);
  return {
    ok: row.ok === true,
    deletedInboundEvents: Number(row.deleted_inbound_events ?? 0),
    deletedRateWindows: Number(row.deleted_rate_windows ?? 0),
    deletedCompletedOutboundJobs: Number(row.deleted_completed_outbound_jobs ?? 0),
    deletedCompletedInboundJobs: Number(row.deleted_completed_inbound_jobs ?? 0),
    anonymizedClosedContacts: Number(row.anonymized_closed_contacts ?? 0),
  };
}

export async function fetchAdminMaintenanceOverviewRpc(
  actor: { userId: string; roleId: string },
  runLimit = 30,
  adminDb: AdminDbClient = createAdminClient()
): Promise<MaintenanceOverviewDto> {
  const { data, error } = await adminDb.rpc("instadm_list_maintenance_overview", {
    p_actor_user_id: actor.userId,
    p_actor_role_id: actor.roleId,
    p_run_limit: runLimit,
  });
  if (error) {
    throw new Error(`LIST_MAINTENANCE_OVERVIEW_FAILED: ${error.message}`);
  }

  const root = asObject(data);
  const rawTasks = Array.isArray(root.tasks) ? root.tasks : [];
  const rawRuns = Array.isArray(root.recent_runs) ? root.recent_runs : [];

  const tasks: MaintenanceTaskSummaryDto[] = rawTasks.map((entry) => {
    const t = asObject(entry);
    return {
      taskKey: String(t.task_key || "") as MaintenanceTaskKey,
      category: String(t.category || ""),
      description: String(t.description || ""),
      cadenceSeconds: Number(t.cadence_seconds ?? 0),
      leaseSeconds: Number(t.lease_seconds ?? 180),
      status: String(t.status || "idle") as MaintenanceTaskStatus,
      isEnabled: Boolean(t.is_enabled),
      fenceToken: Number(t.fence_token ?? 0),
      leaseOwner: typeof t.lease_owner === "string" ? t.lease_owner : null,
      leaseExpiresAt:
        typeof t.lease_expires_at === "string" ? t.lease_expires_at : null,
      currentRunId:
        typeof t.current_run_id === "string" ? t.current_run_id : null,
      lastStartedAt:
        typeof t.last_started_at === "string" ? t.last_started_at : null,
      lastFinishedAt:
        typeof t.last_finished_at === "string" ? t.last_finished_at : null,
      lastSucceededAt:
        typeof t.last_succeeded_at === "string" ? t.last_succeeded_at : null,
      nextEligibleAt: String(t.next_eligible_at || ""),
      consecutiveFailures: Number(t.consecutive_failures ?? 0),
      lastErrorCode:
        typeof t.last_error_code === "string" ? t.last_error_code : null,
      lastErrorSummary:
        typeof t.last_error_summary === "string" ? t.last_error_summary : null,
      lastMetrics: asObject(t.last_metrics),
      updatedAt: String(t.updated_at || ""),
    };
  });

  const recentRuns: MaintenanceRunSummaryDto[] = rawRuns.map((entry) => {
    const r = asObject(entry);
    return {
      id: String(r.id || ""),
      taskKey: String(r.task_key || "") as MaintenanceTaskKey,
      triggerSource: String(r.trigger_source || "system_reap") as MaintenanceTriggerSource,
      workerId: String(r.worker_id || ""),
      fenceToken: Number(r.fence_token ?? 0),
      status: String(r.status || "failed") as MaintenanceRunStatus,
      failureClass:
        typeof r.failure_class === "string"
          ? (r.failure_class as MaintenanceFailureClass)
          : null,
      itemsScanned: Number(r.items_scanned ?? 0),
      itemsProcessed: Number(r.items_processed ?? 0),
      itemsFailed: Number(r.items_failed ?? 0),
      durationMs: typeof r.duration_ms === "number" ? r.duration_ms : null,
      errorCode: typeof r.error_code === "string" ? r.error_code : null,
      errorSummary:
        typeof r.error_summary === "string" ? r.error_summary : null,
      metrics: asObject(r.metrics),
      startedAt: String(r.started_at || ""),
      finishedAt: typeof r.finished_at === "string" ? r.finished_at : null,
    };
  });

  return {
    observedAt: String(root.observed_at || new Date().toISOString()),
    tasks,
    recentRuns,
  };
}
