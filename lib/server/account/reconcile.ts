import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  AccountErasureError,
  resumeStalledDeletionRequest,
  type AccountErasureDeps,
  type ClaimDeletionLeaseResult,
  type DeletionRequestRecord,
} from "@/lib/server/account/erase";

export interface DeletionReconciliationSummary {
  scanned: number;
  completed: number;
  skipped: number;
  errors: number;
}

const VALID_LEASE_OUTCOMES = new Set(["claimed", "in_progress", "completed", "legal_hold"]);

export async function claimAccountDeletionLeaseWithDb(
  db: ReturnType<typeof createAdminClient>,
  input: {
    userId: string;
    workspaceId: string;
    requesterEmail: string;
    leaseOwner: string;
    leaseSeconds?: number;
  }
): Promise<ClaimDeletionLeaseResult> {
  const { data, error } = await db.rpc("claim_or_create_account_deletion", {
    p_user_id: input.userId,
    p_workspace_id: input.workspaceId,
    p_requester_email: input.requesterEmail,
    p_lease_owner: input.leaseOwner,
    p_lease_seconds: input.leaseSeconds ?? 60,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Could not acquire account deletion workflow lease.");
  }

  const raw = data as Record<string, unknown>;
  const outcome = typeof raw.outcome === "string" && VALID_LEASE_OUTCOMES.has(raw.outcome)
    ? (raw.outcome as ClaimDeletionLeaseResult["outcome"])
    : null;
  const requestId = typeof raw.requestId === "string" ? raw.requestId : null;
  const completionSummary =
    typeof raw.completionSummary === "string" ? raw.completionSummary : null;

  if (!outcome || !requestId) {
    throw new Error("Invalid account deletion workflow lease response.");
  }

  return { outcome, requestId, completionSummary };
}

export async function releaseAccountDeletionLeaseWithDb(
  db: ReturnType<typeof createAdminClient>,
  requestId: string,
  leaseOwner: string
): Promise<void> {
  await db.rpc("release_account_deletion_lease", {
    p_request_id: requestId,
    p_lease_owner: leaseOwner,
  });
}

const LEASE_CONFLICT_REASONS = new Set([
  "lease_stolen",
  "lease_expired",
  "already_completed",
  "completed",
]);

export async function updateAccountDeletionProgressWithDb(
  db: ReturnType<typeof createAdminClient>,
  requestId: string,
  summary: string,
  leaseOwner?: string
): Promise<void> {
  if (!leaseOwner) {
    const { error } = await db
      .from("data_requests")
      .update({ completion_summary: summary })
      .eq("id", requestId)
      .eq("status", "processing");
    if (error) {
      throw new Error("Could not update deletion workflow progress.");
    }
    return;
  }

  const { data, error } = await db.rpc("update_account_deletion_progress", {
    p_request_id: requestId,
    p_lease_owner: leaseOwner,
    p_summary: summary,
    p_lease_seconds: 60,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Could not update deletion workflow progress.");
  }

  const raw = data as Record<string, unknown>;
  if (raw.ok === true) return;
  const reason = typeof raw.reason === "string" ? raw.reason : "unknown";
  if (LEASE_CONFLICT_REASONS.has(reason)) {
    throw new AccountErasureError(
      409,
      "DELETION_LEASE_LOST",
      "Account closure lease expired or is already finalized by another worker."
    );
  }
  throw new Error("Could not update deletion workflow progress.");
}

export async function completeAccountDeletionWithDb(
  db: ReturnType<typeof createAdminClient>,
  requestId: string,
  requesterEmail: string,
  summary: string,
  nowIso: string,
  leaseOwner?: string
): Promise<void> {
  if (!leaseOwner) {
    const { error } = await db
      .from("data_requests")
      .update({
        status: "completed",
        completed_at: nowIso,
        requester_email: requesterEmail,
        completion_summary: summary,
      })
      .eq("id", requestId)
      .eq("status", "processing");
    if (error) {
      throw new Error("Could not finalize deletion tracking record.");
    }
    return;
  }

  const { data, error } = await db.rpc("complete_account_deletion", {
    p_request_id: requestId,
    p_lease_owner: leaseOwner,
    p_requester_email: requesterEmail,
    p_summary: summary,
    p_completed_at: nowIso,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("Could not finalize deletion tracking record.");
  }

  const raw = data as Record<string, unknown>;
  if (raw.ok === true) return;
  const reason = typeof raw.reason === "string" ? raw.reason : "unknown";
  if (LEASE_CONFLICT_REASONS.has(reason)) {
    throw new AccountErasureError(
      409,
      "DELETION_LEASE_LOST",
      "Account closure lease expired or is already finalized by another worker."
    );
  }
  throw new Error("Could not finalize deletion tracking record.");
}

export function createAdminErasureDeps(
  db: ReturnType<typeof createAdminClient>,
  signOutCurrentSession?: () => Promise<void>,
  latestRecord?: DeletionRequestRecord | null
): AccountErasureDeps {
  return {
    async findLatestDeletionRequest() {
      return latestRecord ?? null;
    },
    async claimDeletionLease(input) {
      return claimAccountDeletionLeaseWithDb(db, input);
    },
    async releaseDeletionLease(requestId, leaseOwner) {
      await releaseAccountDeletionLeaseWithDb(db, requestId, leaseOwner);
    },
    async createProcessingDeletionRequest(entry) {
      const { data, error } = await db
        .from("data_requests")
        .insert({
          user_id: entry.userId,
          workspace_id: entry.workspaceId,
          requester_email: entry.requesterEmail,
          request_type: "deletion",
          status: "processing",
          completion_summary: entry.summary,
        })
        .select("id")
        .single();
      if (error || !data?.id) {
        throw new Error("Could not create data deletion tracking record.");
      }
      return data.id;
    },
    async updateDeletionRequestSummary(requestId, summary, leaseOwner) {
      await updateAccountDeletionProgressWithDb(db, requestId, summary, leaseOwner);
    },
    async markDeletionRequestCompleted(requestId, requesterEmail, summary, nowIso, leaseOwner) {
      await completeAccountDeletionWithDb(
        db,
        requestId,
        requesterEmail,
        summary,
        nowIso,
        leaseOwner
      );
    },
    async insertErasureAuditEvent(entry) {
      const { error } = await db.from("security_events").insert({
        event_type: "account.erasure_request",
        actor_user_id: entry.userId,
        ip_hmac: "workspace_owner_action",
        endpoint: "/api/account/delete",
        severity: "medium",
        details: {
          workspace_id: entry.workspaceId,
          actor_role: entry.actorRole,
          data_request_id: entry.dataRequestId,
          reason: "User requested permanent DPDP account closure and anonymization.",
        },
      });
      if (error) {
        throw new Error("Could not write security audit event.");
      }
    },
    async findInstagramConnectionIds(targetWorkspaceId) {
      const { data, error } = await db
        .from("instagram_connections")
        .select("id")
        .eq("workspace_id", targetWorkspaceId);
      if (error) {
        throw new Error("Could not inspect Instagram connections.");
      }
      return (data || []).map((row) => row.id);
    },
    async findInstagramConnectionId(targetWorkspaceId) {
      const { data, error } = await db
        .from("instagram_connections")
        .select("id")
        .eq("workspace_id", targetWorkspaceId)
        .limit(1);
      if (error) {
        throw new Error("Could not inspect Instagram connection.");
      }
      return data?.[0]?.id || null;
    },
    async deleteInstagramCredentials(connectionId) {
      const { error } = await db.rpc("delete_instagram_credentials", {
        p_connection_id: connectionId,
      });
      if (error) {
        throw new Error("Could not purge Instagram credentials.");
      }
    },
    async revokeInstagramConnection(connectionId, nowIso) {
      const { error } = await db
        .from("instagram_connections")
        .update({
          status: "revoked",
          webhook_subscribed: false,
          is_paused: true,
          ig_username: "deleted",
          profile_picture_url: null,
          updated_at: nowIso,
        })
        .eq("id", connectionId);
      if (error) {
        throw new Error("Could not revoke Instagram connection record.");
      }
    },
    async disableAutomationRules(targetWorkspaceId, nowIso) {
      const { error: cleanupErr } = await db.rpc("instadm_cleanup_closed_workspace", {
        p_workspace_id: targetWorkspaceId,
        p_reason: "WORKSPACE_CLOSED",
      });
      if (cleanupErr) {
        throw new Error("Could not finalize InstaDM workspace closure cleanup.");
      }
      const { error } = await db
        .from("automation_rules")
        .update({
          is_enabled: false,
          status: "PAUSED",
          updated_at: nowIso,
        })
        .eq("workspace_id", targetWorkspaceId);
      if (error) {
        throw new Error("Could not pause workspace automation rules.");
      }
    },
    async unpublishAndAnonymizeBioProfile(targetWorkspaceId, nowIso) {
      const { error } = await db
        .from("bio_profiles")
        .update({
          is_published: false,
          current_published_version_id: null,
          display_name: "Deleted Creator",
          tagline: null,
          short_bio: null,
          about_story: null,
          location: null,
          avatar_media_id: null,
          cover_media_id: null,
          theme_config: {},
          creator_metrics: [],
          seo_title: null,
          seo_description: null,
          allow_indexing: false,
          updated_at: nowIso,
        })
        .eq("workspace_id", targetWorkspaceId);
      if (error) {
        throw new Error("Could not unpublish and anonymize creator profile data.");
      }
    },
    async closeAndAnonymizeWorkspace(targetWorkspaceId, nowIso) {
      const { error } = await db
        .from("workspaces")
        .update({
          status: "closed_anonymized",
          name: "[Deleted Workspace]",
          updated_at: nowIso,
        })
        .eq("id", targetWorkspaceId);
      if (error) {
        throw new Error("Could not close workspace.");
      }
    },
    async anonymizeUserProfile(targetUserId, anonymizedEmail, nowIso) {
      const { error } = await db
        .from("user_profiles")
        .update({
          account_status: "suspended",
          suspended_reason: "Account closed and erased by owner request.",
          full_name: "Deleted Creator",
          email: anonymizedEmail,
          avatar_url: null,
          updated_at: nowIso,
        })
        .eq("id", targetUserId);
      if (error) {
        throw new Error("Could not anonymize user profile.");
      }
    },
    async disableAuthIdentity(targetUserId, anonymizedEmail) {
      const { error } = await db.auth.admin.updateUserById(targetUserId, {
        email: anonymizedEmail,
        ban_duration: "876000h",
        user_metadata: { deleted: true, full_name: "Deleted Creator" },
      });
      if (error) {
        throw new Error("Could not disable closed creator login credentials.");
      }
    },
    async signOutGlobal() {
      if (signOutCurrentSession) {
        await signOutCurrentSession();
      }
    },
  };
}

/**
 * Finishes stalled `processing` DPDP deletion requests whose owner already passed
 * irreversible closure steps (including cases where Auth login was already disabled
 * right before finalizing `data_requests.status = 'completed'`).
 */
export async function reconcileStalledAccountDeletions(
  db: ReturnType<typeof createAdminClient>,
  options?: { nowMs?: number; staleAfterMs?: number; limit?: number }
): Promise<DeletionReconciliationSummary> {
  const nowMs = options?.nowMs ?? Date.now();
  const staleAfterMs = options?.staleAfterMs ?? 5 * 60 * 1000;
  const limit = options?.limit ?? 25;
  const staleBeforeIso = new Date(nowMs - staleAfterMs).toISOString();

  const { data: rows, error } = await db
    .from("data_requests")
    .select("id, user_id, workspace_id, requester_email, status, completion_summary, created_at")
    .eq("request_type", "deletion")
    .eq("status", "processing")
    .like("completion_summary", "biolio_erasure_state:%")
    .lte("created_at", staleBeforeIso)
    .order("created_at", { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error("Could not scan stalled account deletion requests.");
  }

  let completed = 0;
  let skipped = 0;
  let errors = 0;

  for (const row of rows || []) {
    if (!row.user_id || !row.workspace_id) {
      skipped += 1;
      continue;
    }

    try {
      const deps = createAdminErasureDeps(db, undefined, {
        id: row.id,
        status: row.status,
        completion_summary: row.completion_summary,
      });
      const result = await resumeStalledDeletionRequest(deps, {
        requestId: row.id,
        userId: row.user_id,
        userEmail: row.requester_email || "",
        workspaceId: row.workspace_id,
        existingStatus: row.status,
        existingSummary: row.completion_summary,
        nowIso: new Date(nowMs).toISOString(),
      });
      if (result) completed += 1;
      else skipped += 1;
    } catch {
      errors += 1;
    }
  }

  return {
    scanned: rows?.length || 0,
    completed,
    skipped,
    errors,
  };
}
