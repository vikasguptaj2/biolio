import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function GET() {
  try {
    await requireAdminPermission("admin_team.manage", { stepUp: false });
    const adminDb = createAdminClient();
    const [assignmentResult, roleResult, permissionResult] = await Promise.all([
      adminDb
        .from("admin_user_roles")
        .select("user_id,role_id,is_active,revoked_at,created_at")
        .order("created_at", { ascending: false })
        .limit(200),
      adminDb
        .from("admin_role_definitions")
        .select("id,name,description"),
      adminDb
        .from("admin_role_permissions")
        .select("role_id,permission_id"),
    ]);
    if (assignmentResult.error || roleResult.error || permissionResult.error) {
      throw new Error("Admin identity data is unavailable.");
    }

    const rows = assignmentResult.data || [];
    const userIds = [...new Set(rows.map((row) => row.user_id))];
    const profiles = userIds.length
      ? await adminDb
          .from("user_profiles")
          .select("id,email,full_name,account_status")
          .in("id", userIds)
      : { data: [], error: null };
    if (profiles.error) throw new Error("Admin identity profiles are unavailable.");

    const profileById = new Map((profiles.data || []).map((profile) => [profile.id, profile]));
    const roleById = new Map((roleResult.data || []).map((role) => [role.id, role]));
    const permissionsByRole = new Map<string, string[]>();
    for (const row of permissionResult.data || []) {
      const current = permissionsByRole.get(row.role_id) || [];
      current.push(row.permission_id);
      permissionsByRole.set(row.role_id, current);
    }

    return NextResponse.json({
      singleAdminMode: true,
      identities: rows.map((row) => ({
        ...row,
        user: profileById.get(row.user_id) || null,
        role: roleById.get(row.role_id) || null,
      })),
      roles: (roleResult.data || [])
        .map((role) => ({
          ...role,
          permissions: permissionsByRole.get(role.id) || [],
        }))
        .filter((role) => role.id === "super_admin" && role.permissions.length > 0),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    await requireAdminPermission("admin_team.manage");
    return NextResponse.json(
      {
        error: {
          code: "SINGLE_ADMIN_MODE",
          message: "Biolio operates in single-admin mode. Multi-admin role assignments are disabled.",
        },
      },
      { status: 410, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
