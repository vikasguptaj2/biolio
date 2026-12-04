import "server-only";
import { cache } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { createPublicClient } from "@/lib/supabase/public";
import type { SnapshotBioPayload } from "@/components/bio/portfolio-site";

export const creatorHandlePattern = /^[a-z0-9][a-z0-9_-]{2,29}$/;
export interface PublicBio {
  status: string;
  handle: string;
  redirect_to?: string;
  workspace_id?: string;
  bio_profile_id?: string;
  version_number?: number;
  allow_indexing?: boolean;
  snapshot?: SnapshotBioPayload;
}

// Pure cookie-free handle lookup shared by Proxy (pre-stream 404 gate) and RSC render.
export async function fetchPublicBioByHandle(
  handle: string
): Promise<{ data: PublicBio | null; error: unknown }> {
  if (!creatorHandlePattern.test(handle)) return { data: null, error: null };
  const { data, error } = await createPublicClient().rpc("public_get_bio", { p_handle: handle });
  return { data: (data as PublicBio | null) ?? null, error };
}

// React memoizes only within the current request. A later request observes
// the new snapshot immediately after publish, unpublish or moderation.
export const getPublishedBio = cache(async (handle: string): Promise<PublicBio | null> => {
  if (!creatorHandlePattern.test(handle)) return null;
  await connection();
  const { data, error } = await fetchPublicBioByHandle(handle);
  if (error) throw new Error("Biolio could not load the published portfolio.");
  return data;
});

export async function resolvePublicBio(handle: string, suffix = "") {
  const bio = await getPublishedBio(handle);
  if (bio?.status === "redirect" && bio.redirect_to && creatorHandlePattern.test(bio.redirect_to) && bio.redirect_to !== handle) {
    // Alias reservations expire, so browsers must not permanently cache these redirects.
    redirect("/" + bio.redirect_to + suffix);
  }
  return bio?.status === "ok" && bio.snapshot ? { ...bio, snapshot: bio.snapshot } : null;
}

export { publicSiteOrigin } from "./site-origin";
