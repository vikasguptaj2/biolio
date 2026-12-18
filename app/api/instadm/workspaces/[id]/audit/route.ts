import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, RouteAccessError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listWorkspaceAuditLogs } from "@/lib/server/instadm/audit/service";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instadm/workspaces/[id]/audit">
) {
  try {
    const { id } = await context.params;
    const workspaceId = typeof id === "string" ? id.trim() : "";
    if (!UUID_RE.test(workspaceId)) {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "Invalid workspace identifier."
      );
    }

    const sp = request.nextUrl.searchParams;
    const action = sp.get("action")?.trim() || undefined;
    const cursor = sp.get("cursor")?.trim() || undefined;
    const limit = sp.get("limit")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "audit.read",
    });

    const page = await listWorkspaceAuditLogs(ctx, {
      action,
      cursor,
      limit,
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, ...page },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
