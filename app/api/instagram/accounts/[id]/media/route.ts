import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listInstagramAccountMedia } from "@/lib/server/instadm/accounts/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/media">
) {
  try {
    const { id } = await context.params;
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const rawLimit = Number(sp.get("limit") || "24");
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 24;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });

    const media = await listInstagramAccountMedia(ctx, id, limit);
    return NextResponse.json(
      { ok: true, media },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
