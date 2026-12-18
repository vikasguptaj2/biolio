import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listBufferChannels } from "@/lib/server/instadm/buffer/service";

export async function GET(request: NextRequest) {
  try {
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.read",
    });
    const channels = await listBufferChannels(ctx);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, channels },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
