import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { setAutomationStatus } from "@/lib/server/instadm/automations/service";

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/instadm/automations/[id]/status">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      4_096,
      "Status payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const automation = await setAutomationStatus(ctx, id, body);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, automation },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
