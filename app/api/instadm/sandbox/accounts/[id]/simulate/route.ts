import { NextRequest, NextResponse } from "next/server";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { simulateSandboxAccountEvent } from "@/lib/server/instadm/accounts/service";
import type { SandboxSimulatedEventKind } from "@/lib/server/instadm/webhooks/sandbox-fixtures";

const VALID_SIM_KINDS = new Set<SandboxSimulatedEventKind>([
  "comment",
  "reel_comment",
  "ad_comment",
  "message",
  "story_reply",
  "postback",
  "quick_reply",
]);

export async function POST(
  request: NextRequest,
  context: RouteContext<"/api/instadm/sandbox/accounts/[id]/simulate">
) {
  try {
    verifySameOrigin(request);
    const { id } = await context.params;
    const body = await readBoundedJson(
      request,
      8_192,
      "Simulation payload must be a JSON object."
    );

    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : undefined;
    const rawKind =
      typeof body.kind === "string" ? body.kind.trim() : "";
    const kind = VALID_SIM_KINDS.has(rawKind as SandboxSimulatedEventKind)
      ? (rawKind as SandboxSimulatedEventKind)
      : null;
    if (!kind) {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "kind must be one of comment, reel_comment, ad_comment, message, story_reply, postback, or quick_reply."
      );
    }

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "inbox.reply",
    });

    const result = await simulateSandboxAccountEvent(ctx, id, {
      kind,
      username: typeof body.username === "string" ? body.username : "",
      text: typeof body.text === "string" ? body.text : "",
      mediaId: typeof body.mediaId === "string" ? body.mediaId : undefined,
      isStoryReply: body.isStoryReply === true,
      postbackPayload:
        typeof body.postbackPayload === "string"
          ? body.postbackPayload
          : undefined,
      postbackTitle:
        typeof body.postbackTitle === "string" ? body.postbackTitle : undefined,
      duplicateReplay: body.duplicateReplay === true,
    });

    return NextResponse.json(
      { ok: true, ...result },
      { status: 202, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
