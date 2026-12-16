import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { getConnectionWebhookDiagnostics } from "@/lib/server/instadm/webhooks/diagnostics";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/webhook-status">
) {
  try {
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });
    const webhookDiagnostics = await getConnectionWebhookDiagnostics(ctx, id);
    return NextResponse.json(
      { ok: true, webhookDiagnostics },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
