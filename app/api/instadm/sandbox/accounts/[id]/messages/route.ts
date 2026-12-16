import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, RouteAccessError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { getWorkspaceInstagramAccount } from "@/lib/server/instadm/accounts/service";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instadm/sandbox/accounts/[id]/messages">
) {
  try {
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });

    if (ctx.mode !== "SANDBOX") {
      throw new RouteAccessError(
        403,
        "SANDBOX_ONLY",
        "Sandbox message log is only available in Sandbox mode."
      );
    }

    const { account } = await getWorkspaceInstagramAccount(ctx, id);
    const adminDb = createAdminClient();
    const { data: rows, error } = await adminDb
      .from("instadm_sandbox_messages")
      .select(
        "id, direction, kind, recipient_external_id, recipient_username, comment_id, media_id, conversation_id, message_text, buttons, provider_message_id, metadata, created_at"
      )
      .eq("connection_id", account.id)
      .eq("workspace_id", ctx.workspaceId)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      throw new RouteAccessError(500, "SANDBOX_LOG_FAILED", "Could not load sandbox messages.");
    }

    return NextResponse.json(
      { ok: true, messages: rows || [] },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
