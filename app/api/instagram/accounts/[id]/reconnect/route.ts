import { NextRequest, NextResponse } from "next/server";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  connectSandboxInstagramAccount,
  startInstagramConnectOAuth,
} from "@/lib/server/instadm/accounts/service";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/reconnect">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;

    let bodyObj: Record<string, unknown> = {};
    const rawBody = await readBoundedText(request, 2_048);
    if (rawBody.trim()) {
      try {
        const parsed = JSON.parse(rawBody) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Expected object");
        }
        bodyObj = parsed as Record<string, unknown>;
      } catch {
        throw new RouteAccessError(400, "VALIDATION_ERROR", "Reconnect payload must be JSON.");
      }
    }

    const workspaceId =
      typeof bodyObj.workspaceId === "string" && bodyObj.workspaceId.trim()
        ? bodyObj.workspaceId.trim()
        : undefined;
    const redirectTo =
      typeof bodyObj.redirectTo === "string" && bodyObj.redirectTo.trim()
        ? bodyObj.redirectTo.trim()
        : "/dashboard/automation/accounts";

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });

    if (ctx.mode === "SANDBOX" && bodyObj.direct === true) {
      const account = await connectSandboxInstagramAccount(ctx, {
        targetConnectionId: id,
      });
      return NextResponse.json(
        { ok: true, mode: ctx.mode, account },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    const result = await startInstagramConnectOAuth(ctx, {
      requestOrigin: publicSiteOrigin(request.nextUrl.origin),
      targetConnectionId: id,
      redirectTo,
    });
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
