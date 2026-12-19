import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import {
  getAdminInstadmControlOverview,
  triggerAdminMaintenanceRun,
} from "@/lib/server/admin/instadm-control";
import { parseAdminMaintenanceActionBody } from "@/lib/server/admin/instadm-control-core";
import { verifySameOrigin } from "@/lib/server/http/guard";

export async function GET(request: NextRequest) {
  try {
    const actor = await requireAdminPermission("automation.read", { stepUp: false });
    const q = request.nextUrl.searchParams.get("q") || undefined;
    const overview = await getAdminInstadmControlOverview(
      {
        userId: actor.userId,
        roleId: actor.roleId,
        permissions: actor.permissions,
      },
      { workspaceQuery: q }
    );
    return NextResponse.json(
      { overview },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("automation.ops");
    const body = await readAdminJson(request, 16_384);
    const parsed = parseAdminMaintenanceActionBody(body);

    if (!parsed.ok) {
      return NextResponse.json(
        { error: { code: parsed.code, message: parsed.message } },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }

    const result = await triggerAdminMaintenanceRun(
      { userId: actor.userId, roleId: actor.roleId },
      {
        taskKey: parsed.taskKey,
        force: parsed.force,
        reason: parsed.reason,
      }
    );

    if (!result.claimed && result.claimCode === "ALREADY_RUNNING") {
      return NextResponse.json(
        {
          ok: false,
          code: result.claimCode,
          result,
          error: {
            code: "ALREADY_RUNNING",
            message: `Task "${parsed.taskKey}" is currently holding an active lease.`,
          },
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (result.errorCode === "FLAGS_UNAVAILABLE") {
      return NextResponse.json(
        {
          ok: false,
          code: "FLAGS_UNAVAILABLE",
          result,
          error: {
            code: "FLAGS_UNAVAILABLE",
            message: "Feature flags could not be loaded safely.",
          },
        },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    const isFailed = result.claimed && result.status === "failed";
    const isPartial = result.claimed && result.status === "partial_failure";

    return NextResponse.json(
      { ok: !isFailed && !isPartial, result },
      {
        status: isFailed ? 500 : isPartial ? 207 : 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
