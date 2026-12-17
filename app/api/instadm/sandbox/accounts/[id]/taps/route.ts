import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { simulateSandboxAccountTap } from "@/lib/server/instadm/accounts/service";
import { runSandboxQueueCycle } from "@/lib/server/instadm/queue/sandbox-worker";

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/sandbox/accounts/[id]/taps">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      4_096,
      "Sandbox tap payload must be a JSON object."
    );

    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const deliveryId =
      typeof body.deliveryId === "string" ? body.deliveryId.trim() : "";

    if (!deliveryId) {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "deliveryId is required to simulate a button tap.",
        { deliveryId: ["required"] }
      );
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.reply",
    });

    const tapResult = await simulateSandboxAccountTap(ctx, id, deliveryId);
    const workerSummary =
      body.runWorkers === true
        ? await runSandboxQueueCycle({
            requestOrigin: request.nextUrl.origin,
            maxRounds: 3,
          })
        : null;

    return NextResponse.json(
      {
        ok: true,
        ...tapResult,
        ...(workerSummary ? { workerSummary } : {}),
      },
      { status: 202, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
