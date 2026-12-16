import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import {
  createInstadmWorkspace,
  listUserInstadmWorkspaces,
} from "@/lib/server/instadm/workspaces";
import { setSelectedInstadmWorkspaceCookie } from "@/lib/server/instadm/workspace-cookie";

export async function GET() {
  try {
    await requireAuthenticatedCreator();
    const result = await listUserInstadmWorkspaces();
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const body = await readBoundedJson(request, 4_096, "Workspace payload must be a JSON object.");
    const workspace = await createInstadmWorkspace({
      userId: creator.user.id,
      ip: resolveClientIp(request.headers),
      name: typeof body.name === "string" ? body.name : "",
      creatorRole: typeof body.creatorRole === "string" ? body.creatorRole : undefined,
    });

    const response = NextResponse.json(
      { ok: true, workspace },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
    if (body.select !== false && typeof workspace.id === "string") {
      setSelectedInstadmWorkspaceCookie(response, workspace.id);
    }
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
