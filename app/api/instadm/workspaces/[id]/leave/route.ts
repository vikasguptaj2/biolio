import { NextRequest, NextResponse } from "next/server";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { removeOrLeaveWorkspaceMember } from "@/lib/server/instadm/workspaces";
import {
  clearSelectedInstadmWorkspaceCookie,
  readSelectedInstadmWorkspaceCookie,
} from "@/lib/server/instadm/workspace-cookie";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/leave">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const result = await removeOrLeaveWorkspaceMember({
      workspaceId: id,
      actorUserId: creator.user.id,
      targetUserId: creator.user.id,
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
