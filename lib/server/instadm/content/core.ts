/**
 * Pure filtering, automation-linkage matching, safe URL guards, and builder
 * link builders for the standalone InstaDM Content workspace.
 *
 * Uses `import type` only so `node --test` and Next.js share exact logic.
 */

import type {
  AutomationDto,
  BufferPostDto,
} from "../../../instadm/automation-schemas";
import type { InstagramAccountDto } from "../accounts/service";
import type { InstagramMediaItem } from "../providers/types";

export interface ContentLinkedAutomation {
  id: string;
  name: string;
  status: AutomationDto["status"];
  matchKind: "specific" | "any_post";
  postScope: AutomationDto["postScope"];
}

export interface ContentMediaMatchSummary {
  specific: ContentLinkedAutomation[];
  catchAll: ContentLinkedAutomation[];
}

const STATUS_SORT_ORDER: Record<AutomationDto["status"], number> = {
  ACTIVE: 0,
  PAUSED: 1,
  DRAFT: 2,
};

export function isInstagramAccountNeedsReauth(
  acc: Pick<InstagramAccountDto, "status">
): boolean {
  return acc.status !== "connected";
}

export function pickDefaultInstagramAccountId(
  accounts: readonly Pick<InstagramAccountDto, "id" | "status" | "isPaused">[]
): string {
  if (accounts.length === 0) return "";
  const healthy = accounts.find(
    (acc) => acc.status === "connected" && !acc.isPaused
  );
  if (healthy) return healthy.id;
  const connected = accounts.find((acc) => acc.status === "connected");
  if (connected) return connected.id;
  return accounts[0].id;
}

export function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function isSafeMediaThumbnailUrl(
  raw: string | null | undefined
): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith("data:image/svg+xml;") ||
    trimmed.startsWith("data:image/png;") ||
    trimmed.startsWith("data:image/jpeg;") ||
    trimmed.startsWith("data:image/webp;")
  ) {
    return true;
  }
  return isSafeHttpUrl(trimmed);
}

/**
 * Matches comment automations belonging to `channelId` that target `mediaId`
 * directly (`SPECIFIC`, or resolved `NEXT_POST` / `BUFFER_POST`) or via `ANY` post scope.
 */
export function findLinkedAutomationsForMedia(
  mediaId: string,
  channelId: string,
  automations: readonly Pick<
    AutomationDto,
    "id" | "name" | "status" | "channelId" | "triggerType" | "postScope" | "mediaIds"
  >[]
): ContentMediaMatchSummary {
  const specific: ContentLinkedAutomation[] = [];
  const catchAll: ContentLinkedAutomation[] = [];

  for (const auto of automations) {
    if (auto.channelId !== channelId || auto.triggerType !== "COMMENT") {
      continue;
    }

    if (auto.postScope === "ANY") {
      catchAll.push({
        id: auto.id,
        name: auto.name,
        status: auto.status,
        matchKind: "any_post",
        postScope: auto.postScope,
      });
      continue;
    }

    if (Array.isArray(auto.mediaIds) && auto.mediaIds.includes(mediaId)) {
      specific.push({
        id: auto.id,
        name: auto.name,
        status: auto.status,
        matchKind: "specific",
        postScope: auto.postScope,
      });
    }
  }

  specific.sort(
    (a, b) =>
      STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status] ||
      a.name.localeCompare(b.name)
  );
  catchAll.sort(
    (a, b) =>
      STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status] ||
      a.name.localeCompare(b.name)
  );

  return { specific, catchAll };
}

export function filterContentMedia(
  items: readonly InstagramMediaItem[],
  search: string
): InstagramMediaItem[] {
  const q = search.trim().toLowerCase();
  if (!q) return [...items];

  return items.filter((item) => {
    const caption = (item.caption ?? "").toLowerCase();
    const id = item.id.toLowerCase();
    const type = (item.mediaType ?? "").toLowerCase();
    const link = (item.permalink ?? "").toLowerCase();
    return (
      caption.includes(q) ||
      id.includes(q) ||
      type.includes(q) ||
      link.includes(q)
    );
  });
}

export function filterBufferContentPosts(
  posts: readonly BufferPostDto[],
  search: string,
  channelNamesById?: ReadonlyMap<string, string>
): BufferPostDto[] {
  const q = search.trim().toLowerCase();
  if (!q) return [...posts];

  return posts.filter((post) => {
    const text = (post.text ?? "").toLowerCase();
    const id = post.id.toLowerCase();
    const status = (post.status ?? "").toLowerCase();
    const channelName = (channelNamesById?.get(post.channelId) ?? "").toLowerCase();
    return (
      text.includes(q) ||
      id.includes(q) ||
      status.includes(q) ||
      channelName.includes(q)
    );
  });
}

export function buildAutomationFromMediaHref(
  channelId: string,
  mediaId: string
): string {
  const params = new URLSearchParams();
  if (channelId.trim()) params.set("channelId", channelId.trim());
  if (mediaId.trim()) params.set("postId", mediaId.trim());
  return `/dashboard/automation/automations/new?${params.toString()}`;
}

export function buildAutomationFromBufferPostHref(
  bufferPostId: string,
  linkedChannelId?: string | null
): string {
  const params = new URLSearchParams();
  if (bufferPostId.trim()) params.set("bufferPostId", bufferPostId.trim());
  if (linkedChannelId && linkedChannelId.trim()) {
    params.set("channelId", linkedChannelId.trim());
  }
  return `/dashboard/automation/automations/new?${params.toString()}`;
}
