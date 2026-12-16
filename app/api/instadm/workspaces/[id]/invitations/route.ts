import { NextRequest, NextResponse } from "next/server";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import {
  createWorkspaceInvitation,
  listPendingWorkspaceInvitations,
} from "@/lib/server/instadm/invitations";

export async function GET(
  _request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/invitations">
) {
  try {
    await requireAuthenticatedCreator();
    const { id } = await context.params;
    const invitations = await listPendingWorkspaceInvitations(id);
    return NextResponse.json(
      { invitations },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/invitations">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      4_096,
      "Invitation payload must be a JSON object."
    );
    const result = await createWorkspaceInvitation({
      workspaceId: id,
      actorUserId: creator.user.id,
      email: typeof body.email === "string" ? body.email : "",
      rawRole: body.role,
      origin: publicSiteOrigin(request.nextUrl.origin),
      ip: resolveClientIp(request.headers),
    });
    return NextResponse.json(
      { ok: true, ...result },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
