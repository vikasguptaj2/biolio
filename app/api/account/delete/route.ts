import { NextRequest, NextResponse } from "next/server";
import {
  executeAccountErasure,
  AccountErasureError,
} from "@/lib/server/account/erase";
import {
  claimAccountDeletionLeaseWithDb,
  completeAccountDeletionWithDb,
  releaseAccountDeletionLeaseWithDb,
  updateAccountDeletionProgressWithDb,
} from "@/lib/server/account/reconcile";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  verifySameOrigin,
  handleRouteError,
  resolveCreatorSessionContext,
  RouteAccessError,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * DPDP RIGHT TO ERASURE / ACCOUNT CLOSURE & ANONYMIZATION (`POST /api/account/delete`)
 * Reference: SECURITY.md §10, ROUTES_AND_ACCESS.md §4, S21
 *
 * Uses the unified creator session & workspace resolver while preserving
 * idempotent resumption of interrupted owner-initiated `processing` deletion rows.
 */
export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);

    const rawBody = await readBoundedText(request, 4_096);
    let parsedBody: Record<string, unknown> = {};
    if (rawBody.trim()) {
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid JSON");
        }
        parsedBody = parsed as Record<string, unknown>;
      } catch {
        throw new RouteAccessError(400, "INVALID_BODY", "Account deletion confirmation must be a JSON object.");
      }
    }

    const confirmSlug = typeof parsedBody.confirmSlug === "string"
      ? parsedBody.confirmSlug.trim().toLowerCase()
      : "";
    const requestedWorkspaceId = typeof parsedBody.workspaceId === "string"
      ? parsedBody.workspaceId.trim()
      : "";

    const ctx = await resolveCreatorSessionContext();

    if (ctx.authState === "service_unavailable") {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Sign-in could not be verified. Please try again.");
    }
    if (ctx.authState === "anonymous" || !ctx.user) {
      throw new RouteAccessError(401, "UNAUTHENTICATED", "Creator session required. Please sign in.");
    }
    if (ctx.authState === "unverified" || !ctx.user.email_confirmed_at) {
      throw new RouteAccessError(403, "EMAIL_UNVERIFIED", "Confirm your account email before closing this workspace.");
    }
    if (ctx.mfaRequired) {
      throw new RouteAccessError(403, "MFA_REQUIRED", "Complete two-factor verification before closing your account.");
    }
    if (ctx.authState === "inconsistent_state") {
      if (ctx.inconsistentReason === "WORKSPACE_AMBIGUOUS") {
        throw new RouteAccessError(409, "WORKSPACE_AMBIGUOUS", "Multiple active workspace memberships exist for this account.");
      }
      throw new RouteAccessError(
        409,
        ctx.inconsistentReason || "ACCOUNT_STATE_INCONSISTENT",
        "Account state cannot be resolved automatically. Contact support@biolio.site."
      );
    }

    const user = ctx.user;
    const requestedEntry = requestedWorkspaceId
      ? ctx.authorizedWorkspaces.find((entry) => entry.workspace.id === requestedWorkspaceId) || null
      : null;
    const ownerBioEntry =
      ctx.bioWorkspace && ctx.bioMembership?.role === "owner"
        ? { workspace: ctx.bioWorkspace, membership: ctx.bioMembership }
        : null;
    const firstOwnedEntry =
      ctx.authorizedWorkspaces.find((entry) => entry.membership.role === "owner") || null;

    const ws =
      requestedEntry?.workspace ||
      ownerBioEntry?.workspace ||
      ctx.resolvedWorkspace ||
      firstOwnedEntry?.workspace ||
      null;
    const membership =
      requestedEntry?.membership ||
      ownerBioEntry?.membership ||
      ctx.resolvedMembership ||
      firstOwnedEntry?.membership ||
      null;

    if (!ws || !membership) {
      throw new RouteAccessError(403, "WORKSPACE_REQUIRED", "No workspace found for this creator account.");
    }
    if (membership.role !== "owner") {
      throw new RouteAccessError(403, "FORBIDDEN", "This action requires 'owner' workspace permissions.");
    }

    const db = createAdminClient();
    const { data: latestRequest, error: requestLookupError } = await db
      .from("data_requests")
      .select("id, status, completion_summary")
      .eq("user_id", user.id)
      .eq("workspace_id", ws.id)
      .eq("request_type", "deletion")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (requestLookupError) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Workspace closure status could not be verified. Please retry shortly.");
    }

    const canResumeOwnerErasure =
      latestRequest?.status === "processing" || latestRequest?.status === "completed";

    if ((ctx.authState === "suspended" || ctx.authState === "workspace_unavailable") && !canResumeOwnerErasure) {
      throw new RouteAccessError(403, "ACCOUNT_SUSPENDED", "Your creator account or workspace is currently suspended or closed.");
    }

    const supabase = await createClient();

    const result = await executeAccountErasure(
      {
        async findLatestDeletionRequest() {
          return latestRequest || null;
        },
        async claimDeletionLease(entry) {
          return claimAccountDeletionLeaseWithDb(db, entry);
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
        async checkAccountClosureSafety(targetUserId, primaryWorkspaceId) {
          const { data: allMyMemberships, error: myErr } = await db
            .from("workspace_members")
            .select("workspace_id, role")
            .eq("user_id", targetUserId)
            .eq("status", "active");
          if (myErr) {
            throw new Error("Could not verify multi-workspace closure safety.");
          }
          const otherOwnedIds = (allMyMemberships || [])
            .filter((row) => row.role === "owner" && row.workspace_id !== primaryWorkspaceId)
            .map((row) => row.workspace_id);
          for (const otherWsId of otherOwnedIds) {
            const { data: activeMembers, error: memErr } = await db
              .from("workspace_members")
              .select("user_id, role")
              .eq("workspace_id", otherWsId)
              .eq("status", "active");
            if (memErr) {
              throw new Error("Could not inspect team workspace members before closure.");
            }
            const otherActive = (activeMembers || []).filter((m) => m.user_id !== targetUserId);
            const otherOwners = otherActive.filter((m) => m.role === "owner");
            if (otherActive.length > 0 && otherOwners.length === 0) {
              throw new AccountErasureError(
                409,
                "LAST_OWNER",
                "Transfer ownership or close your shared team workspace before closing your Biolio account."
              );
            }
          }
        },
        async cleanupSecondaryWorkspaces(targetUserId, primaryWorkspaceId, nowIso) {
          const { data: allMyMemberships, error: myErr } = await db
            .from("workspace_members")
            .select("workspace_id, role")
            .eq("user_id", targetUserId)
            .eq("status", "active");
          if (myErr) {
            throw new Error("Could not read secondary workspace memberships.");
          }
          for (const row of allMyMemberships || []) {
            if (row.workspace_id === primaryWorkspaceId) continue;
            const { data: activeMembers, error: memErr } = await db
              .from("workspace_members")
              .select("user_id")
              .eq("workspace_id", row.workspace_id)
              .eq("status", "active");
            if (memErr) {
              throw new Error("Could not check workspace members during account closure.");
            }
            const otherMembers = (activeMembers || []).filter((m) => m.user_id !== targetUserId);
            // Always leave shared workspaces intact for remaining teammates.
            if (otherMembers.length > 0) {
              const { error: removeErr } = await db
                .from("workspace_members")
                .update({ status: "removed", updated_at: nowIso })
                .eq("workspace_id", row.workspace_id)
                .eq("user_id", targetUserId);
              if (removeErr) {
                throw new Error("Could not detach secondary workspace membership.");
              }
              continue;
            }
            // Solo secondary workspace owned only by this user: atomic DB InstaDM cleanup + preserve OUTCOME_UNKNOWN, then close workspace.
            const { error: wsCleanupErr } = await db.rpc("instadm_cleanup_closed_workspace", {
              p_workspace_id: row.workspace_id,
              p_reason: "WORKSPACE_CLOSED",
            });
            if (wsCleanupErr) {
              throw new Error("Could not clean up secondary workspace automation resources.");
            }
            const { data: conns, error: connErr } = await db
              .from("instagram_connections")
              .select("id")
              .eq("workspace_id", row.workspace_id);
            if (connErr) {
              throw new Error("Could not inspect secondary Instagram connections.");
            }
            for (const c of conns || []) {
              await db.rpc("delete_instagram_credentials", { p_connection_id: c.id });
              await db
                .from("instagram_connections")
                .update({
                  status: "revoked",
                  webhook_subscribed: false,
                  is_paused: true,
                  cooldown_until: null,
                  cooldown_reason: null,
                  ig_username: "deleted",
                  profile_picture_url: null,
                  updated_at: nowIso,
                })
                .eq("id", c.id);
            }
            await db
              .from("automation_rules")
              .update({ is_enabled: false, status: "PAUSED", updated_at: nowIso })
              .eq("workspace_id", row.workspace_id);
            await db
              .from("instadm_rule_version_links")
              .update({ is_active: false })
              .eq("workspace_id", row.workspace_id);
            await db
              .from("instadm_deliveries")
              .update({
                status: "CANCELED",
                stage: "COMPLETED",
                last_error_code: "WORKSPACE_CLOSED",
                last_error_message: "Workspace closed by DPDP erasure request.",
                updated_at: nowIso,
              })
              .eq("workspace_id", row.workspace_id)
              .in("status", ["PLANNED", "QUEUED"]);
            await db
              .from("instadm_buffer_integrations")
              .delete()
              .eq("workspace_id", row.workspace_id);
            await db
              .from("workspaces")
              .update({
                status: "closed_anonymized",
                name: "[Deleted Workspace]",
                updated_at: nowIso,
              })
              .eq("id", row.workspace_id);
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
              cooldown_until: null,
              cooldown_reason: null,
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
          const { error: wsCleanupErr } = await db.rpc("instadm_cleanup_closed_workspace", {
            p_workspace_id: targetWorkspaceId,
            p_reason: "WORKSPACE_CLOSED",
          });
          if (wsCleanupErr) {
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
          await db
            .from("instadm_rule_version_links")
            .update({ is_active: false })
            .eq("workspace_id", targetWorkspaceId);
          await db
            .from("instadm_deliveries")
            .update({
              status: "CANCELED",
              stage: "COMPLETED",
              last_error_code: "WORKSPACE_CLOSED",
              last_error_message: "Workspace closed by DPDP erasure request.",
              updated_at: nowIso,
            })
            .eq("workspace_id", targetWorkspaceId)
            .in("status", ["PLANNED", "QUEUED"]);
          await db
            .from("instadm_buffer_integrations")
            .delete()
            .eq("workspace_id", targetWorkspaceId);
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
          const { error: signOutError } = await supabase.auth.signOut({ scope: "global" });
          if (signOutError) {
            console.warn("[account/delete] post-closure session signOut warning:", signOutError.message);
          }
        },
      },
      {
        userId: user.id,
        userEmail: user.email || "",
        workspaceId: ws.id,
        workspaceSlug: ws.slug,
        actorRole: "owner",
        confirmSlug,
      }
    );

    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof AccountErasureError) {
      return NextResponse.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    return handleRouteError(error);
  }
}
