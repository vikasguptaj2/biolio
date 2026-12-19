/**
 * Pure audit-log cursor, action filtering, metadata sanitization, and
 * human-readable action mapping helpers for Stage 8.8 Workspace Settings.
 *
 * Uses `import type` only so `node --test` and Next.js share exact parity.
 */

import type { CursorPageDto } from "../../../instadm/automation-schemas";

export interface AuditActorDto {
  id: string | null;
  fullName: string | null;
  email: string | null;
}

export interface AuditLogItemDto {
  id: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  summaryKey: string;
  actor: AuditActorDto;
  metadata: Record<string, string | number | boolean | null>;
  createdAt: string;
}

export type AuditLogPageDto = CursorPageDto<AuditLogItemDto>;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AUDIT_ACTION_FILTER_RE = /^[a-z0-9._-]{1,64}$/i;

const SENSITIVE_META_KEY_RE =
  /(token|secret|password|apikey|api_key|cipher|signature|hash|cookie|authorization|ip_hmac|raw)/i;

export function clampAuditLimit(
  raw: string | number | null | undefined,
  fallback = 25
): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim()
        ? Number(raw.trim())
        : fallback;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Math.trunc(num), 1), 50);
}

export function normalizeAuditActionFilter(
  raw: unknown
): { ok: true; prefix: string | null } | { ok: false; message: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, prefix: null };
  }
  const cleaned = String(raw).trim().toLowerCase();
  if (!cleaned || cleaned === "all") {
    return { ok: true, prefix: null };
  }
  if (!AUDIT_ACTION_FILTER_RE.test(cleaned)) {
    return { ok: false, message: "Invalid audit action filter." };
  }
  return { ok: true, prefix: cleaned };
}

export function encodeAuditCursor(createdAtIso: string, id: string): string {
  const payload = JSON.stringify({ c: createdAtIso, i: id });
  const bytes = new TextEncoder().encode(payload);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function decodeAuditCursor(
  rawCursor: string | null | undefined
): { sortAt: string; id: string } | null {
  if (typeof rawCursor !== "string") return null;
  const hex = rawCursor.trim();
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  try {
    const bytes = new Uint8Array(hex.length / 2);
    for (let idx = 0; idx < bytes.length; idx += 1) {
      bytes[idx] = Number.parseInt(hex.slice(idx * 2, idx * 2 + 2), 16);
    }
    const decoded = JSON.parse(new TextDecoder().decode(bytes)) as {
      c?: unknown;
      i?: unknown;
    };
    if (
      typeof decoded.c !== "string" ||
      typeof decoded.i !== "string" ||
      !UUID_RE.test(decoded.i) ||
      !Number.isFinite(Date.parse(decoded.c))
    ) {
      return null;
    }
    return {
      sortAt: new Date(Date.parse(decoded.c)).toISOString(),
      id: decoded.i,
    };
  } catch {
    return null;
  }
}

export function buildAuditCursorFilter(cursor: {
  sortAt: string;
  id: string;
}): string {
  if (!UUID_RE.test(cursor.id) || !Number.isFinite(Date.parse(cursor.sortAt))) {
    throw new Error("INVALID_AUDIT_CURSOR");
  }
  const ts = new Date(Date.parse(cursor.sortAt)).toISOString();
  return `created_at.lt.${ts},and(created_at.eq.${ts},id.lt.${cursor.id})`;
}

export function sanitizeAuditMetadata(
  raw: unknown
): Record<string, string | number | boolean | null> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const clean: Record<string, string | number | boolean | null> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || SENSITIVE_META_KEY_RE.test(k)) {
      continue;
    }
    if (v === null) {
      clean[k] = null;
    } else if (typeof v === "boolean" || typeof v === "number") {
      if (typeof v === "number" && !Number.isFinite(v)) continue;
      clean[k] = v;
    } else if (typeof v === "string") {
      clean[k] = v.length > 140 ? `${v.slice(0, 140)}…` : v;
    }
  }
  return clean;
}

const KNOWN_ACTION_SUMMARY_KEYS: Record<string, string> = {
  "workspace.created": "workspaceCreated",
  "workspace.updated": "workspaceRenamed",
  "workspace.renamed": "workspaceRenamed",
  "workspace.closed": "workspaceClosed",
  "workspace.ownership_transferred": "ownershipTransferred",
  "workspace.notifications_updated": "notificationsUpdated",
  "member.invited": "memberInvited",
  "member.invitation_resent": "invitationResent",
  "member.invitation_revoked": "invitationRevoked",
  "member.joined": "memberJoined",
  "member.role_changed": "memberRoleUpdated",
  "member.role_updated": "memberRoleUpdated",
  "member.removed": "memberRemoved",
  "member.left": "memberLeft",
  "channel.connected": "channelConnected",
  "channel.reconnected": "channelReconnected",
  "channel.paused": "channelPaused",
  "channel.resumed": "channelResumed",
  "channel.token_refreshed": "channelRefreshed",
  "channel.webhook_subscribed": "webhookSubscribed",
  "channel.webhook_subscribe_failed": "webhookSubscribeFailed",
  "channel.needs_reauth": "channelNeedsReauth",
  "channel.disconnected": "channelDisconnected",
  "automation.created": "automationCreated",
  "automation.updated": "automationUpdated",
  "automation.activated": "automationActivated",
  "automation.paused": "automationPaused",
  "automation.duplicated": "automationDuplicated",
  "automation.deleted": "automationDeleted",
  "inbox.message_sent": "inboxMessageSent",
  "buffer.connected": "bufferConnected",
  "buffer.disconnected": "bufferDisconnected",
  "buffer.organization_selected": "bufferOrgSelected",
  "delivery.reconciled": "deliveryReconciled",
  "delivery.action_canceled": "deliveryActionCanceled",
};

export function resolveAuditSummaryKey(action: string): string {
  const key = String(action || "").trim();
  return KNOWN_ACTION_SUMMARY_KEYS[key] ?? "generic";
}
