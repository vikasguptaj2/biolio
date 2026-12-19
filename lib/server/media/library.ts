import "server-only";
import { articleImageIds } from "@/lib/blog-media";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  BIO_MEDIA_PURPOSES,
  destroyCloudinaryAuthenticatedAsset,
} from "./cloudinary";
import { retireWorkspaceMediaAsset, type BeginMediaRetirementOutcome } from "./retire";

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
  const { data, error } = await db.rpc("get_workspace_media_references", {
    p_workspace_id: workspaceId,
  });
  if (error) {
    throw new Error("Your media library references could not be loaded.");
  }
  const payload = record(data);
  const toIdSet = (list: unknown) =>
    new Set(
      Array.isArray(list)
        ? list.filter((value): value is string => typeof value === "string").map((value) => value.toLowerCase())
        : [],
    );

  return {
    draftIds: toIdSet(payload.draftIds),
    liveIds: toIdSet(payload.liveIds),
  };
}

export async function getMediaLibrary(workspaceId: string, offset = 0, assetId?: string) {
  const db = createAdminClient();
  let assetQuery = db.from("media_assets").select("id,purpose,secure_url,format,width,height,alt_text,resource_type,bytes,created_at")
      .eq("workspace_id",workspaceId).eq("resource_type","image").in("lifecycle_state",["finalized","published"])
      .in("purpose", [...BIO_MEDIA_PURPOSES])
      .order("created_at",{ascending:false}).order("id").range(offset,offset+99);
  if (assetId) assetQuery = assetQuery.eq("id", assetId);
  const [assets, refs] = await Promise.all([
    assetQuery,
    resolveWorkspaceImageReferences(db, workspaceId),
  ]);
  if (assets.error) throw Error("Your media library could not be loaded.");
  return (assets.data || []).map(asset => ({
    ...asset,
    usage: (refs.liveIds.has(asset.id.toLowerCase())
      ? "Used on live site"
      : refs.draftIds.has(asset.id.toLowerCase())
        ? "Used in draft"
        : "Unused") as "Used on live site" | "Used in draft" | "Unused",
  }));
}

export async function retireMediaAssetForWorkspace(workspaceId: string, assetId: string) {
  const db = createAdminClient();
  return retireWorkspaceMediaAsset(
    {
      async beginRetirement(wsId, targetId): Promise<BeginMediaRetirementOutcome> {
        const { data, error } = await db.rpc("begin_media_asset_retirement", {
          p_workspace_id: wsId,
          p_asset_id: targetId,
        });
        if (error || !data || typeof data !== "object" || Array.isArray(data)) {
          throw new Error("Could not prepare media asset for deletion.");
        }
        const row = data as Record<string, unknown>;
        if (row.outcome === "deleted") {
          return {
            outcome: "deleted",
            alreadyDeleted: Boolean(row.alreadyDeleted),
            providerDeleted: Boolean(row.providerDeleted),
          };
        }
        if (row.outcome === "in_use") {
          return {
            outcome: "in_use",
            scope: row.scope === "live" ? "live" : "draft",
            message: typeof row.message === "string" ? row.message : "This image is still referenced on your website.",
          };
        }
        if (row.outcome === "marked_pending_delete" && typeof row.id === "string" && typeof row.cloudinary_public_id === "string") {
          return {
            outcome: "marked_pending_delete",
            id: row.id,
            cloudinary_public_id: row.cloudinary_public_id,
          };
        }
        return { outcome: "not_found" };
      },
      async completeRetirement(wsId, targetId) {
        const { error } = await db.rpc("complete_media_asset_retirement", {
          p_workspace_id: wsId,
          p_asset_id: targetId,
        });
        if (error) {
          throw new Error("Could not finalize media asset deletion.");
        }
      },
      destroyProviderAsset(publicId) {
        return destroyCloudinaryAuthenticatedAsset(publicId);
      },
    },
    workspaceId,
    assetId,
  );
}
