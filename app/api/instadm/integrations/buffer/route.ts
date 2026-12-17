import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  connectBuffer,
  disconnectBuffer,
  getBufferStatus,
} from "@/lib/server/instadm/buffer/service";

export async function GET(request: NextRequest) {
  try {
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.read",
    });
    const status = await getBufferStatus(ctx);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, status },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readBoundedJson(
      request,
      4_096,
      "Buffer connection payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "buffer.manage",
    });

    const status = await connectBuffer(ctx, body);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, status },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "buffer.manage",
    });

    const result = await disconnectBuffer(ctx);
    return NextResponse.json(
      { ...result, workspaceId: ctx.workspaceId },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
