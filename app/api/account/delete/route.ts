import { NextRequest, NextResponse } from "next/server";
import {
  executeAccountErasure,
  AccountErasureError,
} from "@/lib/server/account/erase";
import {
  claimAccountDeletionLeaseWithDb,
  releaseAccountDeletionLeaseWithDb,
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
    const ws = ctx.resolvedWorkspace;
    const membership = ctx.resolvedMembership;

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
        async updateDeletionRequestSummary(requestId, summary) {
          const { error } = await db
            .from("data_requests")
            .update({ completion_summary: summary })
            .eq("id", requestId);
          if (error) {
            throw new Error("Could not update deletion workflow progress.");
          }
        },
        async markDeletionRequestCompleted(requestId, requesterEmail, summary, nowIso) {
          const { error } = await db
            .from("data_requests")
            .update({
              status: "completed",
              completed_at: nowIso,
              requester_email: requesterEmail,
              completion_summary: summary,
            })
            .eq("id", requestId);
          if (error) {
            throw new Error("Could not finalize deletion tracking record.");
          }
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
        async findInstagramConnectionId(targetWorkspaceId) {
          const { data, error } = await db
            .from("instagram_connections")
            .select("id")
            .eq("workspace_id", targetWorkspaceId)
            .maybeSingle();
          if (error) {
            throw new Error("Could not inspect Instagram connection.");
          }
          return data?.id || null;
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
          const { error } = await db
            .from("automation_rules")
            .update({
              is_enabled: false,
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
