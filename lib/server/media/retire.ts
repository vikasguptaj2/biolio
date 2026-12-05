import type { CloudinaryDestroyResult } from "./cloudinary";

export interface StoredMediaAssetRow {
  id: string;
  workspace_id: string;
  cloudinary_public_id: string;
  resource_type: string;
  lifecycle_state: string;
}

export interface MediaAssetReferenceCheck {
  liveIds: Set<string>;
  draftIds: Set<string>;
}

export interface MediaRetirementDeps {
  findAsset(workspaceId: string, assetId: string): Promise<StoredMediaAssetRow | null>;
  findReferences(workspaceId: string): Promise<MediaAssetReferenceCheck>;
  markPendingDelete(workspaceId: string, assetId: string): Promise<boolean>;
  markDeleted(workspaceId: string, assetId: string): Promise<void>;
  destroyProviderAsset(publicId: string): Promise<CloudinaryDestroyResult>;
}

export type MediaRetirementResult =
  | { outcome: "not_found" }
  | { outcome: "in_use"; scope: "live" | "draft"; message: string }
  | { outcome: "conflict"; message: string }
  | { outcome: "deleted"; alreadyDeleted: boolean; providerDeleted: boolean }
  | { outcome: "pending_delete"; reason?: string };

export async function retireWorkspaceMediaAsset(
  deps: MediaRetirementDeps,
  workspaceId: string,
  assetId: string,
): Promise<MediaRetirementResult> {
  const normalizedAssetId = assetId.toLowerCase();
  const asset = await deps.findAsset(workspaceId, assetId);
  if (!asset || asset.resource_type !== "image") {
    return { outcome: "not_found" };
  }

  if (asset.lifecycle_state === "deleted") {
    return { outcome: "deleted", alreadyDeleted: true, providerDeleted: true };
  }

  if (asset.lifecycle_state !== "pending_delete") {
    if (!["finalized", "published"].includes(asset.lifecycle_state)) {
      return { outcome: "not_found" };
    }

    const refs = await deps.findReferences(workspaceId);
    if (refs.liveIds.has(normalizedAssetId)) {
      return {
        outcome: "in_use",
        scope: "live",
        message: "This image is still used on your live published website. Remove it from your site and publish changes before deleting it.",
      };
    }
    if (refs.draftIds.has(normalizedAssetId)) {
      return {
        outcome: "in_use",
        scope: "draft",
        message: "This image is still used in your website or article draft. Detach or remove it from the draft before deleting it.",
      };
    }

    const marked = await deps.markPendingDelete(workspaceId, asset.id);
    if (!marked) {
      const latest = await deps.findAsset(workspaceId, asset.id);
      if (latest?.lifecycle_state === "deleted") {
        return { outcome: "deleted", alreadyDeleted: true, providerDeleted: true };
      }
      if (latest?.lifecycle_state !== "pending_delete") {
        return {
          outcome: "conflict",
          message: "This image state changed while preparing deletion. Reload your media library and retry.",
        };
      }
    }
  }

  const destroyed = await deps.destroyProviderAsset(asset.cloudinary_public_id);
  if (!destroyed.ok) {
    return { outcome: "pending_delete", reason: destroyed.reason };
  }

  await deps.markDeleted(workspaceId, asset.id);
  return { outcome: "deleted", alreadyDeleted: false, providerDeleted: true };
}
