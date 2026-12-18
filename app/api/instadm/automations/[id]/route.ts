import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  deleteAutomation,
  getAutomation,
  updateAutomation,
} from "@/lib/server/instadm/automations/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instadm/automations/[id]">
) {
  try {
    const { id } = await context.params;
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const includeVersions = sp.get("includeVersions") === "true";

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.read",
    });

    const detail = await getAutomation(ctx, id, {
      includeTrackedLinks: true,
      includeVersions,
    });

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

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/instadm/automations/[id]">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      32_768,
      "Automation update payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const automation = await updateAutomation(ctx, id, body);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, automation },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext<"/api/instadm/automations/[id]">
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

    const result = await deleteAutomation(ctx, id);
    return NextResponse.json(
      { ...result, workspaceId: ctx.workspaceId },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
