import { NextRequest, NextResponse } from "next/server";
import { requireWorkspaceAccess, handleRouteError } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET(request: NextRequest) {
  try {
    const access = await requireWorkspaceAccess({ minRole: "admin", module: "bio" });
    const sessionId = request.nextUrl.searchParams.get("sessionId") || "";
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Invalid checkout session." } }, { status: 422 });
    }

    const db = createAdminClient();
    const { data, error } = await db
      .from("checkout_sessions")
      .select("status, completed_at, plan_id")
      .eq("id", sessionId)
      .eq("workspace_id", access.workspaceId)
      .eq("user_id", access.userId)
      .maybeSingle();
    if (error) throw new Error("Checkout status is unavailable.");
    if (!data) return NextResponse.json({ error: { code: "NOT_FOUND", message: "Checkout session not found." } }, { status: 404 });

    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
