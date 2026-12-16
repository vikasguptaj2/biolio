import { NextRequest, NextResponse } from "next/server";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { revokeWorkspaceInvitation } from "@/lib/server/instadm/invitations";

export async function DELETE(
  request: NextRequest,
  context: RouteContext<"/api/instadm/invitations/[id]">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const result = await revokeWorkspaceInvitation({
      invitationId: id,
      actorUserId: creator.user.id,
    });
    return NextResponse.json(
      { ok: true, result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
