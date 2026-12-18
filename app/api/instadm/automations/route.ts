import { NextRequest, NextResponse } from "next/server";
import { normalizeAutomationStatusFilter } from "@/lib/instadm/automation-schemas";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  createAutomation,
  listAutomations,
} from "@/lib/server/instadm/automations/service";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const channelId = sp.get("channelId")?.trim() || undefined;
    const statusRaw = sp.get("status")?.trim();

    let statusFilter = null;
    if (statusRaw) {
      statusFilter = normalizeAutomationStatusFilter(statusRaw);
      if (!statusFilter) {
        throw new RouteAccessError(
          400,
          "VALIDATION_FAILED",
          "Invalid automation status filter."
        );
      }
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.read",
    });

    const automations = await listAutomations(ctx, {
      status: statusFilter,
      channelId,
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, automations },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readBoundedJson(
      request,
      32_768,
      "Automation payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const automation = await createAutomation(ctx, body);
    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, automation },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
