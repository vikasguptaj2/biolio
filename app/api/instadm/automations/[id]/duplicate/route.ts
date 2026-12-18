import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { duplicateAutomation } from "@/lib/server/instadm/automations/service";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/automations/[id]/duplicate">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const automation = await duplicateAutomation(ctx, id);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, automation },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
