import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { NextRequest, NextResponse } from "next/server";
import {
  requireWorkspaceAccess,
  verifySameOrigin,
  handleRouteError,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * INSTAGRAM DISCONNECT HANDLER (`POST /api/instagram/disconnect`)
 * Reference: META_INTEGRATION.md §2, ROUTES_AND_ACCESS.md §4
 *
 * Requirements:
 * 1. Requires workspace session with minRole 'admin'.
 * 2. Enforces same-origin CSRF protection.
 * 3. Deletes private_integrations.instagram_credentials row (purges access token).
 * 4. Updates public.instagram_connections: status = 'revoked', is_paused = true.
 * 5. Pauses all active automation rules to prevent orphaned queue execution.
 * 6. Records security event in public.security_events.
 */
export async function POST(request: NextRequest) {
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({
      minRole: "admin",
      module: "instagram_automation",
    });

    const db = createAdminClient();

    // 1. Fetch connection ID for this workspace
    const { data: connection } = await db
      .from("instagram_connections")
      .select("id")
      .eq("workspace_id", ctx.workspaceId)
      .maybeSingle();

    if (!connection) {
      return NextResponse.json(
        { ok: true, message: "No active Instagram connection found." },
        { status: 200 }
      );
    }

    // 2. Delete encrypted access credentials
    const { error: credErr } = await db.rpc("delete_instagram_credentials", {
      p_connection_id: connection.id,
    });
    if (credErr) {
      throw new Error("Failed to purge Instagram credentials.");
    }

    // 3. Mark connection as revoked and paused
    const { error: connErr } = await db
      .from("instagram_connections")
      .update({
        status: "revoked",
        is_paused: true,
        webhook_subscribed: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", connection.id);
    if (connErr) {
      throw new Error("Failed to revoke Instagram connection.");
    }

    // 4. Pause all active rules for this workspace
    await db
      .from("automation_rules")
      .update({
        is_enabled: false,
        updated_at: new Date().toISOString(),
      })
      .eq("workspace_id", ctx.workspaceId);

    // 5. Security event log entry
    try {
      await db.from("security_events").insert({
        event_type: "instagram.disconnect",
        actor_user_id: ctx.userId,
        ip_hmac: "workspace_admin_action",
        endpoint: "/api/instagram/disconnect",
        severity: "low",
        details: {
          workspace_id: ctx.workspaceId,
          connection_id: connection.id,
          actor_role: ctx.role,
        },
      });
    } catch {
      // Non-fatal if audit table is inaccessible
    }

    return NextResponse.json(
      {
        ok: true,
        status: "disconnected",
        message: "Instagram account disconnected and credentials safely purged.",
      },
      { status: 200 }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

