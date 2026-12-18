import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { listWorkspaceContacts } from "@/lib/server/instadm/contacts/service";

export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const workspaceId = sp.get("workspaceId")?.trim() || undefined;
    const channelId = sp.get("channelId")?.trim() || undefined;
    const search = sp.get("search")?.trim() || undefined;
    const cursor = sp.get("cursor")?.trim() || undefined;
    const limit = sp.get("limit")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "contacts.read",
    });

    const page = await listWorkspaceContacts(ctx, {
      channelId,
      search,
      cursor,
      limit,
    });

    return NextResponse.json(
      { ok: true, workspaceId: ctx.workspaceId, mode: ctx.mode, ...page },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
