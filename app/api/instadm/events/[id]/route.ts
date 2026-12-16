import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { getWorkspaceWebhookEventDetail } from "@/lib/server/instadm/webhooks/diagnostics";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instadm/events/[id]">
) {
  try {
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });
    const event = await getWorkspaceWebhookEventDetail(ctx, id);
    return NextResponse.json(
      { ok: true, event },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
