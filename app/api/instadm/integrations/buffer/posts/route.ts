import { NextRequest, NextResponse } from "next/server";
import {
  handleRouteError,
  RouteAccessError,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  listBufferPosts,
  type BufferPostView,
} from "@/lib/server/instadm/buffer/service";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const rawView = (sp.get("view") || "scheduled").trim().toLowerCase();
    if (rawView !== "scheduled" && rawView !== "sent") {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "view must be scheduled or sent."
      );
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.read",
    });

    const posts = await listBufferPosts(ctx, rawView as BufferPostView);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, view: rawView, posts },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
