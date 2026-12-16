import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { transferWorkspaceOwnership } from "@/lib/server/instadm/workspaces";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/transfer">
) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      2_048,
      "Ownership transfer payload must be a JSON object."
    );
    const result = await transferWorkspaceOwnership({
      workspaceId: id,
      actorUserId: creator.user.id,
      targetUserId: typeof body.targetUserId === "string" ? body.targetUserId : "",
    });
    return NextResponse.json(
      { ok: true, result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
