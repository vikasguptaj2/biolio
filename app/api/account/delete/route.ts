import { NextRequest, NextResponse } from "next/server";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import {
  executeAccountErasure,
  AccountErasureError,
} from "@/lib/server/account/erase";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  verifySameOrigin,
  handleRouteError,
  RouteAccessError,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * DPDP RIGHT TO ERASURE / ACCOUNT CLOSURE & ANONYMIZATION (`POST /api/account/delete`)
 * Reference: SECURITY.md §10, ROUTES_AND_ACCESS.md §4, S21
 *
 * Idempotent, resumable closure workflow:
 * 1. Authenticates confirmed owner session (allows resuming an open `processing`
 *    owner-initiated `deletion` request in `data_requests` after transient failure).
 * 2. Requires same-origin CSRF check and explicit handle confirmation matching `workspaceSlug`.
 * 3. Records mandatory `security_events` audit entry + `data_requests` tracking row.
 * 4. Purges private Instagram credentials, revokes `instagram_connections` (`status = 'revoked'`),
 *    pauses `automation_rules`, unpublishes/anonymizes `bio_profiles`, closes `workspaces`
 *    (`status = 'closed_anonymized'`), anonymizes `user_profiles`, bans Supabase Auth user,
 *    and terminates the global session while preserving financial and audit records.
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

    const supabase = await createClient();
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser();

    if (authTemporarilyUnavailable(authErr)) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Sign-in could not be verified. Please try again.");
    }
    if (authErr || !user) {
      throw new RouteAccessError(401, "UNAUTHENTICATED", "Creator session required. Please sign in.");
    }
    if (!user.email_confirmed_at) {
      throw new RouteAccessError(403, "EMAIL_UNVERIFIED", "Confirm your account email before closing this workspace.");
    }

    const db = createAdminClient();

    const [{ data: profile, error: profileError }, { data: memberships, error: membershipError }] = await Promise.all([
      db.from("user_profiles").select("account_status").eq("id", user.id).maybeSingle(),
      db
        .from("workspace_members")
        .select("workspace_id, role, status")
        .eq("user_id", user.id)
        .eq("status", "active")
        .order("created_at", { ascending: true })
        .limit(2),
    ]);

    if (profileError || membershipError) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Account access could not be verified. Please retry shortly.");
    }
    if ((memberships?.length || 0) > 1) {
      throw new RouteAccessError(409, "WORKSPACE_AMBIGUOUS", "Multiple active workspace memberships exist for this account.");
    }

    let workspaceId = memberships?.[0]?.workspace_id;
    let role = memberships?.[0]?.role;

    if (!workspaceId) {
      const { data: ownedWorkspaces, error: ownershipError } = await db
        .from("workspaces")
        .select("id")
        .eq("owner_id", user.id)
        .order("created_at", { ascending: true })
        .limit(2);

      if (ownershipError) {
        throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Workspace ownership could not be verified. Please retry shortly.");
      }
      if ((ownedWorkspaces?.length || 0) > 1) {
        throw new RouteAccessError(409, "WORKSPACE_AMBIGUOUS", "Multiple owned workspaces exist for this account.");
      }
      if (ownedWorkspaces?.[0]?.id) {
        workspaceId = ownedWorkspaces[0].id;
        role = "owner";
      }
    }

    if (!workspaceId) {
      throw new RouteAccessError(403, "WORKSPACE_REQUIRED", "No workspace found for this creator account.");
    }
    if (role !== "owner") {
      throw new RouteAccessError(403, "FORBIDDEN", "This action requires 'owner' workspace permissions.");
    }

    const [{ data: ws, error: wsError }, { data: latestRequest, error: requestLookupError }] = await Promise.all([
      db.from("workspaces").select("id, slug, status").eq("id", workspaceId).maybeSingle(),
      db
        .from("data_requests")
        .select("id, status, completion_summary")
        .eq("user_id", user.id)
        .eq("workspace_id", workspaceId)
        .eq("request_type", "deletion")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    if (wsError || requestLookupError) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Workspace closure status could not be verified. Please retry shortly.");
    }
    if (!ws) {
      throw new RouteAccessError(403, "WORKSPACE_REQUIRED", "No workspace found for this creator account.");
    }

    const canResumeOwnerErasure =
      latestRequest?.status === "processing" || latestRequest?.status === "completed";

    if ((!profile || profile.account_status !== "active") && !canResumeOwnerErasure) {
      throw new RouteAccessError(403, "ACCOUNT_SUSPENDED", "Your creator account is not active.");
    }
    if (!["active", "past_due"].includes(ws.status) && !canResumeOwnerErasure) {
      throw new RouteAccessError(403, "ACCOUNT_SUSPENDED", "This workspace is currently suspended or closed.");
    }

    const result = await executeAccountErasure(
      {
        async findLatestDeletionRequest() {
          return latestRequest || null;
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
          await supabase.auth.signOut({ scope: "global" });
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
