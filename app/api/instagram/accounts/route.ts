import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const includeDisconnected = sp.get("includeDisconnected") === "true";

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });

    const data = await listWorkspaceInstagramAccounts(ctx, { includeDisconnected });
    return NextResponse.json(
      { ok: true, mode: ctx.mode, workspaceId: ctx.workspaceId, ...data },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
