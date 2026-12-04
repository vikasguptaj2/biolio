import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function GET(request: NextRequest) {
  try {
    await requireAdminPermission("users.read", { stepUp: false });
    const term = (request.nextUrl.searchParams.get("q") || "").trim().replace(/[%_]/g, "").slice(0, 100);
    const adminDb = createAdminClient();
    let query = adminDb
      .from("user_profiles")
      .select("id,email,full_name,account_status,created_at");
    if (term) query = query.ilike("email", `%${term}%`);
    const { data: profileRows, error } = await query.order("created_at", { ascending: false }).limit(100);
    if (error) throw new Error("User records are unavailable.");
    const rows = profileRows || [];
    const ids = rows.map((row) => row.id);
    if (!ids.length) return NextResponse.json({ users: [] }, { headers: { "Cache-Control": "no-store" } });

    const [roleResult, workspaceResult] = await Promise.all([
      adminDb.from("admin_user_roles").select("user_id,is_active,revoked_at").in("user_id", ids),
      adminDb.from("workspaces").select("id,owner_id,slug,status").in("owner_id", ids),
    ]);
    if (roleResult.error || workspaceResult.error) throw new Error("User access metadata is unavailable.");

    const adminIds = new Set((roleResult.data || [])
      .filter((role) => role.is_active === true && role.revoked_at === null)
      .map((role) => role.user_id));
    const workspacesByOwner = new Map<string, Array<{ id: string; slug: string; status: string }>>();
    for (const workspace of workspaceResult.data || []) {
      const ownerId = workspace.owner_id;
      const list = workspacesByOwner.get(ownerId) || [];
      list.push({ id: workspace.id, slug: workspace.slug, status: workspace.status });
      workspacesByOwner.set(ownerId, list);
    }
    return NextResponse.json({ users: rows.map((row) => ({
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      accountStatus: row.account_status,
      createdAt: row.created_at,
      isAdmin: adminIds.has(row.id),
      workspaces: workspacesByOwner.get(row.id) || [],
    })) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readAdminJson(request, 8_192);
    const userId = typeof body.userId === "string" ? body.userId : "";
    const status = body.status;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(userId) || (status !== "active" && status !== "suspended") || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Choose an account status and give an audit reason of at least five characters." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    const permission = status === "suspended" ? "users.suspend" : "users.reactivate";
    const actor = await requireAdminPermission(permission);
    const { data, error } = await createAdminClient().rpc("admin_set_user_status", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_target_user_id: userId,
      p_account_status: status,
      p_reason: reason,
    });
    if (error) {
      const httpStatus = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "23514" ? 409 : 422;
      return NextResponse.json({ error: { code: "USER_STATUS_REJECTED", message: error.message || "User status change was rejected." } }, { status: httpStatus, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
