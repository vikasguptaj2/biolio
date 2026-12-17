import { NextRequest, NextResponse } from "next/server";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { getInstadmProviderEnv } from "@/lib/server/config/env";
import { WebhookResolutionError } from "@/lib/server/instadm/webhooks/account-resolver";
import {
  ingestMetaWebhookPayload,
  loadWebhookIngressFlags,
  newWebhookCorrelationId,
} from "@/lib/server/instadm/webhooks/ingestion";
import { evaluateLiveWebhookIngestionPolicy } from "@/lib/server/instadm/webhooks/policy";
import {
  recordChannelWebhookStatus,
  WebhookPersistenceError,
} from "@/lib/server/instadm/webhooks/repository";
import {
  readBoundedRawWebhookBody,
  verifyMetaWebhookSignature,
} from "@/lib/server/instadm/webhooks/signature";
import { WEBHOOK_MAX_BODY_BYTES } from "@/lib/server/instadm/webhooks/types";
import { parseBoundedWebhookJson } from "@/lib/server/instadm/webhooks/validation";
import { verifyMetaWebhookChallenge } from "@/lib/server/instadm/webhooks/verification";

/**
 * OFFICIAL META INSTAGRAM WEBHOOK ENDPOINT (`GET / POST /api/webhooks/instagram`)
 *
 * Security & Reliability Controls:
 * 1. GET subscription handshake runs independently of `CREATOR_PILOT.automationPaused`
 *    so Meta App Dashboard webhook registration works before live dispatch opens.
 * 2. POST reads bounded raw bytes (<= 256 KB) and verifies `X-Hub-Signature-256`
 *    against exact unparsed HTTP body bytes via constant-time `timingSafeEqual`.
 * 3. Live webhook ingestion requires `feature.instagram_webhook_ingestion_enabled`,
 *    `!CREATOR_PILOT.automationPaused`, and active non-killswitched state, remaining
 *    separate from live outbound dispatch (`feature.instagram_automation_enabled`).
 * 4. Eligible events are normalized and durably persisted atomically inside one
 *    PostgreSQL transaction (`instadm_inbound_events` + `instadm_inbound_queue`);
 *    transient persistence failures return 503 so Meta retries rather than dropping events.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const env = getInstadmProviderEnv();

  const check = verifyMetaWebhookChallenge(
    {
      mode: sp.get("hub.mode"),
      verifyToken: sp.get("hub.verify_token"),
      challenge: sp.get("hub.challenge"),
    },
    env.webhookVerifyToken
  );

  if (!check.ok) {
    return NextResponse.json(
      { ok: false, code: check.code, message: check.message },
      { status: check.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  await recordChannelWebhookStatus({
    channelType: "instagram",
    markVerified: true,
  }).catch(() => undefined);

  return new NextResponse(check.challenge, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function POST(request: NextRequest) {
  const correlationId = newWebhookCorrelationId();

  const bodyRead = await readBoundedRawWebhookBody(
    request,
    WEBHOOK_MAX_BODY_BYTES
  );
  if (!bodyRead.ok) {
    return NextResponse.json(
      { ok: false, code: bodyRead.code, message: bodyRead.message },
      { status: bodyRead.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const env = getInstadmProviderEnv();
  if (!env.instagramAppSecret) {
    return NextResponse.json(
      {
        ok: false,
        code: "WEBHOOK_NOT_CONFIGURED",
        message: "Instagram webhook signature verification is not configured.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const signatureHeader = request.headers.get("x-hub-signature-256");
  const sigCheck = verifyMetaWebhookSignature(
    bodyRead.rawBytes,
    signatureHeader,
    env.instagramAppSecret
  );
  if (!sigCheck.valid) {
    await recordChannelWebhookStatus({
      channelType: "instagram",
      markRejected: true,
      rejectReason: sigCheck.reason,
    }).catch(() => undefined);

    return NextResponse.json(
      {
        ok: false,
        code: "INVALID_SIGNATURE",
        message: "Invalid or missing X-Hub-Signature-256 header.",
      },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const jsonCheck = parseBoundedWebhookJson(bodyRead.rawText);
  if (!jsonCheck.ok) {
    await recordChannelWebhookStatus({
      channelType: "instagram",
      markRejected: true,
      rejectReason: jsonCheck.code,
    }).catch(() => undefined);

    return NextResponse.json(
      { ok: false, code: jsonCheck.code, message: jsonCheck.message },
      { status: jsonCheck.status, headers: { "Cache-Control": "no-store" } }
    );
  }

  const flagsRes = await loadWebhookIngressFlags();
  const policy = evaluateLiveWebhookIngestionPolicy({
    flagsLoaded: flagsRes.flagsLoaded,
    flags: flagsRes.flags,
    nodeEnv: env.nodeEnv,
    automationPaused: CREATOR_PILOT.automationPaused,
    instadmModeRaw: env.instadmModeRaw,
    liveAutomationEnabled: env.liveAutomationEnabled,
  });

  if (!policy.allowed) {
    if (policy.status === "flags_unavailable") {
      return NextResponse.json(
        { ok: false, code: "FLAGS_UNAVAILABLE", correlationId },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    await recordChannelWebhookStatus({
      channelType: "instagram",
      markEvent: true,
    }).catch(() => undefined);

    return NextResponse.json(
      {
        ok: true,
        received: true,
        correlationId,
        status: policy.status,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const summary = await ingestMetaWebhookPayload({
      body: jsonCheck.body,
      signatureVerified: true,
      correlationId,
    });

    return NextResponse.json(
      {
        ok: true,
        received: true,
        correlationId: summary.correlationId,
        object: summary.object,
        receivedEvents: summary.receivedEvents,
        enqueued: summary.enqueued,
        duplicates: summary.duplicates,
        ignored: summary.ignored,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const retryable =
      err instanceof WebhookResolutionError ||
      err instanceof WebhookPersistenceError
        ? err.retryable
        : true;
    const code =
      err instanceof WebhookResolutionError ||
      err instanceof WebhookPersistenceError
        ? err.code
        : "INGESTION_PERSISTENCE_FAILED";

    console.error("[instadm/webhooks] durable ingestion failed", {
      correlationId,
      code,
      retryable,
    });

    if (code === "WEBHOOK_BATCH_TOO_LARGE") {
      return NextResponse.json(
        {
          ok: false,
          correlationId,
          code,
          message: "Webhook batch exceeds maximum supported entries or items.",
        },
        {
          status: 413,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    return NextResponse.json(
      {
        ok: false,
        correlationId,
        code,
        message: retryable
          ? "Temporary webhook persistence failure; retry requested."
          : "Webhook persistence rejected.",
      },
      {
        status: retryable ? 503 : 500,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }
}
