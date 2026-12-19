import "server-only";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { normalizeDatabaseSearchTerm } from "@/lib/search-term";
import { fetchAdminMaintenanceOverviewRpc } from "@/lib/server/instadm/maintenance/repository";
import { runMaintenanceTask } from "@/lib/server/instadm/maintenance/runner";
import type {
  MaintenanceTaskExecutionResult,
  MaintenanceTaskKey,
} from "@/lib/server/instadm/maintenance/types";
import { getGlobalAdminQueueHealth } from "@/lib/server/instadm/queue/health";
import { inspectCredentialKeyRingHealth } from "@/lib/server/instadm/security/credentials";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/src/types/database.types";
import {
  deriveInstanceSafetyBadges,
  summarizeAdminInstadmConnections,
  summarizeAdminMetaDeletions,
  type AdminAuditEntryRow,
  type AdminInstadmConnectionRow,
  type AdminInstadmFlagRow,
  type AdminInstadmOverviewPayload,
  type AdminInstadmWorkspaceRow,
  type AdminKeyringStatusDto,
  type AdminMetaDeletionRow,
} from "./instadm-control-core";

const INSTADM_FLAG_KEYS = [
  "feature.instagram_automation_enabled",
  "feature.instagram_webhook_ingestion_enabled",
  "feature.instadm_sandbox_enabled",
  "killswitch.instadm_global",
  "killswitch.automation_dispatch",
  "killswitch.instagram_webhooks",
] as const;

function asObj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export async function getAdminInstadmControlOverview(
  actor: { userId: string; roleId: string; permissions: string[] },
  options: { workspaceQuery?: string } = {}
): Promise<AdminInstadmOverviewPayload> {
  const adminDb = createAdminClient();
  const canReadAudit = actor.permissions.includes("audit.read");
  const canReadWorkspaces = actor.permissions.includes("workspaces.read");

  const rawSearch = (options.workspaceQuery || "").trim();
  const cleanSearch = normalizeDatabaseSearchTerm(rawSearch);

  let keyringConfig = { configured: false, primaryKeyId: null as string | null, previousKeyIds: [] as string[] };
  try {
    keyringConfig = inspectCredentialKeyRingHealth();
  } catch {
    keyringConfig = { configured: false, primaryKeyId: null, previousKeyIds: [] };
  }

  let wsQuery = adminDb
    .from("workspaces")
    .select("id, name, slug, status, workspace_kind, instadm_paused, created_at")
    .order("created_at", { ascending: false })
    .limit(25);
  if (cleanSearch) {
    const pattern = `"*${cleanSearch}*"`;
    wsQuery = wsQuery.or(`slug.ilike.${pattern},name.ilike.${pattern}`);
  }

  const [
    queuePack,
    maintenance,
    keyringRpcRes,
    flagsRes,
    wsTotalRes,
    wsPausedRes,
    wsSuspendedRes,
    wsListRes,
    connectionsRes,
    deletionsRes,
    auditRes,
  ] = await Promise.all([
    getGlobalAdminQueueHealth({ userId: actor.userId, roleId: actor.roleId }),
    fetchAdminMaintenanceOverviewRpc({ userId: actor.userId, roleId: actor.roleId }, 40),
    adminDb
      .rpc("instadm_get_keyring_rotation_status", {
        p_actor_user_id: actor.userId,
        p_actor_role_id: actor.roleId,
        p_primary_key_id: keyringConfig.primaryKeyId ?? undefined,
      })
      .then((res) => res, () => ({ data: null, error: { message: "unavailable" } })),
    adminDb
      .from("feature_flags")
      .select("key, description, is_enabled")
      .in("key", [...INSTADM_FLAG_KEYS])
      .order("key", { ascending: true }),
    canReadWorkspaces
      ? adminDb.from("workspaces").select("*", { count: "exact", head: true })
      : Promise.resolve({ count: 0 }),
    canReadWorkspaces
      ? adminDb
          .from("workspaces")
          .select("*", { count: "exact", head: true })
          .eq("instadm_paused", true)
      : Promise.resolve({ count: 0 }),
    canReadWorkspaces
      ? adminDb
          .from("workspaces")
          .select("*", { count: "exact", head: true })
          .eq("status", "suspended")
      : Promise.resolve({ count: 0 }),
    canReadWorkspaces ? wsQuery : Promise.resolve({ data: [] }),
    adminDb
      .from("instagram_connections")
      .select(
        "id, workspace_id, channel_type, provider_mode, login_product, ig_username, status, is_paused, token_expires_at, token_refresh_failures, last_error_code, last_error_message, cooldown_until, cooldown_reason, disconnected_at, updated_at"
      )
      .order("updated_at", { ascending: false })
      .limit(50),
    adminDb
      .from("instadm_data_deletion_requests")
      .select(
        "id, confirmation_code, status, connections_revoked, requested_at, completed_at, summary"
      )
      .order("requested_at", { ascending: false })
      .limit(25),
    canReadAudit
      ? adminDb
          .from("admin_audit_logs")
          .select(
            "id, actor_user_id, actor_role, permission_used, action, target_type, target_id, reason, result_status, created_at"
          )
          .order("created_at", { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [] }),
  ]);

  const keyringRoot = asObj(keyringRpcRes.data);
  const igCreds = asObj(keyringRoot.instagram_credentials);
  const bufCreds = asObj(keyringRoot.buffer_credentials);
  const keyring: AdminKeyringStatusDto = {
    configured: keyringConfig.configured,
    primaryKeyId: keyringConfig.primaryKeyId,
    previousKeysCount: keyringConfig.previousKeyIds.length,
    instagramTotal: Number(igCreds.total ?? 0),
    instagramOnPrimary: Number(igCreds.on_primary ?? 0),
    instagramRemaining: Number(igCreds.remaining_rotation ?? 0),
    bufferTotal: Number(bufCreds.total ?? 0),
    bufferOnPrimary: Number(bufCreds.on_primary ?? 0),
    bufferRemaining: Number(bufCreds.remaining_rotation ?? 0),
    totalRemainingRotation: Number(keyringRoot.total_remaining_rotation ?? 0),
  };

  const flags: AdminInstadmFlagRow[] = (flagsRes.data || []).map((row) => ({
    key: row.key,
    description: row.description,
    isEnabled: Boolean(row.is_enabled),
  }));

  const workspaces: AdminInstadmWorkspaceRow[] = ((wsListRes.data || []) as Array<
    Record<string, unknown>
  >).map((row) => ({
    id: String(row.id || ""),
    name: String(row.name || ""),
    slug: String(row.slug || ""),
    status: String(row.status || "active"),
    workspaceKind: String(row.workspace_kind || "personal"),
    instadmPaused: Boolean(row.instadm_paused),
    createdAt: String(row.created_at || ""),
  }));

  const connections: AdminInstadmConnectionRow[] = ((connectionsRes.data || []) as Array<
    Record<string, unknown>
  >).map((row) => ({
    id: String(row.id || ""),
    workspaceId: String(row.workspace_id || ""),
    igUsername: String(row.ig_username || ""),
    providerMode: String(row.provider_mode || "sandbox"),
    loginProduct: String(row.login_product || "sandbox"),
    status: String(row.status || "not_connected"),
    isPaused: Boolean(row.is_paused),
    tokenExpiresAt: typeof row.token_expires_at === "string" ? row.token_expires_at : null,
    tokenRefreshFailures: Number(row.token_refresh_failures ?? 0),
    lastErrorCode: typeof row.last_error_code === "string" ? row.last_error_code : null,
    lastErrorMessage: typeof row.last_error_message === "string" ? row.last_error_message : null,
    cooldownUntil: typeof row.cooldown_until === "string" ? row.cooldown_until : null,
    cooldownReason: typeof row.cooldown_reason === "string" ? row.cooldown_reason : null,
    disconnectedAt: typeof row.disconnected_at === "string" ? row.disconnected_at : null,
    updatedAt: String(row.updated_at || ""),
  }));

  const metaDeletions: AdminMetaDeletionRow[] = ((deletionsRes.data || []) as Array<
    Record<string, unknown>
  >).map((row) => ({
    id: String(row.id || ""),
    confirmationCode: String(row.confirmation_code || ""),
    status: String(row.status || "pending"),
    connectionsRevoked: Number(row.connections_revoked ?? 0),
    requestedAt: String(row.requested_at || ""),
    completedAt: typeof row.completed_at === "string" ? row.completed_at : null,
    summary: typeof row.summary === "string" ? row.summary : null,
  }));

  const recentAudit: AdminAuditEntryRow[] = ((auditRes.data || []) as Array<
    Record<string, unknown>
  >).map((row) => ({
    id: String(row.id || ""),
    actorUserId: typeof row.actor_user_id === "string" ? row.actor_user_id : null,
    actorRole: typeof row.actor_role === "string" ? row.actor_role : null,
    permissionUsed: typeof row.permission_used === "string" ? row.permission_used : null,
    action: String(row.action || ""),
    targetType: String(row.target_type || ""),
    targetId: typeof row.target_id === "string" ? row.target_id : null,
    reason: String(row.reason || ""),
    resultStatus: String(row.result_status || "unknown"),
    createdAt: String(row.created_at || ""),
  }));

  const controlFlags = asObj(queuePack.queueHealth.control_flags);
  const safety = deriveInstanceSafetyBadges({
    controlFlags,
    automationPausedByConstant: CREATOR_PILOT.automationPaused,
    workerHealthStatus: queuePack.healthAssessment.status,
  });

  return {
    observedAt: queuePack.healthAssessment.observedAt,
    safety,
    queueHealth: queuePack.queueHealth,
    healthAssessment: queuePack.healthAssessment,
    webhookTelemetry: queuePack.webhookTelemetry,
    outboundDiagnostics: queuePack.outboundDiagnostics,
    maintenance,
    keyring,
    flags,
    workspaceCounts: {
      total: Number(wsTotalRes.count ?? 0),
      instadmPaused: Number(wsPausedRes.count ?? 0),
      suspended: Number(wsSuspendedRes.count ?? 0),
    },
    workspaces,
    connectionSummary: summarizeAdminInstadmConnections(connections),
    connections,
    metaDeletionSummary: summarizeAdminMetaDeletions(metaDeletions),
    metaDeletions,
    recentAudit,
  };
}

export async function triggerAdminMaintenanceRun(
  actor: { userId: string; roleId: string },
  input: {
    taskKey: MaintenanceTaskKey;
    force: boolean;
    reason: string;
  }
): Promise<MaintenanceTaskExecutionResult> {
  const adminDb = createAdminClient();
  const result = await runMaintenanceTask(
    {
      taskKey: input.taskKey,
      triggerSource: "admin_manual",
      triggeredByUserId: actor.userId,
      force: input.force,
    },
    adminDb
  );

  await adminDb
    .from("admin_audit_logs")
    .insert({
      actor_user_id: actor.userId,
      actor_role: actor.roleId,
      permission_used: "automation.ops",
      action: "instadm.maintenance.trigger",
      target_type: "maintenance_task",
      target_id: input.taskKey,
      reason: input.reason,
      result_status: result.status === "failed" ? "failed" : result.claimed ? "success" : "conflict",
      after_summary: {
        claimed: result.claimed,
        claimCode: result.claimCode,
        runId: result.runId,
        status: result.status,
        failureClass: result.failureClass,
        itemsScanned: result.itemsScanned,
        itemsProcessed: result.itemsProcessed,
        itemsFailed: result.itemsFailed,
        force: input.force,
      } as Json,
    })
    .then(
      () => undefined,
      () => undefined
    );

  return result;
}
