import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, adminRpcErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { normalizeDatabaseSearchTerm } from "@/lib/search-term";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

const PAGE_SIZE = 50;

export async function GET(request: NextRequest) {
  try {
    await requireAdminPermission("bio.moderate", { stepUp: false });
    const rawSearch = (request.nextUrl.searchParams.get("q") || "").trim();
    const term = normalizeDatabaseSearchTerm(rawSearch);
    const parsedPage = Number.parseInt(request.nextUrl.searchParams.get("page") || "1", 10);
    const page = Number.isFinite(parsedPage) ? Math.min(Math.max(parsedPage, 1), 10_000) : 1;
    const offset = (page - 1) * PAGE_SIZE;

    if (rawSearch && !term) {
      return NextResponse.json({ profiles: [], page, hasMore: false }, { headers: { "Cache-Control": "no-store" } });
    }

    let query = createAdminClient()
      .from("bio_profiles")
      .select("id,workspace_id,handle,display_name,moderation_state,is_published,updated_at");
    if (term) {
      const pattern = `"*${term}*"`;
      query = query.or(`handle.ilike.${pattern},display_name.ilike.${pattern}`);
    }
    const { data, error } = await query
      .order("updated_at", { ascending: false })
      .range(offset, offset + PAGE_SIZE);
    if (error) throw new Error("Moderation queue is unavailable.");
    const allRows = data || [];
    const hasMore = allRows.length > PAGE_SIZE;
    return NextResponse.json(
      { profiles: allRows.slice(0, PAGE_SIZE), page, hasMore },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("bio.moderate");
    const body = await readAdminJson(request, 8_192);
    const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
    const state = typeof body.moderationState === "string" ? body.moderationState : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!/^[0-9a-f-]{36}$/i.test(profileId) || !["normal", "soft_hidden", "restricted"].includes(state) || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Choose a moderation state and provide a reason of at least five characters." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    const { data, error } = await createAdminClient().rpc("admin_moderate_bio_profile", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_profile_id: profileId,
      p_moderation_state: state,
      p_reason: reason,
    });
    if (error) {
      return adminRpcErrorResponse(error, "MODERATION_UPDATE_REJECTED", "Moderation update was rejected.");
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
