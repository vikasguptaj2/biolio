import "server-only";
import os from "node:os";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { parseConfiguredEnvMode } from "@/lib/instadm/policy-core";
import { reconcileStalledAccountDeletions } from "@/lib/server/account/reconcile";
import { refreshExpiringInstagramTokens } from "@/lib/server/instadm/accounts/service";
import {
  resolveArmedBufferAutomations,
  rotateBufferEncryptionKeys,
} from "@/lib/server/instadm/buffer/service";
import { inspectCredentialKeyRingHealth } from "@/lib/server/instadm/security/credentials";
import { resolvePendingNextPostScopes } from "@/lib/server/instadm/engine/scope-resolver";
import { reconcileInterruptedMfaRecoveries } from "@/lib/server/instadm/mfa-reconcile";
import { reclaimExpiredWorkerLeasesRpc } from "@/lib/server/instadm/queue/repository";
import {
  cloudinaryAssetPublicId,
  destroyCloudinaryAuthenticatedAsset,
  getCloudinaryConfig,
} from "@/lib/server/media/cloudinary";
import {
  MEDIA_PURGE_BATCH_LIMIT,
  MEDIA_PURGE_CONCURRENCY,
  MEDIA_PURGE_DEADLINE_MS,
  purgeExpiredUploadIntentsBatch,
} from "@/lib/server/media/purge";
import { loadWebhookIngressFlags } from "@/lib/server/instadm/webhooks/ingestion";
import { evaluateOutboundDispatchPolicy } from "@/lib/server/instadm/webhooks/policy";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  runMaintenanceSuiteCore,
  runMaintenanceTaskCore,
  type MaintenanceOrchestratorDeps,
} from "./core";
import {
  claimMaintenanceTaskRpc,
  cleanupExpiredAuthAndInvitesRpc,
  completeMaintenanceTaskRpc,
  reclaimExpiredMaintenanceLeasesRpc,
  reconcileMetaDataDeletionRequestsRpc,
  renewMaintenanceLeaseRpc,
  runPrivacyRetentionCleanupRpc,
} from "./repository";
import type {
  MaintenanceSuiteResult,
  MaintenanceTaskExecutionResult,
  MaintenanceTaskHandler,
  MaintenanceTaskKey,
  MaintenanceTriggerSource,
} from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export function buildMaintenanceWorkerId(prefix = "instadm-maint"): string {
  const host = os.hostname().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "node";
  return `${prefix}-${host}-${process.pid}`.slice(0, 80);
}

async function resolveAllowedAutomationModes(
  db: AdminDbClient
): Promise<{ allowedModes: ("sandbox" | "live")[]; liveAllowed: boolean }> {
  const nodeEnv = (process.env.NODE_ENV || "development").trim().toLowerCase();
  const configuredEnv = parseConfiguredEnvMode(process.env.INSTADM_MODE, nodeEnv);
  const flagsRes = await loadWebhookIngressFlags(db);
  const liveEnabledEnv =
    (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true";
  const instadmModeRaw = (process.env.INSTADM_MODE || "").trim().toLowerCase();

  const allowedModes: ("sandbox" | "live")[] = [];
  if (configuredEnv.valid && configuredEnv.mode === "SANDBOX" && nodeEnv !== "production") {
    const sbxPolicy = evaluateOutboundDispatchPolicy({
      flagsLoaded: flagsRes.flagsLoaded,
      flags: flagsRes.flags,
      nodeEnv,
      automationPaused: CREATOR_PILOT.automationPaused,
      instadmModeRaw,
      liveAutomationEnabled: liveEnabledEnv,
      targetMode: "sandbox",
    });
    if (sbxPolicy.allowed) allowedModes.push("sandbox");
  }

  let liveAllowed = false;
  if (configuredEnv.valid && configuredEnv.mode === "LIVE") {
    const livePolicy = evaluateOutboundDispatchPolicy({
      flagsLoaded: flagsRes.flagsLoaded,
      flags: flagsRes.flags,
      nodeEnv,
      automationPaused: CREATOR_PILOT.automationPaused,
      instadmModeRaw,
      liveAutomationEnabled: liveEnabledEnv,
      targetMode: "live",
    });
    if (livePolicy.allowed) {
      allowedModes.push("live");
      liveAllowed = true;
    }
  }

  return { allowedModes, liveAllowed };
}

export function buildDefaultMaintenanceHandlers(
  db: AdminDbClient = createAdminClient()
): Record<MaintenanceTaskKey, MaintenanceTaskHandler> {
  return {
    async instagram_token_refresh() {
      if (CREATOR_PILOT.automationPaused) {
        return {
          status: "paused",
          failureClass: "paused_by_policy",
          errorCode: "FEATURE_PAUSED",
          errorSummary: "Live Instagram token refresh is paused during Creator Pilot.",
          metrics: { scanned: 0, refreshed: 0, status: "paused_by_pilot" },
        };
      }

      const { data: flags, error: flagsErr } = await db
        .from("feature_flags")
        .select("key, is_enabled")
        .in("key", ["killswitch.instadm_global", "killswitch.automation_dispatch"]);
      if (flagsErr) {
        return {
          status: "failed",
          failureClass: "transient",
          errorCode: "FLAGS_UNAVAILABLE",
          errorSummary: "Feature flags could not be loaded before token refresh.",
          metrics: { scanned: 0, refreshed: 0 },
        };
      }
      if ((flags || []).some((f) => Boolean(f.is_enabled))) {
        return {
          status: "paused",
          failureClass: "paused_by_policy",
          errorCode: "PAUSED_BY_KILLSWITCH",
          errorSummary: "Instagram token refresh paused by admin killswitch.",
          metrics: { scanned: 0, refreshed: 0, status: "paused_by_killswitch" },
        };
      }

      const summary = await refreshExpiringInstagramTokens({
        includeSandbox: false,
        limit: 50,
      });
      const failedCount = summary.failed + summary.conflicts;
      return {
        status:
          failedCount > 0
            ? summary.refreshed > 0 || summary.reencrypted > 0
              ? "partial_failure"
              : "failed"
            : "succeeded",
        failureClass: failedCount > 0 ? "partial" : null,
        itemsScanned: summary.scanned,
        itemsProcessed: summary.refreshed + summary.reencrypted + summary.expired,
        itemsFailed: failedCount,
        metrics: { ...summary },
      };
    },

    async credential_encryption_rotation() {
      const keyring = inspectCredentialKeyRingHealth();
      if (!keyring.configured || !keyring.primaryKeyId) {
        return {
          status: "skipped",
          failureClass: "config_unavailable",
          errorCode: "ENCRYPTION_KEY_NOT_CONFIGURED",
          errorSummary: "Primary credential encryption key is not configured.",
          metrics: { reencrypted: 0, scanned: 0 },
        };
      }

      // Strictly re-encrypt under primary key without outbound Meta refresh calls.
      const [igSummary, bufferSummary] = await Promise.all([
        refreshExpiringInstagramTokens({
          includeSandbox: true,
          rotationOnly: true,
          limit: 50,
        }),
        rotateBufferEncryptionKeys({ limit: 50 }),
      ]);

      const totalScanned = igSummary.scanned + bufferSummary.scanned;
      const totalReencrypted = igSummary.reencrypted + bufferSummary.reencrypted;
      const failedCount =
        igSummary.failed +
        igSummary.conflicts +
        bufferSummary.failed +
        bufferSummary.conflicts;

      return {
        status:
          failedCount > 0
            ? totalReencrypted > 0
              ? "partial_failure"
              : "failed"
            : "succeeded",
        failureClass: failedCount > 0 ? "partial" : null,
        itemsScanned: totalScanned,
        itemsProcessed: totalReencrypted,
        itemsFailed: failedCount,
        metrics: {
          primaryKeyId: keyring.primaryKeyId,
          previousKeysConfigured: keyring.previousKeyIds.length,
          instagram: igSummary,
          buffer: bufferSummary,
        },
      };
    },

    async worker_lease_recovery() {
      const [queueRes, maintRes] = await Promise.all([
        reclaimExpiredWorkerLeasesRpc(db),
        reclaimExpiredMaintenanceLeasesRpc(db),
      ]);
      const reclaimedTotal =
        queueRes.reclaimedInbound + queueRes.reclaimedOutbound + maintRes.reclaimedTasks;
      return {
        status: queueRes.ok && maintRes.ok ? "succeeded" : "partial_failure",
        failureClass: queueRes.ok && maintRes.ok ? null : "partial",
        itemsScanned: reclaimedTotal,
        itemsProcessed: reclaimedTotal,
        itemsFailed: 0,
        metrics: {
          ...queueRes,
          reclaimedMaintenanceTasks: maintRes.reclaimedTasks,
        },
      };
    },

    async next_post_scope_reconciliation() {
      const { allowedModes } = await resolveAllowedAutomationModes(db);
      if (allowedModes.length === 0) {
        return {
          status: "skipped",
          failureClass: "paused_by_policy",
          errorCode: "NO_ALLOWED_MODES",
          errorSummary: "No operating mode permits NEXT_POST scope reconciliation.",
          metrics: { checkedRules: 0, checkedChannels: 0, boundCount: 0, errors: 0, allowedModes },
        };
      }
      const summary = await resolvePendingNextPostScopes({ allowedModes });
      return {
        status:
          summary.errors > 0
            ? summary.boundCount > 0
              ? "partial_failure"
              : "failed"
            : "succeeded",
        failureClass: summary.errors > 0 ? "partial" : null,
        itemsScanned: summary.checkedRules,
        itemsProcessed: summary.boundCount,
        itemsFailed: summary.errors,
        metrics: { ...summary, allowedModes },
      };
    },

    async buffer_post_reconciliation() {
      const { allowedModes } = await resolveAllowedAutomationModes(db);
      if (allowedModes.length === 0) {
        return {
          status: "skipped",
          failureClass: "paused_by_policy",
          errorCode: "NO_ALLOWED_MODES",
          errorSummary: "No operating mode permits Buffer post reconciliation.",
          metrics: {
            checkedRules: 0,
            boundCount: 0,
            rateLimited: false,
            errors: 0,
            allowedModes,
          },
        };
      }
      const summary = await resolveArmedBufferAutomations({ allowedModes });
      return {
        status: summary.rateLimited
          ? "partial_failure"
          : summary.errors > 0
            ? summary.boundCount > 0
              ? "partial_failure"
              : "failed"
            : "succeeded",
        failureClass: summary.rateLimited
          ? "rate_limited"
          : summary.errors > 0
            ? "partial"
            : null,
        itemsScanned: summary.checkedRules,
        itemsProcessed: summary.boundCount,
        itemsFailed: summary.errors,
        metrics: { ...summary, allowedModes },
      };
    },

    async account_deletion_reconciliation() {
      const summary = await reconcileStalledAccountDeletions(db);
      return {
        status:
          summary.errors > 0
            ? summary.completed > 0
              ? "partial_failure"
              : "failed"
            : "succeeded",
        failureClass: summary.errors > 0 ? "partial" : null,
        itemsScanned: summary.scanned,
        itemsProcessed: summary.completed,
        itemsFailed: summary.errors,
        metrics: { ...summary },
      };
    },

    async meta_data_deletion_reconciliation() {
      const summary = await reconcileMetaDataDeletionRequestsRpc(100, db);
      return {
        status: summary.ok ? "succeeded" : "failed",
        failureClass: summary.ok ? null : "transient",
        itemsScanned: summary.requestsScanned,
        itemsProcessed: summary.requestsCompleted + summary.orphanedCredentialsPurged,
        itemsFailed: 0,
        metrics: { ...summary },
      };
    },

    async mfa_recovery_reconciliation() {
      const summary = await reconcileInterruptedMfaRecoveries(db);
      return {
        status:
          summary.errors > 0
            ? summary.finalizedDisabled + summary.clearedExpiredLocks > 0
              ? "partial_failure"
              : "failed"
            : "succeeded",
        failureClass: summary.errors > 0 ? "partial" : null,
        itemsScanned: summary.scanned,
        itemsProcessed: summary.finalizedDisabled + summary.clearedExpiredLocks,
        itemsFailed: summary.errors,
        metrics: { ...summary },
      };
    },

    async expired_invite_oauth_cleanup() {
      const summary = await cleanupExpiredAuthAndInvitesRpc(
        { batchLimit: 500, runRetentionDays: 30 },
        db
      );
      const totalDeleted =
        summary.deletedOauthNonces +
        summary.deletedMfaUsedCodes +
        summary.deletedInvitations +
        summary.deletedMaintenanceRuns;
      return {
        status: summary.ok ? "succeeded" : "failed",
        itemsScanned: totalDeleted,
        itemsProcessed: totalDeleted,
        itemsFailed: 0,
        metrics: { ...summary },
      };
    },

    async privacy_retention_cleanup() {
      const summary = await runPrivacyRetentionCleanupRpc(500, db);
      const { data: notifRaw, error: notifErr } = await db.rpc(
        "instadm_purge_old_notification_deliveries",
        { p_retention_days: 90, p_batch_limit: 500 }
      );
      const notifRow =
        notifRaw && typeof notifRaw === "object" && !Array.isArray(notifRaw)
          ? (notifRaw as Record<string, unknown>)
          : {};
      const deletedNotificationDeliveries = Number(
        notifRow.deleted_deliveries ?? 0
      );
      const deletedClosedNotificationPreferences = Number(
        notifRow.deleted_closed_preferences ?? 0
      );
      const notifFailed = Boolean(notifErr || notifRow.ok === false);
      const totalProcessed =
        summary.deletedInboundEvents +
        summary.deletedRateWindows +
        summary.deletedCompletedOutboundJobs +
        summary.deletedCompletedInboundJobs +
        summary.anonymizedClosedContacts +
        deletedNotificationDeliveries +
        deletedClosedNotificationPreferences;
      return {
        status: !summary.ok
          ? "failed"
          : notifFailed
            ? "partial_failure"
            : "succeeded",
        failureClass: !summary.ok
          ? "transient"
          : notifFailed
            ? "partial"
            : null,
        itemsScanned: totalProcessed,
        itemsProcessed: totalProcessed,
        itemsFailed: notifFailed ? 1 : 0,
        metrics: {
          ...summary,
          purged_instadm_inbound_events: summary.deletedInboundEvents,
          deletedNotificationDeliveries,
          deletedClosedNotificationPreferences,
        },
      };
    },

    async abandoned_instadm_asset_cleanup(context) {
      const cfg = getCloudinaryConfig();
      if (!cfg) {
        return {
          status: "skipped",
          failureClass: "config_unavailable",
          errorCode: "CLOUDINARY_NOT_CONFIGURED",
          errorSummary: "Cloudinary credentials are not configured; skipped abandoned InstaDM asset cleanup.",
          metrics: { deleted: 0, claimedCount: 0 },
        };
      }

      const cutoffIso = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
      const deadlineMs =
        context.deadlineMs ?? Date.now() + MEDIA_PURGE_DEADLINE_MS;

      const summary = await purgeExpiredUploadIntentsBatch(
        {
          async claimStaleIntents(cutoff, limit) {
            const { data, error } = await db.rpc(
              "instadm_claim_stale_media_upload_intents",
              {
                p_older_than: cutoff,
                p_limit: limit,
              }
            );
            if (error) {
              throw new Error(`CLAIM_STALE_INSTADM_INTENTS_FAILED: ${error.message}`);
            }
            return (data || []) as Array<{
              id: string;
              workspace_id: string;
              purpose: string;
              has_media_asset: boolean;
            }>;
          },
          buildPublicId(intent) {
            return cloudinaryAssetPublicId(
              intent.workspace_id,
              intent.purpose,
              intent.id
            );
          },
          destroyProviderAsset(publicId, itemDeadlineMs) {
            return destroyCloudinaryAuthenticatedAsset(publicId, {
              deadlineMs: itemDeadlineMs,
            });
          },
          async deleteProcessedIntents(intentIds) {
            const { data, error } = await db.rpc(
              "instadm_delete_media_upload_intents",
              { p_ids: intentIds }
            );
            if (error) {
              throw new Error(`DELETE_INSTADM_INTENTS_FAILED: ${error.message}`);
            }
            return Number(data ?? 0);
          },
          async releaseFailedIntents(intentIds) {
            const { error } = await db.rpc(
              "instadm_release_failed_media_upload_intents",
              { p_ids: intentIds }
            );
            if (error) {
              throw new Error(`RELEASE_INSTADM_INTENTS_FAILED: ${error.message}`);
            }
          },
        },
        cutoffIso,
        MEDIA_PURGE_BATCH_LIMIT,
        MEDIA_PURGE_CONCURRENCY,
        deadlineMs
      );

      const cleaned = summary.cleanedAbandonedUploadAssets ?? 0;
      const failedCount = summary.preservedFailedReservations;
      return {
        status: summary.ok ? "succeeded" : failedCount > 0 ? "partial_failure" : "failed",
        failureClass: summary.ok ? null : "partial",
        errorCode: summary.ok ? null : "INSTADM_MEDIA_CLEANUP_PARTIAL",
        errorSummary: summary.ok
          ? null
          : summary.providerFailureReasons[0] || "Some abandoned InstaDM upload intents failed cleanup.",
        itemsScanned: summary.claimedCount,
        itemsProcessed: cleaned,
        itemsFailed: failedCount,
        metrics: { ...summary },
      };
    },
  };
}

function createRpcDeps(db: AdminDbClient): MaintenanceOrchestratorDeps {
  return {
    claimTask: (params) => claimMaintenanceTaskRpc(params, db),
    renewLease: (params) => renewMaintenanceLeaseRpc(params, db),
    completeTask: (payload) => completeMaintenanceTaskRpc(payload, db),
  };
}

export async function runMaintenanceTask(
  params: {
    taskKey: MaintenanceTaskKey;
    workerId?: string;
    triggerSource: MaintenanceTriggerSource;
    triggeredByUserId?: string | null;
    force?: boolean;
    deadlineMs?: number | null;
  },
  db: AdminDbClient = createAdminClient()
): Promise<MaintenanceTaskExecutionResult> {
  const handlers = buildDefaultMaintenanceHandlers(db);
  return runMaintenanceTaskCore(
    {
      taskKey: params.taskKey,
      workerId: params.workerId ?? buildMaintenanceWorkerId(),
      triggerSource: params.triggerSource,
      triggeredByUserId: params.triggeredByUserId,
      force: params.force,
      deadlineMs: params.deadlineMs,
      handler: handlers[params.taskKey],
    },
    createRpcDeps(db)
  );
}

export async function runMaintenanceSuite(
  params: {
    taskKeys: readonly MaintenanceTaskKey[];
    workerId?: string;
    triggerSource: MaintenanceTriggerSource;
    triggeredByUserId?: string | null;
    force?: boolean;
    budgetMs?: number;
  },
  db: AdminDbClient = createAdminClient()
): Promise<MaintenanceSuiteResult> {
  const handlers = buildDefaultMaintenanceHandlers(db);
  return runMaintenanceSuiteCore(
    {
      taskKeys: params.taskKeys,
      workerId: params.workerId ?? buildMaintenanceWorkerId(),
      triggerSource: params.triggerSource,
      triggeredByUserId: params.triggeredByUserId,
      force: params.force,
      budgetMs: params.budgetMs,
      handlers,
    },
    createRpcDeps(db)
  );
}
