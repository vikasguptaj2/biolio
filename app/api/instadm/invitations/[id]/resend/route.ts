import { NextRequest, NextResponse } from "next/server";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { resendWorkspaceInvitation } from "@/lib/server/instadm/invitations";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/invitations/[id]/resend">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const result = await resendWorkspaceInvitation({
      invitationId: id,
      actorUserId: creator.user.id,
      origin: publicSiteOrigin(request.nextUrl.origin),
      ip: resolveClientIp(request.headers),
    });
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
