import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listInstagramAccountConversations } from "@/lib/server/instadm/accounts/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/conversations">
) {
  try {
    const { id } = await context.params;
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const rawLimit = Number(sp.get("limit") || "25");
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 50) : 25;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.read",
    });

    const conversations = await listInstagramAccountConversations(ctx, id, limit);
    return NextResponse.json(
      { ok: true, conversations },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
