import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

interface BioProfileRow {
  id: string;
  workspace_id: string;
  handle: string;
  display_name: string;
  moderation_state: string;
  is_published: boolean;
  updated_at: string;
}

export async function GET() {
  try {
    await requireAdminPermission("bio.moderate", { stepUp: false });
    const query = createAdminClient().from("bio_profiles" as never) as unknown as {
      select: (columns: string) => {
        order: (column: string, options: { ascending: boolean }) => {
          limit: (count: number) => Promise<{ data: BioProfileRow[] | null; error: unknown }>;
        };
      };
    };
    const { data, error } = await query.select("id,workspace_id,handle,display_name,moderation_state,is_published,updated_at").order("updated_at", { ascending: false }).limit(200);
    if (error) throw new Error("Moderation queue is unavailable.");
    return NextResponse.json({ profiles: data || [] }, { headers: { "Cache-Control": "no-store" } });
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
    const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc("admin_moderate_bio_profile", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_profile_id: profileId,
      p_moderation_state: state,
      p_reason: reason,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "P0002" ? 404 : error.code === "22023" ? 422 : 500;
      return NextResponse.json({ error: { code: "MODERATION_UPDATE_REJECTED", message: error.message || "Moderation update was rejected." } }, { status, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
