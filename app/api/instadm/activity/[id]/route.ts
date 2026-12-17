import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { getWorkspaceDeliveryDetail } from "@/lib/server/instadm/activity/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instadm/activity/[id]">
) {
  try {
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "activity.read",
    });

    const detail = await getWorkspaceDeliveryDetail(ctx, id);
    return NextResponse.json(
      {
        ok: true,
        workspaceId: ctx.workspaceId,
        mode: ctx.mode,
        ...detail,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
