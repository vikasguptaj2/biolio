import { NextRequest, NextResponse } from "next/server";
import {
  requireWorkspaceAccess,
  verifySameOrigin,
  handleRouteError,
  RouteAccessError,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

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
    const ctx = await requireWorkspaceAccess({ minRole: "owner" });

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

    // 1. Audit log the deletion before anonymization in security_events (P2-06)
    try {
      await db.from("security_events").insert({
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
    } catch {
      // Non-fatal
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
    }

    // 3. Mark workspace closed & anonymized
    const { error: wsUpdateError } = await db
      .from("workspaces")
      .update({
        status: "closed_anonymized",
        name: "[Deleted Workspace]",
        updated_at: new Date().toISOString(),
      })
      .eq("id", ctx.workspaceId);

    if (wsUpdateError) {
      throw new Error("Could not close workspace.");
    }

    // 4. Update user account status
    const { error: profileUpdateError } = await db
      .from("user_profiles")
      .update({
        account_status: "suspended",
        suspended_reason: "Account closed and erased by owner request.",
        full_name: "Deleted Creator",
        updated_at: new Date().toISOString(),
      })
      .eq("id", ctx.userId);

    if (profileUpdateError) {
      throw new Error("Could not anonymize user profile.");
    }

    return NextResponse.json({
      ok: true,
      status: "deleted",
      message: "Your Biolio workspace and credentials have been permanently closed and anonymized.",
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

