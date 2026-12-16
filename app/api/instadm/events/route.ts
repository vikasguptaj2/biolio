import { NextRequest, NextResponse } from "next/server";
import { handleRouteError, RouteAccessError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listWorkspaceWebhookEvents } from "@/lib/server/instadm/webhooks/diagnostics";

const ALLOWED_STATUSES = new Set([
  "received",
  "queued",
  "processing",
  "processed",
  "ignored",
  "failed",
]);
const ALLOWED_KINDS = new Set([
  "comment",
  "message",
  "story_reply",
  "postback",
]);

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const connectionId = sp.get("connectionId")?.trim() || undefined;
    const status = sp.get("status")?.trim() || undefined;
    const eventKind = sp.get("kind")?.trim() || undefined;
    const limitRaw = sp.get("limit");

    if (status && !ALLOWED_STATUSES.has(status)) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid status filter.");
    }
    if (eventKind && !ALLOWED_KINDS.has(eventKind)) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid event kind filter.");
    }
    const parsedLimit = limitRaw ? Number(limitRaw) : 25;
    if (!Number.isFinite(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "limit must be between 1 and 50.");
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "channels.read",
    });

    const events = await listWorkspaceWebhookEvents(ctx, {
      connectionId,
      status,
      eventKind,
      limit: Math.trunc(parsedLimit),
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, events },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
