import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { createPublicClient } from "@/lib/supabase/public";

// Request-scoped. A draft handle alone does not establish a visitor URL.
export const getDashboardPortfolio = cache(async (workspaceId: string) => {
  const db = await createClient();
  const { data: profile, error } = await db.from("bio_profiles")
    .select("id,handle,display_name,template_id,is_published,current_published_version_id,moderation_state")
    .eq("workspace_id", workspaceId).maybeSingle();
  if (error || !profile) return { profile: null, liveHandle: null, unavailable: true };
  if (!profile.is_published || !profile.current_published_version_id || profile.moderation_state !== "normal") {
    return { profile, liveHandle: null, unavailable: false };
  }
  const { data, error: publicError } = await createPublicClient().rpc("public_get_bio", { p_handle: profile.handle });
  const bio = data as { status?: string; workspace_id?: string; handle?: string } | null;
  return {
    profile,
    liveHandle: bio?.status === "ok" && bio.workspace_id === workspaceId ? profile.handle : null,
    unavailable: Boolean(publicError),
  };
});
