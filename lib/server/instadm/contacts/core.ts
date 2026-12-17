/**
 * Pure contact search normalization, keyset cursor builder, and DTO mappers
 * shared between Next.js contact services and `node --test` unit suites.
 */

import type {
  ContactDto,
  CursorPosition,
  ProviderModeFilter,
} from "../../../instadm/automation-schemas";

export interface ContactRowLike {
  id: string;
  workspace_id: string;
  connection_id: string;
  external_user_id: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  is_follower: boolean | null;
  first_seen_at: string;
  last_seen_at: string;
  last_interaction_at: string | null;
  interaction_count: number;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Strips leading `@` handles, trims, bounds length to 60 chars, and escapes
 * SQL LIKE wildcards (`\`, `%`, `_`) so ILIKE username searches remain literal.
 */
export function normalizeContactSearchQuery(
  raw: string | null | undefined
): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().replace(/^@+/, "").slice(0, 60).trim();
  if (!cleaned) return null;
  return cleaned.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Builds a deterministic compound keyset `.or(...)` filter for PostgREST using
 * strictly decoded ISO timestamp + UUID components.
 */
export function buildContactCursorFilter(cursor: CursorPosition): string {
  if (!UUID_RE.test(cursor.id)) {
    throw new Error("INVALID_CONTACT_CURSOR_ID");
  }
  const isoMs = Date.parse(cursor.sortAt);
  if (!Number.isFinite(isoMs)) {
    throw new Error("INVALID_CONTACT_CURSOR_TIMESTAMP");
  }
  const ts = new Date(isoMs).toISOString();
  return `last_seen_at.lt.${ts},and(last_seen_at.eq.${ts},id.lt.${cursor.id})`;
}

export function parseContactRowToDto(
  row: ContactRowLike,
  channelMeta?: {
    username: string | null;
    providerMode: ProviderModeFilter;
  } | null
): ContactDto {
  return {
    id: row.id,
    channelId: row.connection_id,
    channelUsername: channelMeta?.username ?? null,
    providerMode: channelMeta?.providerMode ?? "sandbox",
    externalId: row.external_user_id,
    username: row.username ?? null,
    displayName: row.display_name ?? null,
    avatarUrl: row.avatar_url ?? null,
    interactions: Number(row.interaction_count || 0),
    isFollower: row.is_follower ?? null,
    firstSeenAt: row.first_seen_at,
    lastInteractionAt: row.last_interaction_at ?? row.last_seen_at,
  };
}
