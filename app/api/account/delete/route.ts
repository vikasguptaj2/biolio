import { NextRequest, NextResponse } from "next/server";
import {
  requireWorkspaceAccess,
  verifySameOrigin,
  handleRouteError,
  RouteAccessError,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

/**
 * DPDP RIGHT TO ERASURE / ACCOUNT DELETION (`POST /api/account/delete`)
 * Reference: SECURITY.md §10, ROUTES_AND_ACCESS.md §4
 *
 * Requirements:
 * 1. Requires workspace session with minRole 'owner'.
 * 2. Requires confirmation body matching the exact workspace handle (prevents accidental clicks).
 * 3. Enforces same-origin CSRF protection.
 * 4. Marks workspace status = 'closed_anonymized'.
 * 5. Purges private Instagram tokens and credentials.
 * 6. Records an audit event before anonymization.
 */
export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({ minRole: "owner", module: "none" });

    const body = await request.json().catch(() => ({}));
    const confirmSlug = String(body.confirmSlug || "").trim().toLowerCase();

    if (confirmSlug !== ctx.workspaceSlug.toLowerCase()) {
      throw new RouteAccessError(
        422,
        "CONFIRMATION_MISMATCH",
        `To confirm deletion, you must type your exact workspace handle: "${ctx.workspaceSlug}".`
      );
    }

    const db = createAdminClient();
    const nowIso = new Date().toISOString();
    const anonymizedEmail = `deleted-${ctx.userId}@deleted.biolio.invalid`;

    // 1. Mandatory DPDP erasure audit record before anonymizing workspace & user PII
    const { error: auditError } = await db.from("security_events").insert({
      event_type: "account.erasure_request",
      actor_user_id: ctx.userId,
      ip_hmac: "workspace_owner_action",
      endpoint: "/api/account/delete",
      severity: "medium",
      details: {
        workspace_id: ctx.workspaceId,
        actor_role: ctx.role,
        reason: "User requested permanent DPDP account erasure.",
      },
    });
    if (auditError) {
      throw new RouteAccessError(503, "ERASURE_UNAVAILABLE", "Account deletion audit record could not be written. Please retry shortly.");
    }

    // 2. Disconnect & purge Instagram credentials via encapsulated RPC
    const { data: conn, error: connLookupError } = await db
      .from("instagram_connections")
      .select("id")
      .eq("workspace_id", ctx.workspaceId)
      .maybeSingle();

    if (connLookupError) {
      throw new Error("Could not check workspace integrations before deletion.");
    }

    if (conn?.id) {
      const { error: credDeleteError } = await db.rpc("delete_instagram_credentials", {
        p_connection_id: conn.id,
      });
      if (credDeleteError) {
        throw new Error("Could not purge integration credentials during account deletion.");
      }

      const { error: connUpdateError } = await db
        .from("instagram_connections")
        .update({
          status: "disconnected",
          webhook_subscribed: false,
          is_paused: true,
          ig_username: "deleted",
          updated_at: nowIso,
        })
        .eq("id", conn.id);

      if (connUpdateError) {
        throw new Error("Could not disconnect Instagram integration during account deletion.");
      }
    }

    // 3. Immediately unpublish and anonymize public bio profile
    const { error: bioUpdateError } = await db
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
      .eq("workspace_id", ctx.workspaceId);

    if (bioUpdateError) {
      throw new Error("Could not unpublish and anonymize creator profile data.");
    }

    // 4. Mark workspace closed & anonymized
    const { error: wsUpdateError } = await db
      .from("workspaces")
      .update({
        status: "closed_anonymized",
        name: "[Deleted Workspace]",
        updated_at: nowIso,
      })
      .eq("id", ctx.workspaceId);

    if (wsUpdateError) {
      throw new Error("Could not close workspace.");
    }

    // 5. Anonymize creator profile and revoke authentication identity
    const { error: profileUpdateError } = await db
      .from("user_profiles")
      .update({
        account_status: "suspended",
        suspended_reason: "Account closed and erased by owner request.",
        full_name: "Deleted Creator",
        email: anonymizedEmail,
        avatar_url: null,
        updated_at: nowIso,
      })
      .eq("id", ctx.userId);

    if (profileUpdateError) {
      throw new Error("Could not anonymize user profile.");
    }

    const { error: authUpdateError } = await db.auth.admin.updateUserById(ctx.userId, {
      email: anonymizedEmail,
      ban_duration: "876000h",
      user_metadata: { deleted: true, full_name: "Deleted Creator" },
    });

    if (authUpdateError) {
      throw new Error("Could not disable closed creator login credentials.");
    }

    const supabase = await createClient();
    await supabase.auth.signOut().catch(() => undefined);

    return NextResponse.json(
      {
        ok: true,
        status: "deleted",
        message: "Your Biolio workspace, profile, and credentials have been closed and anonymized.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

