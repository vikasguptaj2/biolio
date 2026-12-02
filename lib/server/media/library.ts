import "server-only";
import { articleImageIds } from "@/lib/blog-media";
import { createAdminClient } from "@/lib/supabase/admin";

type Item = Record<string, unknown>;
function record(value: unknown): Item {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Item : {};
}
function rows(value: unknown): Item[] {
  return Array.isArray(value) ? value.map(record) : [];
}

// Only inspect documented attachments in the visitor-visible version. A UUID
// anywhere else (for example inside the biography) never grants image access.
export function imageReferences(snapshot: unknown) {
  const site = record(snapshot);
  const profile = record(site.profile);
  const ids = new Set<string>();
  function add(id: unknown) { if (typeof id === "string") ids.add(id.toLowerCase()); }
  add(profile.avatar_media_id);
  add(profile.cover_media_id);
  for (const item of rows(site.gallery)) add(item.media_asset_id);
  for (const item of rows(site.collaborations)) add(item.logo_media_id);
  for (const item of rows(site.blog_posts)) {
    add(item.cover_media_id);
    for (const id of articleImageIds(item.content_json)) add(id);
  }
  return ids;
}

export async function liveImageReferences(db: ReturnType<typeof createAdminClient>, handle: string, workspaceId: string) {
  const { data, error } = await db.rpc("public_get_bio", { p_handle: handle });
  if (error) throw Error("Published image references are unavailable.");
  const bio = record(data);
  return imageReferences(bio.status === "ok" && bio.workspace_id === workspaceId ? bio.snapshot : null);
}

export async function getMediaLibrary(workspaceId: string, offset = 0, assetId?: string) {
  const db = createAdminClient();
  let assetQuery = db.from("media_assets").select("id,purpose,secure_url,format,width,height,alt_text,resource_type,bytes,created_at")
      .eq("workspace_id",workspaceId).eq("resource_type","image").in("lifecycle_state",["finalized","published"])
      .order("created_at",{ascending:false}).order("id").range(offset,offset+99);
  if (assetId) assetQuery = assetQuery.eq("id", assetId);
  const [assets, profile, gallery, blog, collaborations] = await Promise.all([
    assetQuery,
    db.from("bio_profiles").select("handle,is_published,avatar_media_id,cover_media_id").eq("workspace_id",workspaceId).maybeSingle(),
    db.from("bio_gallery_items").select("media_asset_id").eq("workspace_id",workspaceId),
    db.from("bio_blog_posts").select("cover_media_id,content_json").eq("workspace_id",workspaceId),
    db.from("bio_collaborations").select("logo_media_id").eq("workspace_id",workspaceId),
  ]);
  if ([assets, profile, gallery, blog, collaborations].some(result => result.error)) throw Error("Your media library could not be loaded.");
  const draft = imageReferences({profile:profile.data, gallery:gallery.data, blog_posts:blog.data, collaborations:collaborations.data});
  const live = profile.data?.is_published ? await liveImageReferences(db,profile.data.handle,workspaceId) : new Set<string>();
  return (assets.data || []).map(asset => ({...asset, usage: live.has(asset.id) ? "Used on live site" : draft.has(asset.id) ? "Used in draft" : "Unused"}));
}
