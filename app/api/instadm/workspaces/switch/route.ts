import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { resolveInstadmAccessSnapshot } from "@/lib/server/instadm/access";
import {
  clearSelectedInstadmWorkspaceCookie,
  setSelectedInstadmWorkspaceCookie,
} from "@/lib/server/instadm/workspace-cookie";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    await requireAuthenticatedCreator();
    const body = await readBoundedJson(
      request,
      2_048,
      "Workspace switch payload must be a JSON object."
    );

    if (body.clear === true) {
      const response = NextResponse.json(
        { ok: true, activeWorkspace: null },
        { headers: { "Cache-Control": "private, no-store" } }
      );
      clearSelectedInstadmWorkspaceCookie(response);
      return response;
    }

    const workspaceId =
      typeof body.workspaceId === "string" ? body.workspaceId.trim().toLowerCase() : "";
    if (!UUID_REGEX.test(workspaceId)) {
      throw new RouteAccessError(400, "INVALID_WORKSPACE", "Valid workspace ID required.");
    }

    const snapshot = await resolveInstadmAccessSnapshot({ workspaceId });
    const target = snapshot.workspaces.find((w) => w.id === workspaceId);
    if (!target) {
      throw new RouteAccessError(
        403,
        "WORKSPACE_ACCESS_DENIED",
        "You do not have active access to the requested workspace."
      );
    }

    const response = NextResponse.json(
      { ok: true, activeWorkspace: target },
      { headers: { "Cache-Control": "private, no-store" } }
    );
    setSelectedInstadmWorkspaceCookie(response, target.id);
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
