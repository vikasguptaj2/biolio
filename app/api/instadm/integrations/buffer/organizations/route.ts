import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  listBufferOrganizations,
  selectBufferOrganization,
} from "@/lib/server/instadm/buffer/service";

export async function GET(request: NextRequest) {
  try {
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.read",
    });
    const organizations = await listBufferOrganizations(ctx);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, organizations },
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
      "Organization selection payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "buffer.manage",
    });

    const status = await selectBufferOrganization(ctx, body);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, status },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  return PUT(request);
}
