import crypto from "node:crypto";
import type {
  NormalizedWebhookEvent,
  WebhookEventKind,
  WebhookIgnoreReason,
  WebhookProviderMode,
} from "./types";

export interface InboundDedupIdentity {
  dedupKey: string;
  idSource: "external_id" | "content_hash";
  contentHash: string;
}

function stableEventContentDigest(event: NormalizedWebhookEvent): string {
  const parts = {
    channel: event.channel,
    kind: event.kind,
    externalAccountId: event.externalAccountId,
    senderExternalId: event.senderExternalId,
    eventOccurredAt: event.eventOccurredAt,
    textOrPayload:
      event.kind === "postback"
        ? `${event.source}:${event.payload}`
        : event.text,
    mediaOrStory:
      event.kind === "comment"
        ? `${event.mediaId}:${event.parentId || ""}`
        : event.kind === "story_reply"
          ? event.storyId
          : "",
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex");
}

/**
 * Generates a deterministic, collision-resistant dedup-key suffix from an external
 * event identifier without lossy truncation:
 * - Single-line identifiers <= 180 chars retain `id:<trimmed>` for backward compatibility
 *   with existing persisted `instadm_inbound_events` rows.
 * - Longer identifiers (> 180 chars) or values containing whitespace use
 *   `idh:<safePrefix48>:<sha256(trimmed)>` so full identifier entropy is preserved.
 */
export function buildLosslessExternalIdKeySegment(rawExtId: string): string {
  const trimmed = rawExtId.trim();
  const hasWhitespace = /[\s\r\n]/.test(trimmed);
  if (!hasWhitespace && trimmed.length <= 180) {
    return `id:${trimmed}`;
  }
  const safePrefix = trimmed.replace(/[\s\r\n]+/g, "_").slice(0, 48);
  const fullDigest = crypto.createHash("sha256").update(trimmed, "utf8").digest("hex");
  return `idh:${safePrefix}:${fullDigest}`;
}

/**
 * Generates an immutable deduplication key scoped by channel, provider mode
 * (`live` vs `sandbox`), resolved connection ID, event kind, and stable external
 * event identifier (falling back cleanly to a canonical SHA-256 content hash
 * when Meta omits an event ID/mid).
 */
export function buildInboundDedupKey(params: {
  providerMode: WebhookProviderMode;
  connectionId: string | null;
  event: NormalizedWebhookEvent;
}): InboundDedupIdentity {
  const contentHash = stableEventContentDigest(params.event);
  const scope = `${params.event.channel}:${params.providerMode}:${
    params.connectionId || "unknown"
  }:${params.event.kind}`;

  const rawExtId = params.event.externalEventId?.trim() || "";
  if (rawExtId) {
    return {
      dedupKey: `${scope}:${buildLosslessExternalIdKeySegment(rawExtId)}`,
      idSource: "external_id",
      contentHash,
    };
  }

  return {
    dedupKey: `${scope}:hash:${contentHash.slice(0, 32)}`,
    idSource: "content_hash",
    contentHash,
  };
}

/**
 * Builds a collision-resistant deduplication key for ignored/diagnostic webhook
 * records, reusing the exact same lossless external-ID key builder.
 */
export function buildDiagnosticIgnoredDedupKey(params: {
  providerMode: WebhookProviderMode;
  connectionId: string | null;
  reason: WebhookIgnoreReason;
  externalAccountId: string | null;
  externalEventId: string | null;
  eventKind: WebhookEventKind;
  summary: Record<string, unknown>;
}): string {
  const scope = `instagram:${params.providerMode}:${
    params.connectionId || "unknown"
  }:${params.eventKind}:ignored:${params.reason}`;
  const rawExtId = params.externalEventId?.trim() || "";
  if (rawExtId) {
    return `${scope}:${buildLosslessExternalIdKeySegment(rawExtId)}`;
  }
  const digest = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        extAcc: params.externalAccountId,
        reason: params.reason,
        summary: params.summary,
      }),
      "utf8"
    )
    .digest("hex")
    .slice(0, 24);
  return `${scope}:hash:${digest}`;
}

function sanitizeBriefText(value: string | null | undefined, maxLen = 80): string | null {
  if (!value) return null;
  const redacted = value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/IGAA[A-Za-z0-9_-]{12,}/g, "[TOKEN_REDACTED]")
    .replace(/EAA[A-Za-z0-9_-]{12,}/g, "[TOKEN_REDACTED]")
    .trim();
  if (!redacted) return null;
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen - 1)}…` : redacted;
}

/**
 * Builds a minimal, sanitized diagnostic summary stored separately from the
 * restricted raw webhook `payload` column so workspace members can inspect
 * event health safely without touching raw Meta webhook blobs.
 */
export function buildSanitizedEventSummary(
  event: NormalizedWebhookEvent
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    channel: event.channel,
    kind: event.kind,
    senderUsername: event.senderUsername,
    senderIdSuffix: event.senderExternalId.slice(-6),
    eventOccurredAt: event.eventOccurredAt,
  };

  if (event.kind === "comment") {
    return {
      ...base,
      mediaId: event.mediaId,
      mediaProductType: event.mediaProductType,
      isAdComment: Boolean(event.adId || event.originalMediaId),
      hasParentComment: Boolean(event.parentId),
      textLength: event.text.length,
      preview: sanitizeBriefText(event.text),
    };
  }

  if (event.kind === "story_reply") {
    return {
      ...base,
      storyId: event.storyId,
      hasAttachments: event.hasAttachments,
      textLength: event.text.length,
      preview: sanitizeBriefText(event.text),
    };
  }

  if (event.kind === "postback") {
    return {
      ...base,
      source: event.source,
      hasTitle: Boolean(event.title),
      payloadLength: event.payload.length,
      preview: sanitizeBriefText(event.title || event.payload, 64),
    };
  }

  return {
    ...base,
    hasAttachments: event.hasAttachments,
    attachmentTypes: event.attachmentTypes.slice(0, 5),
    textLength: event.text.length,
    preview: sanitizeBriefText(event.text),
  };
}
