import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { acceptWorkspaceInvitation } from "@/lib/server/instadm/invitations";
import { setSelectedInstadmWorkspaceCookie } from "@/lib/server/instadm/workspace-cookie";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const body = await readBoundedJson(
      request,
      4_096,
      "Invitation acceptance payload must be a JSON object."
    );
    const userEmail = creator.user.email || creator.profile.email;
    if (!userEmail) {
      throw new RouteAccessError(
        409,
        "EMAIL_REQUIRED",
        "Verified account email is required to accept a workspace invitation."
      );
    }
    const workspace = await acceptWorkspaceInvitation({
      rawToken: typeof body.token === "string" ? body.token : "",
      userId: creator.user.id,
      userEmail,
    });

    const response = NextResponse.json(
      { ok: true, workspace },
      { headers: { "Cache-Control": "private, no-store" } }
    );
    setSelectedInstadmWorkspaceCookie(response, workspace.id);
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
