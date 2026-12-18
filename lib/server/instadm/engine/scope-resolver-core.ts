/**
 * Pure NEXT_POST scope matching & chronological selection helpers shared
 * between Next.js engine services and `node --test`.
 */

import type { AutomationDto } from "../../../instadm/automation-schemas";
import type { InstagramMediaItem } from "../providers/types";

export function isMediaPublishedAfterArm(
  media: Pick<InstagramMediaItem, "publishedAt"> | null | undefined,
  armedAtIso: string | null | undefined
): boolean {
  if (!media?.publishedAt || !armedAtIso) return false;
  const pubMs = Date.parse(media.publishedAt);
  const armMs = Date.parse(armedAtIso);
  if (!Number.isFinite(pubMs) || !Number.isFinite(armMs)) return false;
  return pubMs >= armMs;
}

export function filterPendingNextPostAutomations<
  T extends Pick<
    AutomationDto,
    "id" | "postScope" | "scopeResolvedAt" | "armedAt"
  >
>(automations: readonly T[]): T[] {
  return automations.filter(
    (a) => a.postScope === "NEXT_POST" && !a.scopeResolvedAt && Boolean(a.armedAt)
  );
}

/**
 * Sorts published media chronologically oldest-first and returns the first post
 * published at or after `armedAtIso` so sequential launches never skip the first post.
 */
export function findFirstMediaPublishedAfterArm(
  mediaItems: readonly InstagramMediaItem[],
  armedAtIso: string | null | undefined
): InstagramMediaItem | null {
  if (!armedAtIso) return null;
  const armMs = Date.parse(armedAtIso);
  if (!Number.isFinite(armMs)) return null;

  const validOrdered = mediaItems
    .map((item) => ({
      item,
      pubMs: item.publishedAt ? Date.parse(item.publishedAt) : Number.NaN,
    }))
    .filter((entry) => Number.isFinite(entry.pubMs))
    .sort((a, b) => a.pubMs - b.pubMs);

  const match = validOrdered.find((entry) => entry.pubMs >= armMs);
  return match ? match.item : null;
}
