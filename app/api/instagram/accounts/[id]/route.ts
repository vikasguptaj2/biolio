import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  disconnectInstagramAccount,
  getWorkspaceInstagramAccount,
  setInstagramAccountPaused,
} from "@/lib/server/instadm/accounts/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]">
) {
  try {
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });
    const result = await getWorkspaceInstagramAccount(ctx, id);
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      2_048,
      "Account update payload must be JSON."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : undefined;
    if (typeof body.isPaused !== "boolean") {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "isPaused boolean is required."
      );
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });
    const account = await setInstagramAccountPaused(ctx, id, body.isPaused);
    return NextResponse.json(
      { ok: true, account },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });
    const res = await disconnectInstagramAccount(ctx, id, "creator_disconnected");
    return NextResponse.json(
      { ok: true, status: "disconnected", ...res },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
