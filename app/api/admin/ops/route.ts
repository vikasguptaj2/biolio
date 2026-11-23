import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse } from "@/lib/server/admin/http";
import { verifySameOrigin } from "@/lib/server/http/guard";

/** The former multi-action endpoint was removed in favor of permission-specific routes. */
export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    await requireAdminPermission("admin.dashboard.read", { stepUp: false });
    return NextResponse.json({ error: { code: "GONE", message: "This endpoint has been retired. Use the permission-specific admin operation." } }, {
      status: 410,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
