import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  listInstagramConversationMessages,
  sendInstagramConversationMessage,
} from "@/lib/server/instadm/accounts/service";

export async function GET(
  request: NextRequest,
  context: RouteContext<"/api/instagram/accounts/[id]/conversations/[conversationId]/messages">
) {
  try {
    const { id, conversationId } = await context.params;
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.read",
    });
    const messages = await listInstagramConversationMessages(ctx, id, conversationId);
    return NextResponse.json(
      { ok: true, messages },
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
      typeof body.recipientId === "string" ? body.recipientId : "";
    const text = typeof body.text === "string" ? body.text : "";

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.reply",
    });

    const result = await sendInstagramConversationMessage(ctx, id, conversationId, {
      recipientId,
      text,
    });
    return NextResponse.json(
      { ok: true, ...result },
      { status: 201, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
