import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { getWorkspaceDashboardAnalytics } from "@/lib/server/instadm/analytics/service";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const days = sp.get("days")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "analytics.read",
    });

    const analytics = await getWorkspaceDashboardAnalytics(ctx, { days });
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, analytics },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
