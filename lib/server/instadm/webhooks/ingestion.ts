import "server-only";
import crypto from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  resolveWebhookConnection,
  type ResolvedWebhookConnection,
} from "./account-resolver";
import { buildInboundDedupKey, buildSanitizedEventSummary } from "./event-identity";
import { normalizeInstagramWebhookPayload } from "./normalizer";
import type { WebhookIngestionFlagsSnapshot } from "./policy";
import {
  persistInboundWebhookEvent,
  recordChannelWebhookStatus,
  WebhookPersistenceError,
} from "./repository";
import type {
  NormalizedWebhookEvent,
  WebhookEventKind,
  WebhookIgnoreReason,
} from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

const INGRESS_FLAG_KEYS = [
  "killswitch.instadm_global",
  "killswitch.automation_dispatch",
  "killswitch.instagram_webhooks",
  "feature.instadm_sandbox_enabled",
  "feature.instagram_automation_enabled",
  "feature.instagram_webhook_ingestion_enabled",
] as const;

export function newWebhookCorrelationId(): string {
  return crypto.randomBytes(8).toString("hex");
}

export async function loadWebhookIngressFlags(
  adminDb: AdminDbClient = createAdminClient()
): Promise<{
  flagsLoaded: boolean;
  flags: WebhookIngestionFlagsSnapshot;
}> {
  const empty: WebhookIngestionFlagsSnapshot = {
    instadmGlobalKillswitch: true,
    automationDispatchKillswitch: true,
    instagramWebhooksKillswitch: true,
    instadmSandboxEnabled: false,
    instagramAutomationEnabled: false,
    instagramWebhookIngestionEnabled: false,
  };

  try {
    const { data, error } = await adminDb
      .from("feature_flags")
      .select("key, is_enabled")
      .in("key", [...INGRESS_FLAG_KEYS]);

    if (error || !Array.isArray(data)) {
      return { flagsLoaded: false, flags: empty };
    }

    const byKey = new Map<string, boolean>();
    for (const row of data) {
      byKey.set(row.key, Boolean(row.is_enabled));
    }

    return {
      flagsLoaded: true,
      flags: {
        instadmGlobalKillswitch: byKey.get("killswitch.instadm_global") ?? false,
        automationDispatchKillswitch:
          byKey.get("killswitch.automation_dispatch") ?? false,
        instagramWebhooksKillswitch:
          byKey.get("killswitch.instagram_webhooks") ?? false,
        instadmSandboxEnabled:
          byKey.get("feature.instadm_sandbox_enabled") ?? false,
        instagramAutomationEnabled:
          byKey.get("feature.instagram_automation_enabled") ?? false,
        instagramWebhookIngestionEnabled:
          byKey.get("feature.instagram_webhook_ingestion_enabled") ?? false,
      },
    };
  } catch {
    return { flagsLoaded: false, flags: empty };
  }
}

export interface LiveWebhookIngestionSummary {
  ok: true;
  correlationId: string;
  object: string | null;
  receivedEvents: number;
  enqueued: number;
  duplicates: number;
  ignored: number;
}

export interface SandboxSimulationIngestionResult {
  inboundEventId: string;
  jobId: string | null;
  correlationId: string;
  enqueued: boolean;
  duplicate: boolean;
  duplicateCount: number;
  status: string;
  ignoreReason: string | null;
  parsedKind: WebhookEventKind;
  processedEvents: number;
  ignoredItems: number;
}

function toStoredNormalizedEnvelope(event: NormalizedWebhookEvent): Record<string, unknown> {
  return {
    object: "instagram",
    schemaVersion: "phase5.v1",
    normalized: event,
  };
}

function buildDiagnosticIgnoredDedupKey(params: {
  providerMode: "live" | "sandbox";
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
  if (params.externalEventId) {
    const clean = params.externalEventId.replace(/[\s\r\n]+/g, "_").slice(0, 140);
    return `${scope}:id:${clean}`;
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

/**
 * Canonical Phase 5 Instagram webhook ingestion entrypoint for live verified Meta
 * requests (`POST /api/webhooks/instagram`). Enforces mode-isolated connection
 * lookup, atomic event + queue persistence, and transient-failure propagation so
 * Meta never receives a false HTTP 200 acknowledgement when persistence fails.
 */
export async function ingestMetaWebhookPayload(
  params: {
    body: Record<string, unknown>;
    signatureVerified: boolean;
    correlationId?: string;
    maxAgeMs?: number;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<LiveWebhookIngestionSummary> {
  if (!params.signatureVerified) {
    throw new WebhookPersistenceError(
      "LIVE_SIGNATURE_REQUIRED",
      "Cannot ingest live webhook event without verified signature.",
      false
    );
  }

  const correlationId = params.correlationId || newWebhookCorrelationId();
  const normalized = normalizeInstagramWebhookPayload(params.body, {
    maxAgeMs: params.maxAgeMs,
  });

  const resolvedCache = new Map<string, ResolvedWebhookConnection>();
  const resolveCached = async (extAccId: string) => {
    const cached = resolvedCache.get(extAccId);
    if (cached) return cached;
    const resolved = await resolveWebhookConnection(
      { externalAccountId: extAccId, providerMode: "live" },
      adminDb
    );
    resolvedCache.set(extAccId, resolved);
    return resolved;
  };

  // Pre-resolve every distinct destination account before writing batch events so
  // transient DB lookup failures abort fail-closed cleanly with retryable 503.
  const distinctAccountIds = new Set<string>();
  for (const event of normalized.events) {
    if (event.externalAccountId) distinctAccountIds.add(event.externalAccountId);
  }
  for (const item of normalized.ignored) {
    if (item.externalAccountId && item.eventKindHint) {
      distinctAccountIds.add(item.externalAccountId);
    }
  }
  for (const accountId of distinctAccountIds) {
    await resolveCached(accountId);
  }

  let enqueued = 0;
  let duplicates = 0;
  let ignored = 0;

  for (const event of normalized.events) {
    const resolved = await resolveCached(event.externalAccountId);
    const identity = buildInboundDedupKey({
      providerMode: "live",
      connectionId: resolved.connectionId,
      event,
    });
    const summary = buildSanitizedEventSummary(event);

    if (resolved.eligible) {
      try {
        const res = await persistInboundWebhookEvent(
          {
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
          },
          adminDb
        );
        if (res.duplicate) duplicates += 1;
        else enqueued += 1;
      } catch (err) {
        if (
          err instanceof WebhookPersistenceError &&
          (err.code === "CONNECTION_INACTIVE" || err.code === "WORKSPACE_INACTIVE")
        ) {
          const ignoreReason =
            err.code === "WORKSPACE_INACTIVE"
              ? "workspace_inactive"
              : "connection_inactive";
          const res = await persistInboundWebhookEvent(
            {
              workspaceId: resolved.workspaceId,
              connectionId: resolved.connectionId,
              channelType: "instagram",
              providerMode: "live",
              eventKind: event.kind,
              externalAccountId: event.externalAccountId,
              externalEventId: event.externalEventId,
              dedupKey: identity.dedupKey,
              payload: {},
              payloadSummary: { ...summary, ignoreReason },
              signatureVerified: true,
              eventOccurredAt: event.eventOccurredAt,
              correlationId,
              enqueueJob: false,
              ignoreReason,
            },
            adminDb
          );
          if (res.duplicate) duplicates += 1;
          else ignored += 1;
          continue;
        }
        throw err;
      }
    } else {
      const res = await persistInboundWebhookEvent(
        {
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
        },
        adminDb
      );
      if (res.duplicate) duplicates += 1;
      else ignored += 1;
    }
  }

  for (const item of normalized.ignored) {
    ignored += 1;
    if (!item.externalAccountId || !item.eventKindHint) continue;
    const resolved = await resolveCached(item.externalAccountId);
    if (!resolved.found) continue;

    const dedupKey = buildDiagnosticIgnoredDedupKey({
      providerMode: "live",
      connectionId: resolved.connectionId,
      reason: item.reason,
      externalAccountId: item.externalAccountId,
      externalEventId: item.externalEventId,
      eventKind: item.eventKindHint,
      summary: item.summary,
    });

    await persistInboundWebhookEvent(
      {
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
      },
      adminDb
    ).catch((diagErr) => {
      console.warn("[instadm/webhooks] diagnostic ignore insert skipped", {
        correlationId,
        reason: item.reason,
        code: diagErr instanceof Error ? diagErr.message : "unknown",
      });
    });
  }

  if (normalized.events.length === 0 && normalized.ignored.length > 0) {
    await recordChannelWebhookStatus({ markEvent: true }, adminDb);
  }

  console.info("[instadm/webhooks] live batch processed", {
    correlationId,
    object: normalized.object,
    rawEntryCount: normalized.rawEntryCount,
    rawItemCount: normalized.rawItemCount,
    enqueued,
    duplicates,
    ignored,
  });

  return {
    ok: true,
    correlationId,
    object: normalized.object,
    receivedEvents: normalized.events.length,
    enqueued,
    duplicates,
    ignored,
  };
}

/**
 * Unified Sandbox simulation ingestion entering through the EXACT same canonical
 * normalizer, connection resolver, dedup identity, and transactional Postgres queue
 * RPC after verifying authorized workspace Sandbox access.
 */
export async function ingestSandboxSimulatedWebhook(
  params: {
    workspaceId: string;
    connectionId: string;
    externalAccountId: string;
    rawPayload: Record<string, unknown>;
    correlationId?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<SandboxSimulationIngestionResult> {
  const correlationId = params.correlationId || newWebhookCorrelationId();
  const normalized = normalizeInstagramWebhookPayload(params.rawPayload);

  const resolved = await resolveWebhookConnection(
    {
      externalAccountId: params.externalAccountId,
      providerMode: "sandbox",
      expectedWorkspaceId: params.workspaceId,
      expectedConnectionId: params.connectionId,
    },
    adminDb
  );

  let primaryResult: SandboxSimulationIngestionResult | null = null;

  for (const event of normalized.events) {
    const identity = buildInboundDedupKey({
      providerMode: "sandbox",
      connectionId: resolved.connectionId ?? params.connectionId,
      event,
    });
    const summary = buildSanitizedEventSummary(event);

    const enqueueJob = resolved.eligible;
    const res = await persistInboundWebhookEvent(
      {
        workspaceId: resolved.workspaceId ?? params.workspaceId,
        connectionId: resolved.connectionId ?? params.connectionId,
        channelType: "instagram",
        providerMode: "sandbox",
        eventKind: event.kind,
        externalAccountId: event.externalAccountId,
        externalEventId: event.externalEventId,
        dedupKey: identity.dedupKey,
        payload: enqueueJob ? toStoredNormalizedEnvelope(event) : {},
        payloadSummary: enqueueJob
          ? summary
          : { ...summary, ignoreReason: resolved.eligible ? null : resolved.reason },
        signatureVerified: true,
        eventOccurredAt: event.eventOccurredAt,
        correlationId,
        enqueueJob,
        ignoreReason: resolved.eligible ? null : resolved.reason,
      },
      adminDb
    );

    if (!primaryResult) {
      primaryResult = {
        inboundEventId: res.inboundEventId,
        jobId: res.jobId,
        correlationId: res.correlationId,
        enqueued: res.enqueued,
        duplicate: res.duplicate,
        duplicateCount: res.duplicateCount,
        status: res.status,
        ignoreReason: resolved.eligible ? null : resolved.reason,
        parsedKind: event.kind,
        processedEvents: normalized.events.length,
        ignoredItems: normalized.ignored.length,
      };
    }
  }

  if (!primaryResult && normalized.ignored.length > 0) {
    const item = normalized.ignored[0];
    const kindHint: WebhookEventKind = item.eventKindHint ?? "message";
    const dedupKey = buildDiagnosticIgnoredDedupKey({
      providerMode: "sandbox",
      connectionId: resolved.connectionId ?? params.connectionId,
      reason: item.reason,
      externalAccountId: item.externalAccountId ?? params.externalAccountId,
      externalEventId: item.externalEventId,
      eventKind: kindHint,
      summary: item.summary,
    });
    const res = await persistInboundWebhookEvent(
      {
        workspaceId: resolved.workspaceId ?? params.workspaceId,
        connectionId: resolved.connectionId ?? params.connectionId,
        channelType: "instagram",
        providerMode: "sandbox",
        eventKind: kindHint,
        externalAccountId: item.externalAccountId ?? params.externalAccountId,
        externalEventId: item.externalEventId,
        dedupKey,
        payload: {},
        payloadSummary: { ...item.summary, ignoreReason: item.reason },
        signatureVerified: true,
        eventOccurredAt: null,
        correlationId,
        enqueueJob: false,
        ignoreReason: item.reason,
      },
      adminDb
    );
    primaryResult = {
      inboundEventId: res.inboundEventId,
      jobId: null,
      correlationId: res.correlationId,
      enqueued: false,
      duplicate: res.duplicate,
      duplicateCount: res.duplicateCount,
      status: res.status,
      ignoreReason: item.reason,
      parsedKind: kindHint,
      processedEvents: 0,
      ignoredItems: normalized.ignored.length,
    };
  }

  if (!primaryResult) {
    throw new WebhookPersistenceError(
      "VALIDATION_FAILED",
      "Simulated webhook payload did not yield any event or diagnostic item.",
      false
    );
  }

  return primaryResult;
}
