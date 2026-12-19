import "server-only";
import crypto from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  resolveWebhookConnection,
} from "./account-resolver";
import {
  buildDiagnosticIgnoredDedupKey,
  buildInboundDedupKey,
  buildSanitizedEventSummary,
} from "./event-identity";
import {
  ingestMetaWebhookPayloadCore,
  type LiveWebhookIngestionSummary,
} from "./ingestion-core";
import {
  normalizeInstagramWebhookChunks,
  normalizeInstagramWebhookPayload,
} from "./normalizer";
import type { WebhookIngestionFlagsSnapshot } from "./policy";
import {
  persistInboundWebhookEvent,
  recordChannelWebhookStatus,
  WebhookPersistenceError,
} from "./repository";
import type {
  NormalizedWebhookEvent,
  WebhookEventKind,
} from "./types";

export type { LiveWebhookIngestionSummary };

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
    if (INGRESS_FLAG_KEYS.some((key) => !byKey.has(key))) {
      return { flagsLoaded: false, flags: empty };
    }

    return {
      flagsLoaded: true,
      flags: {
        instadmGlobalKillswitch: byKey.get("killswitch.instadm_global") === true,
        automationDispatchKillswitch:
          byKey.get("killswitch.automation_dispatch") === true,
        instagramWebhooksKillswitch:
          byKey.get("killswitch.instagram_webhooks") === true,
        instadmSandboxEnabled:
          byKey.get("feature.instadm_sandbox_enabled") === true,
        instagramAutomationEnabled:
          byKey.get("feature.instagram_automation_enabled") === true,
        instagramWebhookIngestionEnabled:
          byKey.get("feature.instagram_webhook_ingestion_enabled") === true,
      },
    };
  } catch {
    return { flagsLoaded: false, flags: empty };
  }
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

/**
 * Canonical Phase 5 Instagram webhook ingestion entrypoint for live verified Meta
 * requests (`POST /api/webhooks/instagram`). Enforces mode-isolated connection
 * lookup, atomic chunked event + queue persistence without truncating batches,
 * and transient-failure propagation so Meta never receives false HTTP 200.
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
  return ingestMetaWebhookPayloadCore(params, {
    normalizeChunks: normalizeInstagramWebhookChunks,
    resolveConnection: (lookup) => resolveWebhookConnection(lookup, adminDb),
    buildInboundDedupKey,
    buildDiagnosticIgnoredDedupKey,
    buildSanitizedEventSummary,
    persistEvent: (input) => persistInboundWebhookEvent(input, adminDb),
    recordWebhookStatus: (opts) => recordChannelWebhookStatus(opts, adminDb),
    createError: (code, message, retryable) =>
      new WebhookPersistenceError(code, message, retryable),
    logInfo: (event, data) => console.info(event, data),
    logDiagWarn: (data) => console.warn("[instadm/webhooks] diagnostic ignore insert skipped", data),
  });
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
  if (normalized.batchTruncated) {
    throw new WebhookPersistenceError(
      "WEBHOOK_BATCH_TOO_LARGE",
      "Simulated webhook payload exceeded single-request batch limits.",
      false
    );
  }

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
