import { NextRequest, NextResponse } from "next/server";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { startInstagramConnectOAuth } from "@/lib/server/instadm/accounts/service";

/**
 * INSTAGRAM OAUTH CONNECT INITIATOR (`GET / POST /api/instagram/connect`)
 *
 * Uses official Instagram API with Instagram Login (`INSTAGRAM_APP_ID`),
 * binds a single-use DB nonce (`private_integrations.oauth_nonces`), and signs
 * HMAC-SHA256 OAuth state. Live mode stays locked while automationPaused is true.
 */
export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const targetConnectionId = sp.get("connectionId")?.trim() || null;
    const redirectTo = sp.get("redirectTo")?.trim() || null;
    const format = sp.get("format")?.trim() || "";

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });

    const result = await startInstagramConnectOAuth(ctx, {
      requestOrigin: publicSiteOrigin(request.nextUrl.origin),
      targetConnectionId,
      redirectTo,
    });

    if (format === "json") {
      return NextResponse.json(
        { ok: true, ...result },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    return NextResponse.redirect(result.url, {
      status: 302,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readBoundedJson(
      request,
      4_096,
      "OAuth connect payload must be a JSON object."
    );

    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : undefined;
    const targetConnectionId =
      typeof body.connectionId === "string" && body.connectionId.trim()
        ? body.connectionId.trim()
        : null;
    const redirectTo =
      typeof body.redirectTo === "string" && body.redirectTo.trim()
        ? body.redirectTo.trim()
        : null;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });

    const result = await startInstagramConnectOAuth(ctx, {
      requestOrigin: publicSiteOrigin(request.nextUrl.origin),
      targetConnectionId,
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
