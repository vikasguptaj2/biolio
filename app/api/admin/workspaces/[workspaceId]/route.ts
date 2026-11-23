import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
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
    const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc("admin_set_workspace_status", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_workspace_id: workspaceId,
      p_status: status,
      p_reason: reason,
    });
    if (error) {
      const httpStatus = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "22023" ? 422 : 500;
      return NextResponse.json({ error: { code: "WORKSPACE_UPDATE_REJECTED", message: error.message || "Workspace update was rejected." } }, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
