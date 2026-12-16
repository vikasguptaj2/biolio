import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import {
  adminErrorResponse,
  adminRpcErrorResponse,
  readAdminJson,
} from "@/lib/server/admin/http";
import { verifySameOrigin } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/admin/workspaces/[workspaceId]/instadm">
) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("workspaces.suspend");
    const { workspaceId } = await context.params;
    if (!UUID_REGEX.test(workspaceId)) {
      return NextResponse.json(
        { error: { code: "INVALID_WORKSPACE", message: "Workspace id is invalid." } },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const body = await readAdminJson(request, 8_192);
    const paused = body.paused === true;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 5 || reason.length > 500) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Provide an operational reason between 5 and 500 characters.",
          },
        },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }

    const { data, error } = await createAdminClient().rpc(
      "admin_set_workspace_instadm_pause",
      {
        p_actor_user_id: actor.userId,
        p_actor_role_id: actor.roleId,
        p_workspace_id: workspaceId,
        p_paused: paused,
        p_reason: reason,
      }
    );
    if (error) {
      return adminRpcErrorResponse(
        error,
        "INSTADM_PAUSE_UPDATE_REJECTED",
        "Workspace InstaDM operational update was rejected."
      );
    }
    return NextResponse.json(
      { result: data },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
