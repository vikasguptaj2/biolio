import { NextRequest, NextResponse } from "next/server";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { connectSandboxInstagramAccount } from "@/lib/server/instadm/accounts/service";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    let bodyObj: Record<string, unknown> = {};
    const rawBody = await readBoundedText(request, 4_096);
    if (rawBody.trim()) {
      try {
        const parsed = JSON.parse(rawBody) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Expected object");
        }
        bodyObj = parsed as Record<string, unknown>;
      } catch {
        throw new RouteAccessError(400, "VALIDATION_ERROR", "Sandbox connect payload must be JSON.");
      }
    }

    const workspaceId =
      typeof bodyObj.workspaceId === "string" && bodyObj.workspaceId.trim()
        ? bodyObj.workspaceId.trim()
        : undefined;
    const preferredUsername =
      typeof bodyObj.username === "string" && bodyObj.username.trim()
        ? bodyObj.username.trim()
        : undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.manage",
    });

    const account = await connectSandboxInstagramAccount(ctx, {
      preferredUsername,
    });
    return NextResponse.json(
      { ok: true, account },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
