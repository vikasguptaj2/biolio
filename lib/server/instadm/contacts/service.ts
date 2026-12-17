import "server-only";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import {
  clampPageLimit,
  decodeCursor,
  encodeCursor,
  type ContactDto,
  type CursorPageDto,
  type DeliveryTriggerKind,
  type ProviderModeFilter,
} from "@/lib/instadm/automation-schemas";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  buildContactCursorFilter,
  normalizeContactSearchQuery,
  parseContactRowToDto,
  type ContactRowLike,
} from "@/lib/server/instadm/contacts/core";
import { assertConnectionMatchesOperatingMode } from "@/lib/server/instadm/providers/registry";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TouchContactInput {
  workspaceId: string;
  connectionId: string;
  externalUserId: string;
  username?: string | null;
  displayName?: string | null;
  avatarUrl?: string | null;
  isFollower?: boolean | null;
  interactionType?: DeliveryTriggerKind | null;
  countInteraction?: boolean;
  providerMode?: ProviderModeFilter;
  channelUsername?: string | null;
}

/**
 * Atomically upserts/refreshes a contact via `instadm_touch_contact`.
 * Passing `isFollower: null | undefined` preserves any previously recorded
 * follower state in Postgres (`COALESCE(p_is_follower, instadm_contacts.is_follower)`).
 */
export async function touchContact(
  input: TouchContactInput
): Promise<ContactDto> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_touch_contact", {
    p_workspace_id: input.workspaceId,
    p_connection_id: input.connectionId,
    p_external_user_id: input.externalUserId,
    p_username: input.username ?? undefined,
    p_display_name: input.displayName ?? undefined,
    p_avatar_url: input.avatarUrl ?? undefined,
    p_is_follower:
      typeof input.isFollower === "boolean" ? input.isFollower : undefined,
    p_interaction_type: input.interactionType ?? undefined,
    p_count_interaction: input.countInteraction ?? true,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new RouteAccessError(
      500,
      "CONTACT_TOUCH_FAILED",
      `Failed to update Instagram contact: ${error?.message || "Invalid response."}`
    );
  }

  const obj = data as Record<string, unknown>;
  if (obj.ok !== true || !obj.contact || typeof obj.contact !== "object") {
    throw new RouteAccessError(
      500,
      "CONTACT_TOUCH_FAILED",
      "Could not record contact interaction."
    );
  }

  return parseContactRowToDto(
    obj.contact as ContactRowLike,
    input.providerMode
      ? {
          username: input.channelUsername ?? null,
          providerMode: input.providerMode,
        }
      : null
  );
}

export async function listWorkspaceContacts(
  ctx: InstadmAuthorizedContext,
  options?: {
    channelId?: string | null;
    search?: string | null;
    cursor?: string | null;
    limit?: string | number | null;
    providerMode?: ProviderModeFilter | null;
  }
): Promise<CursorPageDto<ContactDto>> {
  const targetMode =
    options?.providerMode ?? operatingModeToProviderModeStrict(ctx.mode);
  if (!targetMode) {
    return { items: [], nextCursor: null, hasMore: false };
  }

  if (options?.providerMode) {
    assertConnectionMatchesOperatingMode(ctx.mode, options.providerMode);
  }

  let cursorPos = null;
  if (typeof options?.cursor === "string" && options.cursor.trim() !== "") {
    cursorPos = decodeCursor(options.cursor);
    if (!cursorPos || !UUID_RE.test(cursorPos.id)) {
      throw new RouteAccessError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
    }
  }

  if (options?.channelId) {
    const chTrimmed = options.channelId.trim();
    if (!UUID_RE.test(chTrimmed)) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid channelId filter.");
    }
  }

  const limit = clampPageLimit(options?.limit, 25, 50);
  const searchPattern = normalizeContactSearchQuery(options?.search);

  const adminDb = createAdminClient();
  const { data: conns, error: connErr } = await adminDb
    .from("instagram_connections")
    .select("id, ig_username, provider_mode")
    .eq("workspace_id", ctx.workspaceId)
    .eq("provider_mode", targetMode);

  if (connErr) {
    throw new RouteAccessError(500, "CHANNEL_LOOKUP_FAILED", "Could not load workspace channels.");
  }

  const connMap = new Map<
    string,
    { username: string | null; providerMode: ProviderModeFilter }
  >();
  for (const c of conns || []) {
    const mode: ProviderModeFilter =
      c.provider_mode === "live" ? "live" : "sandbox";
    connMap.set(c.id, { username: c.ig_username, providerMode: mode });
  }

  const targetChannelIds = options?.channelId
    ? connMap.has(options.channelId.trim())
      ? [options.channelId.trim()]
      : []
    : [...connMap.keys()];

  if (targetChannelIds.length === 0) {
    return { items: [], nextCursor: null, hasMore: false };
  }

  let query = adminDb
    .from("instadm_contacts")
    .select(
      "id, workspace_id, connection_id, external_user_id, username, display_name, avatar_url, is_follower, first_seen_at, last_seen_at, last_interaction_at, interaction_count"
    )
    .eq("workspace_id", ctx.workspaceId)
    .in("connection_id", targetChannelIds)
    .order("last_seen_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (searchPattern) {
    query = query.ilike("username", `%${searchPattern}%`);
  }

  if (cursorPos) {
    query = query.or(buildContactCursorFilter(cursorPos));
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new RouteAccessError(500, "CONTACTS_QUERY_FAILED", "Could not list contacts.");
  }

  const list = rows || [];
  const hasMore = list.length > limit;
  const pageRows = list.slice(0, limit);
  const lastRow = pageRows.at(-1);

  return {
    items: pageRows.map((row) =>
      parseContactRowToDto(
        row as ContactRowLike,
        connMap.get(row.connection_id) ?? null
      )
    ),
    nextCursor:
      hasMore && lastRow ? encodeCursor(lastRow.last_seen_at, lastRow.id) : null,
    hasMore,
  };
}
