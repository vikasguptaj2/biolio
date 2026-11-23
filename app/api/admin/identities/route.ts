import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

interface AssignmentRow {
  user_id: string;
  role_id: string;
  is_active: boolean;
  revoked_at: string | null;
  created_at: string;
  mfa_enforced: boolean;
}

interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  account_status: string;
}

interface RoleRow {
  id: string;
  name: string;
  description: string;
  requires_mfa: boolean;
}

interface RolePermissionRow {
  role_id: string;
  permission_id: string;
}

export async function GET() {
  try {
    await requireAdminPermission("admin_team.manage", { stepUp: false });
    const adminDb = createAdminClient();
    const assignmentQuery = adminDb.from("admin_user_roles" as never) as unknown as {
      select: (columns: string) => {
        order: (column: string, options: { ascending: boolean }) => {
          limit: (count: number) => Promise<{ data: AssignmentRow[] | null; error: unknown }>;
        };
      };
    };
    const roleQuery = adminDb.from("admin_role_definitions" as never) as unknown as {
      select: (columns: string) => Promise<{ data: RoleRow[] | null; error: unknown }>;
    };
    const permissionQuery = adminDb.from("admin_role_permissions" as never) as unknown as {
      select: (columns: string) => Promise<{ data: RolePermissionRow[] | null; error: unknown }>;
    };
    const mfaQuery = adminDb.from("admin_mfa_factors" as never) as unknown as {
      select: (columns: string) => Promise<{ data: Array<{ user_id: string; confirmed_at: string | null }> | null; error: unknown }>;
    };
    const [assignmentResult, roleResult, permissionResult] = await Promise.all([
      assignmentQuery.select("user_id,role_id,is_active,revoked_at,created_at,mfa_enforced").order("created_at", { ascending: false }).limit(200),
      roleQuery.select("id,name,description,requires_mfa"),
      permissionQuery.select("role_id,permission_id"),
    ]);
    if (assignmentResult.error || roleResult.error || permissionResult.error) throw new Error("Admin identity data is unavailable.");

    const rows = assignmentResult.data || [];
    const userIds = [...new Set(rows.map((row) => row.user_id))];
    let profiles: ProfileRow[] = [];
    let mfaFactors: Array<{ user_id: string; confirmed_at: string | null }> = [];
    if (userIds.length) {
      const profileQuery = adminDb.from("user_profiles" as never) as unknown as {
        select: (columns: string) => {
          in: (column: string, values: string[]) => Promise<{ data: ProfileRow[] | null; error: unknown }>;
        };
      };
      const result = await profileQuery.select("id,email,full_name,account_status").in("id", userIds);
      if (result.error) throw new Error("Admin identity profiles are unavailable.");
      profiles = result.data || [];
      const factorResult = await mfaQuery.select("user_id,confirmed_at");
      if (factorResult.error) throw new Error("Admin MFA state is unavailable.");
      mfaFactors = (factorResult.data || []).filter((factor) => userIds.includes(factor.user_id));
    }

    const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
    const roleById = new Map((roleResult.data || []).map((role) => [role.id, role]));
    const mfaByUserId = new Map(mfaFactors.map((factor) => [factor.user_id, Boolean(factor.confirmed_at)]));
    const permissionsByRole = new Map<string, string[]>();
    for (const row of permissionResult.data || []) {
      const current = permissionsByRole.get(row.role_id) || [];
      current.push(row.permission_id);
      permissionsByRole.set(row.role_id, current);
    }

    return NextResponse.json({
      identities: rows.map((row) => ({
        ...row,
        mfa_enrolled: mfaByUserId.get(row.user_id) || false,
        user: profileById.get(row.user_id) || null,
        role: roleById.get(row.role_id) || null,
      })),
      roles: (roleResult.data || []).map((role) => ({
        ...role,
        permissions: permissionsByRole.get(role.id) || [],
      })).filter((role) => role.permissions.length > 0),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("admin_team.manage");
    const body = await readAdminJson(request, 8_192);
    const action = typeof body.action === "string" ? body.action : "";
    const roleId = typeof body.roleId === "string" ? body.roleId.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!roleId || !/^[a-z0-9_]{2,64}$/.test(roleId) || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Choose a role and provide a reason of at least five characters." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }

    let targetUserId = typeof body.userId === "string" ? body.userId.trim() : "";
    const adminDb = createAdminClient();
    if (action === "assign") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (email.length < 5 || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Enter the email address of an existing Biolio account." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
      }
      const profileQuery = adminDb.from("user_profiles" as never) as unknown as {
        select: (columns: string) => {
          eq: (column: string, value: string) => {
            maybeSingle: () => Promise<{ data: { id: string; account_status: string } | null; error: unknown }>;
          };
        };
      };
      const { data: profile, error } = await profileQuery.select("id,account_status").eq("email", email).maybeSingle();
      if (error) throw new Error("Account lookup failed.");
      if (!profile) return NextResponse.json({ error: { code: "ACCOUNT_NOT_FOUND", message: "Create the admin-only Biolio account before assigning a role." } }, { status: 404, headers: { "Cache-Control": "no-store" } });
      if (profile.account_status !== "active") return NextResponse.json({ error: { code: "ACCOUNT_INACTIVE", message: "Only active accounts can receive an administrator role." } }, { status: 409, headers: { "Cache-Control": "no-store" } });
      targetUserId = profile.id;
    } else if (action !== "revoke" || !/^[0-9a-f-]{36}$/i.test(targetUserId)) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Invalid administrator role operation." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }

    const rpc = adminDb.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc("admin_manage_role", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_target_user_id: targetUserId,
      p_target_role_id: roleId,
      p_action: action,
      p_reason: reason,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "23505" || error.code === "23514" ? 409 : 422;
      return NextResponse.json({ error: { code: "ROLE_CHANGE_REJECTED", message: error.message || "Administrator role change was rejected." } }, { status, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
