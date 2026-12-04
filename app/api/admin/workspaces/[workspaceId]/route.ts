import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, adminRpcErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function PATCH(request: NextRequest, context: RouteContext<"/api/admin/workspaces/[workspaceId]">) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("workspaces.suspend");
    const { workspaceId } = await context.params;
    if (!/^[0-9a-f-]{36}$/i.test(workspaceId)) {
      return NextResponse.json({ error: { code: "INVALID_WORKSPACE", message: "Workspace id is invalid." } }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    const body = await readAdminJson(request, 8_192);
    const status = typeof body.status === "string" ? body.status : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!['active', 'suspended'].includes(status) || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Choose active or suspended and include a reason of at least five characters." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    const { data, error } = await createAdminClient().rpc("admin_set_workspace_status", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_workspace_id: workspaceId,
      p_status: status,
      p_reason: reason,
    });
    if (error) {
      return adminRpcErrorResponse(error, "WORKSPACE_UPDATE_REJECTED", "Workspace update was rejected.");
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
