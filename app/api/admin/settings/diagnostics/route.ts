import { NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse } from "@/lib/server/admin/http";
import { getAdminSettingsDiagnostics } from "@/lib/server/admin/settings-diagnostics";

export async function GET() {
  try {
    const actor = await requireAdminPermission("settings.manage", { stepUp: false });
    const diagnostics = await getAdminSettingsDiagnostics({
      userId: actor.userId,
      roleId: actor.roleId,
    });
    return NextResponse.json(
      { diagnostics },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
