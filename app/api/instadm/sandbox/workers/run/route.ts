import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { runSandboxQueueCycle } from "@/lib/server/instadm/queue/sandbox-worker";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    let body: Record<string, unknown> = {};
    const raw = await request.text();
    if (raw.trim()) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid JSON");
        }
        body = parsed as Record<string, unknown>;
      } catch {
        throw new RouteAccessError(400, "INVALID_BODY", "Worker run payload must be JSON.");
      }
    }

    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    if (ctx.mode !== "SANDBOX") {
      throw new RouteAccessError(
        403,
        "SANDBOX_ONLY",
        "Manual queue drain runs are strictly limited to Sandbox mode."
      );
    }

    const summary = await runSandboxQueueCycle({
      requestOrigin: request.nextUrl.origin,
      includeScopeSync: body.includeScopeSync === true,
      reclaimStaleLeases: body.reclaimStaleLeases === true,
      maxRounds: typeof body.maxRounds === "number" ? body.maxRounds : 4,
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, summary },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
