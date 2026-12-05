import "server-only";
import { articleImageIds } from "@/lib/blog-media";
import { createAdminClient } from "@/lib/supabase/admin";
import { destroyCloudinaryAuthenticatedAsset } from "./cloudinary";
import { retireWorkspaceMediaAsset } from "./retire";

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

export async function resolveWorkspaceImageReferences(
  db: ReturnType<typeof createAdminClient>,
  workspaceId: string,
) {
  const [profile, gallery, blog, collaborations] = await Promise.all([
    db
      .from("bio_profiles")
      .select("handle,is_published,current_published_version_id,avatar_media_id,cover_media_id")
      .eq("workspace_id", workspaceId)
      .maybeSingle(),
    db.from("bio_gallery_items").select("media_asset_id").eq("workspace_id", workspaceId),
    db.from("bio_blog_posts").select("cover_media_id,content_json").eq("workspace_id", workspaceId),
    db.from("bio_collaborations").select("logo_media_id").eq("workspace_id", workspaceId),
  ]);
  if ([profile, gallery, blog, collaborations].some((result) => result.error)) {
    throw new Error("Your media library could not be loaded.");
  }

  const draftIds = imageReferences({
    profile: profile.data,
    gallery: gallery.data,
    blog_posts: blog.data,
    collaborations: collaborations.data,
  });

  const liveIds = new Set<string>();
  if (profile.data?.is_published) {
    const publicRefs = await liveImageReferences(db, profile.data.handle, workspaceId);
    for (const id of publicRefs) liveIds.add(id);

    if (profile.data.current_published_version_id) {
      const versionResult = await db
        .from("bio_published_versions")
        .select("snapshot_payload")
        .eq("id", profile.data.current_published_version_id)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (versionResult.error) {
        throw new Error("Published image references are unavailable.");
      }
      if (versionResult.data?.snapshot_payload) {
        for (const id of imageReferences(versionResult.data.snapshot_payload)) {
          liveIds.add(id);
        }
      }
    }
  }

  return { draftIds, liveIds };
}

export async function getMediaLibrary(workspaceId: string, offset = 0, assetId?: string) {
  const db = createAdminClient();
  let assetQuery = db.from("media_assets").select("id,purpose,secure_url,format,width,height,alt_text,resource_type,bytes,created_at")
      .eq("workspace_id",workspaceId).eq("resource_type","image").in("lifecycle_state",["finalized","published"])
      .order("created_at",{ascending:false}).order("id").range(offset,offset+99);
  if (assetId) assetQuery = assetQuery.eq("id", assetId);
  const [assets, refs] = await Promise.all([
    assetQuery,
    resolveWorkspaceImageReferences(db, workspaceId),
  ]);
  if (assets.error) throw Error("Your media library could not be loaded.");
  return (assets.data || []).map(asset => ({
    ...asset,
    usage: refs.liveIds.has(asset.id.toLowerCase())
      ? "Used on live site"
      : refs.draftIds.has(asset.id.toLowerCase())
        ? "Used in draft"
        : "Unused",
  }));
}

export async function retireMediaAssetForWorkspace(workspaceId: string, assetId: string) {
  const db = createAdminClient();
  return retireWorkspaceMediaAsset(
    {
      async findAsset(wsId, targetId) {
        const { data, error } = await db
          .from("media_assets")
          .select("id,workspace_id,cloudinary_public_id,resource_type,lifecycle_state")
          .eq("id", targetId)
          .eq("workspace_id", wsId)
          .maybeSingle();
        if (error) throw new Error("Media asset lookup failed.");
        return data;
      },
      async findReferences(wsId) {
        return resolveWorkspaceImageReferences(db, wsId);
      },
      async markPendingDelete(wsId, targetId) {
        const { data, error } = await db
          .from("media_assets")
          .update({ lifecycle_state: "pending_delete", updated_at: new Date().toISOString() })
          .eq("id", targetId)
          .eq("workspace_id", wsId)
          .in("lifecycle_state", ["finalized", "published"])
          .select("id")
          .maybeSingle();
        if (error) throw new Error("Could not mark media asset for deletion.");
        return Boolean(data?.id);
      },
      async markDeleted(wsId, targetId) {
        const { error } = await db
          .from("media_assets")
          .update({ lifecycle_state: "deleted", updated_at: new Date().toISOString() })
          .eq("id", targetId)
          .eq("workspace_id", wsId)
          .eq("lifecycle_state", "pending_delete");
        if (error) throw new Error("Could not finalize media asset deletion.");
      },
      destroyProviderAsset(publicId) {
        return destroyCloudinaryAuthenticatedAsset(publicId);
      },
    },
    workspaceId,
    assetId,
  );
}
