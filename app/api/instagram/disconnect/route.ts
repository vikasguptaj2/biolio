import { NextRequest, NextResponse } from "next/server";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  disconnectInstagramAccount,
  listWorkspaceInstagramAccounts,
} from "@/lib/server/instadm/accounts/service";

async function handleDisconnect(request: NextRequest) {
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
      throw new RouteAccessError(400, "VALIDATION_ERROR", "Disconnect payload must be JSON.");
    }
  }

  const sp = request.nextUrl.searchParams;
  const workspaceId =
    (typeof bodyObj.workspaceId === "string" && bodyObj.workspaceId.trim()) ||
    sp.get("workspaceId")?.trim() ||
    undefined;
  let connectionId =
    (typeof bodyObj.connectionId === "string" && bodyObj.connectionId.trim()) ||
    sp.get("connectionId")?.trim() ||
    "";
  const reason =
    typeof bodyObj.reason === "string" && bodyObj.reason.trim()
      ? bodyObj.reason.trim()
      : "creator_disconnected";

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId,
    permission: "channels.manage",
  });

  if (!connectionId) {
    const { accounts } = await listWorkspaceInstagramAccounts(ctx);
    if (accounts.length === 0) {
      throw new RouteAccessError(404, "NOT_FOUND", "No connected Instagram accounts found in this workspace.");
    }
    if (accounts.length > 1) {
      throw new RouteAccessError(
        409,
        "CONNECTION_SELECTION_REQUIRED",
        "Multiple Instagram accounts are connected. Specify connectionId to disconnect one."
      );
    }
    connectionId = accounts[0].id;
  }

  const res = await disconnectInstagramAccount(ctx, connectionId, reason);
  return NextResponse.json(
    { ok: true, status: "disconnected", ...res },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export async function POST(request: NextRequest) {
  try {
    return await handleDisconnect(request);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    return await handleDisconnect(request);
  } catch (error) {
    return handleRouteError(error);
  }
}
