import { readBoundedText } from "@/lib/server/http/bounded-body";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getPublishedBio, publicSiteOrigin } from "@/lib/server/bio/public";
import { handleRouteError, requireWorkspaceAccess, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";

type PublicationResult = {
  ok: boolean; code?: string; message?: string; handle: string;
  published: boolean; draft_version: number; published_draft_version: number | null; version_number: number | null;
};

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const access = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
    const text = await readBoundedText(request, 1024);
    let input;
    try { input = JSON.parse(text); } catch { throw new RouteAccessError(400, "INVALID_BODY", "A valid publication request is required."); }
    if (!input || !["publish", "unpublish"].includes(input.action) || !Number.isSafeInteger(input.expectedDraftVersion) ||
        input.expectedDraftVersion < 1 || typeof input.requestId !== "string" || !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(input.requestId)) {
      throw new RouteAccessError(422, "INVALID_PUBLICATION", "Reload your draft and try publishing again.");
    }
    const { data, error } = await createAdminClient().rpc("change_bio_publication", {
      p_workspace_id: access.workspaceId,
      p_actor_id: access.userId,
      p_expected_version: input.expectedDraftVersion,
      p_action: input.action,
      p_request_id: input.requestId,
    });
    if (error || !data) throw new RouteAccessError(error?.code === "42501" ? 403 : 503, "PUBLICATION_FAILED", "Publication could not be confirmed. Retry the same action.");
    const result = data as PublicationResult;
    if (!result.ok) {
      const status = result.code === "EMPTY_SITE" ? 422 : result.code === "MODERATED" ? 403 : result.code === "PUBLISHING_PAUSED" ? 503 : 409;
      throw new RouteAccessError(status, result.code || "PUBLICATION_CONFLICT", result.message || "Reload the editor and try again.");
    }
    let publicUrl: string | null = null;
    if (result.published) {
      const live = await getPublishedBio(result.handle).catch(() => {
        throw new RouteAccessError(503, "VERIFY_PUBLICATION", "The public link could not be verified. Retry to check this publication.");
      });
      if (live?.status !== "ok" || live.workspace_id !== access.workspaceId || live.version_number !== result.version_number) {
        throw new RouteAccessError(409, "PUBLICATION_CHANGED", "The live site has changed. Reload the editor for its current link.");
      }
      publicUrl = new URL("/" + result.handle, publicSiteOrigin(request.nextUrl.origin)).href;
    }
    return NextResponse.json({ ...result, publicUrl }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return handleRouteError(error); }
}
