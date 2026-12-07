import type { CloudinaryDestroyResult } from "./cloudinary";

export type BeginMediaRetirementOutcome =
  | { outcome: "not_found" }
  | { outcome: "in_use"; scope: "live" | "draft"; message: string }
  | { outcome: "conflict"; message: string }
  | { outcome: "deleted"; alreadyDeleted: boolean; providerDeleted: boolean }
  | { outcome: "marked_pending_delete"; id: string; cloudinary_public_id: string };

export interface AtomicMediaRetirementDeps {
  beginRetirement(workspaceId: string, assetId: string): Promise<BeginMediaRetirementOutcome>;
  completeRetirement(workspaceId: string, assetId: string): Promise<void>;
  destroyProviderAsset(publicId: string): Promise<CloudinaryDestroyResult>;
}

export type MediaRetirementResult =
  | { outcome: "not_found" }
  | { outcome: "in_use"; scope: "live" | "draft"; message: string }
  | { outcome: "conflict"; message: string }
  | {
      outcome: "deleted";
      removedFromLibrary: true;
      alreadyDeleted: boolean;
      providerDeleted: true;
    }
  | {
      outcome: "pending_delete";
      removedFromLibrary: true;
      providerDeleted: false;
      reason?: string;
    };

export async function retireWorkspaceMediaAsset(
  deps: AtomicMediaRetirementDeps,
  workspaceId: string,
  assetId: string,
): Promise<MediaRetirementResult> {
  const prep = await deps.beginRetirement(workspaceId, assetId);

  if (prep.outcome === "not_found") {
    return { outcome: "not_found" };
  }
  if (prep.outcome === "in_use") {
    return { outcome: "in_use", scope: prep.scope, message: prep.message };
  }
  if (prep.outcome === "conflict") {
    return { outcome: "conflict", message: prep.message };
  }
  if (prep.outcome === "deleted") {
    return {
      outcome: "deleted",
      removedFromLibrary: true,
      alreadyDeleted: prep.alreadyDeleted,
      providerDeleted: true,
    };
  }

  const destroyed = await deps.destroyProviderAsset(prep.cloudinary_public_id);
  if (!destroyed.ok) {
    return {
      outcome: "pending_delete",
      removedFromLibrary: true,
      providerDeleted: false,
      reason: destroyed.reason,
    };
  }

  await deps.completeRetirement(workspaceId, prep.id);
  return {
    outcome: "deleted",
    removedFromLibrary: true,
    alreadyDeleted: false,
    providerDeleted: true,
  };
}
