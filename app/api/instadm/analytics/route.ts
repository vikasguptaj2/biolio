import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { getDetailedWorkspaceAnalytics } from "@/lib/server/instadm/analytics/report";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const days = sp.get("days")?.trim() || undefined;
    const channelId = sp.get("channelId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "analytics.read",
    });

    const analytics = await getDetailedWorkspaceAnalytics(ctx, {
      days,
      channelId,
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, analytics },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
