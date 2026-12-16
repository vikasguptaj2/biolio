import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, RouteAccessError } from "@/lib/server/http/guard";
import { resolveInstadmAccessSnapshot } from "@/lib/server/instadm/access";

export async function GET(request: NextRequest) {
  try {
    const requestedWs = request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const snapshot = await resolveInstadmAccessSnapshot({
      workspaceId: requestedWs,
    });
    if (!snapshot.authenticated) {
      throw new RouteAccessError(401, "UNAUTHENTICATED", "Creator session required. Please sign in.");
    }
    return NextResponse.json(
      { access: snapshot },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
