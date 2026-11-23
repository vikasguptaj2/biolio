import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("flags.manage");
    const body = await readAdminJson(request, 8_192);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const enabled = body.isEnabled;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!/^[a-z][a-z0-9_.-]{2,100}$/.test(key) || typeof enabled !== "boolean" || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Flag key, state, and an operational reason are required." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc("admin_set_feature_flag", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_flag_key: key,
      p_is_enabled: enabled,
      p_reason: reason,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "22023" ? 422 : 500;
      return NextResponse.json({ error: { code: "FLAG_UPDATE_REJECTED", message: error.message || "Feature flag update was rejected." } }, { status, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
