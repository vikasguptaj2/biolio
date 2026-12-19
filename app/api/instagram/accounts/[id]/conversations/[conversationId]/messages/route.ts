import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  listInstagramConversationMessagesPage,
  sendInstagramConversationMessage,
} from "@/lib/server/instadm/accounts/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/conversations/[conversationId]/messages">
) {
  try {
    const { id, conversationId } = await context.params;
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const before = sp.get("before")?.trim() || undefined;
    const rawLimit = Number(sp.get("limit") || "50");
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100)
      : 50;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.read",
    });
    const page = await listInstagramConversationMessagesPage(
      ctx,
      id,
      conversationId,
      { limit, before }
    );
    return NextResponse.json(
      {
        ok: true,
        messages: page.items,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/conversations/[conversationId]/messages">
) {
  try {
    verifySameOrigin(request);
    const { id, conversationId } = await context.params;
    const body = await readBoundedJson(
      request,
      4_096,
      "Message payload must be JSON."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : undefined;
    const recipientId =
      typeof body.recipientId === "string" && body.recipientId.trim()
        ? body.recipientId.trim()
        : undefined;
    const headerKey = request.headers.get("idempotency-key")?.trim();
    const bodyKey =
      typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : undefined;
    const idempotencyKey = headerKey || bodyKey;
    const text = typeof body.text === "string" ? body.text : "";

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.reply",
    });

    const result = await sendInstagramConversationMessage(ctx, id, conversationId, {
      recipientId,
      idempotencyKey,
      text,
    });
    return NextResponse.json(
      { ok: true, ...result },
      {
        status: result.replayed ? 200 : 201,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
