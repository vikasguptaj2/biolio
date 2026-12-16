import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import {
  changeWorkspaceMemberRole,
  removeOrLeaveWorkspaceMember,
} from "@/lib/server/instadm/workspaces";

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/members/[memberId]">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id, memberId } = await context.params;
    const body = await readBoundedJson(
      request,
      2_048,
      "Role update payload must be a JSON object."
    );
    const result = await changeWorkspaceMemberRole({
      workspaceId: id,
      actorUserId: creator.user.id,
      targetUserId: memberId,
      rawRole: body.role,
    });
    return NextResponse.json(
      { ok: true, result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/members/[memberId]">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id, memberId } = await context.params;
    const result = await removeOrLeaveWorkspaceMember({
      workspaceId: id,
      actorUserId: creator.user.id,
      targetUserId: memberId,
    });
    return NextResponse.json(
      { ok: true, result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
