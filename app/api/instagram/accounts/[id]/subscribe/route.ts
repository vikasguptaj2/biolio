import { NextRequest, NextResponse } from "next/server";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { resubscribeInstagramAccountWebhooks } from "@/lib/server/instadm/accounts/service";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/subscribe">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    let workspaceId: string | undefined;
    const raw = await readBoundedText(request, 2_048);
    if (raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Expected object");
        }
        if (typeof parsed.workspaceId === "string" && parsed.workspaceId.trim()) {
          workspaceId = parsed.workspaceId.trim();
        }
      } catch {
        throw new RouteAccessError(400, "VALIDATION_ERROR", "Subscribe payload must be JSON.");
      }
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });

    const account = await resubscribeInstagramAccountWebhooks(ctx, id);
    return NextResponse.json(
      { ok: true, account },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
