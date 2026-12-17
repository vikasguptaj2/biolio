import crypto from "node:crypto";
import type { ResolvedWebhookConnection } from "./account-resolver-core";
import type { InboundDedupIdentity } from "./event-identity";
import type { WebhookChunkedNormalizationResult } from "./normalizer";
import type {
  NormalizedWebhookEvent,
  WebhookEventKind,
  WebhookIgnoreReason,
  WebhookNormalizationOptions,
  WebhookProviderMode,
} from "./types";

export interface LiveWebhookIngestionSummary {
  ok: true;
  correlationId: string;
  object: string | null;
  receivedEvents: number;
  enqueued: number;
  duplicates: number;
  ignored: number;
}

export interface PersistWebhookEventInput {
  workspaceId: string | null;
  connectionId: string | null;
  channelType: "instagram";
  providerMode: WebhookProviderMode;
  eventKind: WebhookEventKind;
  externalAccountId: string;
  externalEventId: string | null;
  dedupKey: string;
  payload: Record<string, unknown>;
  payloadSummary: Record<string, unknown>;
  signatureVerified: boolean;
  eventOccurredAt: string | null;
  correlationId: string;
  enqueueJob: boolean;
  ignoreReason?: WebhookIgnoreReason | string | null;
}

export interface MetaWebhookIngestionDeps {
  normalizeChunks: (
    rawPayload: unknown,
    options?: WebhookNormalizationOptions
  ) => WebhookChunkedNormalizationResult;
  resolveConnection: (params: {
    externalAccountId: string;
    providerMode: "live";
  }) => Promise<ResolvedWebhookConnection>;
  buildInboundDedupKey: (params: {
    providerMode: WebhookProviderMode;
    connectionId: string | null;
    event: NormalizedWebhookEvent;
  }) => InboundDedupIdentity;
  buildDiagnosticIgnoredDedupKey: (params: {
    providerMode: WebhookProviderMode;
    connectionId: string | null;
    reason: WebhookIgnoreReason;
    externalAccountId: string | null;
    externalEventId: string | null;
    eventKind: WebhookEventKind;
    summary: Record<string, unknown>;
  }) => string;
  buildSanitizedEventSummary: (event: NormalizedWebhookEvent) => Record<string, unknown>;
  persistEvent: (
    input: PersistWebhookEventInput
  ) => Promise<{ duplicate: boolean }>;
  recordWebhookStatus: (opts: { markEvent?: boolean }) => Promise<unknown>;
  createError: (code: string, message: string, retryable: boolean) => Error;
  logInfo?: (event: string, data: Record<string, unknown>) => void;
  logDiagWarn?: (data: Record<string, unknown>) => void;
}

function toStoredNormalizedEnvelope(
  event: NormalizedWebhookEvent
): Record<string, unknown> {
  return {
    object: "instagram",
    schemaVersion: "phase5.v1",
    normalized: event,
  };
}

function extractInactiveIgnoreReason(
  err: unknown
): "workspace_inactive" | "connection_inactive" | null {
  if (!err || typeof err !== "object" || !("code" in err)) {
    return null;
  }
  const code = (err as { code?: unknown }).code;
  if (code === "WORKSPACE_INACTIVE") return "workspace_inactive";
  if (code === "CONNECTION_INACTIVE") return "connection_inactive";
  return null;
}

/**
 * Pure fail-closed orchestrator for Meta live webhook batches.
 * Processes bounded normalization chunks without truncating eligible events,
 * rejects exceeding hard ceilings (`WEBHOOK_BATCH_TOO_LARGE`, HTTP 413),
 * pre-resolves distinct accounts before persistence, and propagates transient
 * errors so retries deduplicate cleanly via `dedupKey`.
 */
export async function ingestMetaWebhookPayloadCore(
  params: {
    body: Record<string, unknown>;
    signatureVerified: boolean;
    correlationId?: string;
    maxAgeMs?: number;
    normalizationOptions?: WebhookNormalizationOptions;
  },
  deps: MetaWebhookIngestionDeps
): Promise<LiveWebhookIngestionSummary> {
  if (!params.signatureVerified) {
    throw deps.createError(
      "LIVE_SIGNATURE_REQUIRED",
      "Cannot ingest live webhook event without verified signature.",
      false
    );
  }

  const correlationId =
    params.correlationId || crypto.randomBytes(8).toString("hex");
  const chunked = deps.normalizeChunks(params.body, {
    ...params.normalizationOptions,
    maxAgeMs: params.maxAgeMs ?? params.normalizationOptions?.maxAgeMs,
  });

  if (!chunked.ok) {
    if (chunked.tooLarge) {
      throw deps.createError(
        "WEBHOOK_BATCH_TOO_LARGE",
        `Webhook batch exceeds configured limits (${chunked.totalEntries}/${chunked.maxTotalEntries} entries, ${chunked.totalItems}/${chunked.maxTotalItems} items).`,
        false
      );
    }

    const ignoredCount = chunked.normalized.ignored.length;
    if (ignoredCount > 0) {
      await deps.recordWebhookStatus({ markEvent: true });
    }
    return {
      ok: true,
      correlationId,
      object: chunked.normalized.object,
      receivedEvents: 0,
      enqueued: 0,
      duplicates: 0,
      ignored: ignoredCount,
    };
  }

  // Pre-resolve every distinct destination account across ALL chunks before writing
  // chunk 0 so transient DB lookup failures abort cleanly with retryable 503.
  const resolvedCache = new Map<string, ResolvedWebhookConnection>();
  const resolveCached = async (extAccId: string) => {
    const cached = resolvedCache.get(extAccId);
    if (cached) return cached;
    const resolved = await deps.resolveConnection({
      externalAccountId: extAccId,
      providerMode: "live",
    });
    resolvedCache.set(extAccId, resolved);
    return resolved;
  };

  const distinctAccountIds = new Set<string>();
  let totalEventsCount = 0;
  for (const chunk of chunked.chunks) {
    totalEventsCount += chunk.events.length;
    for (const event of chunk.events) {
      if (event.externalAccountId) distinctAccountIds.add(event.externalAccountId);
    }
    for (const item of chunk.ignored) {
      if (item.externalAccountId && item.eventKindHint) {
        distinctAccountIds.add(item.externalAccountId);
      }
    }
  }
  for (const accountId of distinctAccountIds) {
    await resolveCached(accountId);
  }

  let enqueued = 0;
  let duplicates = 0;
  let ignored = 0;

  for (const chunk of chunked.chunks) {
    for (const event of chunk.events) {
      const resolved = await resolveCached(event.externalAccountId);
      const identity = deps.buildInboundDedupKey({
        providerMode: "live",
        connectionId: resolved.connectionId,
        event,
      });
      const summary = deps.buildSanitizedEventSummary(event);

      if (resolved.eligible) {
        try {
          const res = await deps.persistEvent({
            workspaceId: resolved.workspaceId,
            connectionId: resolved.connectionId,
            channelType: "instagram",
            providerMode: "live",
            eventKind: event.kind,
            externalAccountId: event.externalAccountId,
            externalEventId: event.externalEventId,
            dedupKey: identity.dedupKey,
            payload: toStoredNormalizedEnvelope(event),
            payloadSummary: summary,
            signatureVerified: true,
            eventOccurredAt: event.eventOccurredAt,
            correlationId,
            enqueueJob: true,
          });
          if (res.duplicate) duplicates += 1;
          else enqueued += 1;
        } catch (err) {
          const raceIgnoreReason = extractInactiveIgnoreReason(err);
          if (raceIgnoreReason) {
            const res = await deps.persistEvent({
              workspaceId: resolved.workspaceId,
              connectionId: resolved.connectionId,
              channelType: "instagram",
              providerMode: "live",
              eventKind: event.kind,
              externalAccountId: event.externalAccountId,
              externalEventId: event.externalEventId,
              dedupKey: identity.dedupKey,
              payload: {},
              payloadSummary: { ...summary, ignoreReason: raceIgnoreReason },
              signatureVerified: true,
              eventOccurredAt: event.eventOccurredAt,
              correlationId,
              enqueueJob: false,
              ignoreReason: raceIgnoreReason,
            });
            if (res.duplicate) duplicates += 1;
            else ignored += 1;
            continue;
          }
          throw err;
        }
      } else {
        const res = await deps.persistEvent({
          workspaceId: resolved.workspaceId,
          connectionId: resolved.connectionId,
          channelType: "instagram",
          providerMode: "live",
          eventKind: event.kind,
          externalAccountId: event.externalAccountId,
          externalEventId: event.externalEventId,
          dedupKey: identity.dedupKey,
          payload: {},
          payloadSummary: {
            kind: event.kind,
            ignoreReason: resolved.reason,
          },
          signatureVerified: true,
          eventOccurredAt: event.eventOccurredAt,
          correlationId,
          enqueueJob: false,
          ignoreReason: resolved.reason,
        });
        if (res.duplicate) duplicates += 1;
        else ignored += 1;
      }
    }

    for (const item of chunk.ignored) {
      ignored += 1;
      if (!item.externalAccountId || !item.eventKindHint) continue;
      const resolved = await resolveCached(item.externalAccountId);
      if (!resolved.found) continue;

      const dedupKey = deps.buildDiagnosticIgnoredDedupKey({
        providerMode: "live",
        connectionId: resolved.connectionId,
        reason: item.reason,
        externalAccountId: item.externalAccountId,
        externalEventId: item.externalEventId,
        eventKind: item.eventKindHint,
        summary: item.summary,
      });

      await deps
        .persistEvent({
          workspaceId: resolved.workspaceId,
          connectionId: resolved.connectionId,
          channelType: "instagram",
          providerMode: "live",
          eventKind: item.eventKindHint,
          externalAccountId: item.externalAccountId,
          externalEventId: item.externalEventId,
          dedupKey,
          payload: {},
          payloadSummary: { ...item.summary, ignoreReason: item.reason },
          signatureVerified: true,
          eventOccurredAt: null,
          correlationId,
          enqueueJob: false,
          ignoreReason: item.reason,
        })
        .catch((diagErr) => {
          deps.logDiagWarn?.({
            correlationId,
            reason: item.reason,
            code: diagErr instanceof Error ? diagErr.message : "unknown",
          });
        });
    }
  }

  if (totalEventsCount === 0 && ignored > 0) {
    await deps.recordWebhookStatus({ markEvent: true });
  }

  deps.logInfo?.("[instadm/webhooks] live batch processed", {
    correlationId,
    object: chunked.object,
    rawEntryCount: chunked.totalEntries,
    rawItemCount: chunked.totalRawItems,
    chunkCount: chunked.chunks.length,
    enqueued,
    duplicates,
    ignored,
  });

  return {
    ok: true,
    correlationId,
    object: chunked.object,
    receivedEvents: totalEventsCount,
    enqueued,
    duplicates,
    ignored,
  };
}
