import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listWorkspaceActivity } from "@/lib/server/instadm/activity/service";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const automationId = sp.get("automationId")?.trim() || undefined;
    const channelId = sp.get("channelId")?.trim() || undefined;
    const contactId = sp.get("contactId")?.trim() || undefined;
    const status = sp.get("status")?.trim() || undefined;
    const cursor = sp.get("cursor")?.trim() || undefined;
    const limit = sp.get("limit")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "activity.read",
    });

    const page = await listWorkspaceActivity(ctx, {
      automationId,
      channelId,
      contactId,
      status,
      cursor,
      limit,
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, ...page },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
