import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, requireAuthenticatedCreator } from "@/lib/server/http/guard";
import { listWorkspaceMembers } from "@/lib/server/instadm/workspaces";

export async function GET(
  _request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/members">
) {
  try {
    await requireAuthenticatedCreator();
    const { id } = await context.params;
    const members = await listWorkspaceMembers(id);
    return NextResponse.json(
      { members },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
