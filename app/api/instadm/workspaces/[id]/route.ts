import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import {
  closeInstadmTeamWorkspace,
  updateInstadmWorkspace,
} from "@/lib/server/instadm/workspaces";
import {
  clearSelectedInstadmWorkspaceCookie,
  readSelectedInstadmWorkspaceCookie,
} from "@/lib/server/instadm/workspace-cookie";

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      4_096,
      "Workspace update payload must be a JSON object."
    );
    const workspace = await updateInstadmWorkspace({
      workspaceId: id,
      actorUserId: creator.user.id,
      name: typeof body.name === "string" ? body.name : "",
    });
    return NextResponse.json(
      { ok: true, workspace },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const result = await closeInstadmTeamWorkspace({
      workspaceId: id,
      actorUserId: creator.user.id,
    });
    const cookieState = await readSelectedInstadmWorkspaceCookie();
    const response = NextResponse.json(
      { ok: true, result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
    if (cookieState.workspaceId === id.toLowerCase()) {
      clearSelectedInstadmWorkspaceCookie(response);
    }
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
