import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  executeWorkspaceDeliveryRecovery,
  getWorkspaceDeliveryDetail,
} from "@/lib/server/instadm/activity/service";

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

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/activity/[id]">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      8_192,
      "Delivery recovery payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const detail = await executeWorkspaceDeliveryRecovery(ctx, id, body);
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
