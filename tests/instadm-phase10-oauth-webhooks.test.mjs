import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateLiveWebhookIngestionPolicy } from "../lib/instadm/policy-core.ts";
import {
  buildInboundDedupKey,
  buildLosslessExternalIdKeySegment,
} from "../lib/server/instadm/webhooks/event-identity.ts";
import {
  signMetaWebhookPayload,
  verifyMetaWebhookSignature,
} from "../lib/server/instadm/webhooks/signature.ts";
import { parseBoundedWebhookJson } from "../lib/server/instadm/webhooks/validation.ts";
import { verifyMetaWebhookChallenge } from "../lib/server/instadm/webhooks/verification.ts";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Phase 10.4 webhook challenge & HMAC raw-byte signature fault matrix", () => {
  assert.equal(verifyMetaWebhookChallenge({ mode: "subscribe", verifyToken: "tok", challenge: "abc_123" }, null).ok, false);
  assert.equal(verifyMetaWebhookChallenge({ mode: "unsubscribe", verifyToken: "tok", challenge: "abc" }, "tok").ok, false);
  assert.equal(verifyMetaWebhookChallenge({ mode: "subscribe", verifyToken: "wrong", challenge: "abc" }, "tok").ok, false);
  assert.equal(verifyMetaWebhookChallenge({ mode: "subscribe", verifyToken: "tok", challenge: "bad<script>" }, "tok").ok, false);
  assert.deepEqual(
    verifyMetaWebhookChallenge({ mode: "subscribe", verifyToken: "tok", challenge: "ok_123" }, "tok"),
    { ok: true, challenge: "ok_123" }
  );

  const secret = "phase10_webhook_secret_test";
  const rawBody = Buffer.from('{"object":"instagram","entry":[]}\n', "utf8");
  const sig = signMetaWebhookPayload(rawBody, secret);

  assert.equal(verifyMetaWebhookSignature(rawBody, sig, secret).valid, true);
  assert.equal(verifyMetaWebhookSignature(rawBody, sig.toUpperCase().replace("SHA256=", "sha256="), secret).valid, true);
  assert.equal(verifyMetaWebhookSignature(rawBody, null, secret).reason, "missing_header");
  assert.equal(verifyMetaWebhookSignature(rawBody, "sha256=deadbeef", secret).reason, "invalid_header_format");
  assert.equal(verifyMetaWebhookSignature(rawBody, sig, "wrong_secret").reason, "signature_mismatch");
  assert.equal(verifyMetaWebhookSignature(Buffer.from('{"object":"instagram","entry":[]}', "utf8"), sig, secret).reason, "signature_mismatch");
});

test("Phase 10.4 webhook JSON bounds reject empty, malformed, array, non-string object & oversized batches", () => {
  assert.equal(parseBoundedWebhookJson("").code, "INVALID_JSON");
  assert.equal(parseBoundedWebhookJson("{broken").code, "INVALID_JSON");
  assert.equal(parseBoundedWebhookJson("[]").code, "INVALID_ENVELOPE");
  assert.equal(parseBoundedWebhookJson('{"object":123}').code, "INVALID_ENVELOPE");
  assert.equal(
    parseBoundedWebhookJson(JSON.stringify({ object: "instagram", entry: [{}, {}, {}] }), {
      maxTotalEntries: 2,
    }).code,
    "WEBHOOK_BATCH_TOO_LARGE"
  );
  assert.equal(
    parseBoundedWebhookJson(
      JSON.stringify({
        object: "instagram",
        entry: [{ changes: [{}, {}], messaging: [{}, {}] }],
      }),
      { maxTotalItems: 3 }
    ).code,
    "WEBHOOK_BATCH_TOO_LARGE"
  );
});

test("Phase 10.4 live webhook ingestion policy and flag loaders fail closed on missing rows", () => {
  const baseFlags = {
    instadmGlobalKillswitch: false,
    automationDispatchKillswitch: false,
    instagramWebhooksKillswitch: false,
    instadmSandboxEnabled: true,
    instagramAutomationEnabled: false,
    instagramWebhookIngestionEnabled: false,
  };

  assert.equal(
    evaluateLiveWebhookIngestionPolicy({
      flagsLoaded: false,
      flags: baseFlags,
      nodeEnv: "production",
      automationPaused: false,
      instadmModeRaw: "live",
      liveAutomationEnabled: true,
    }).status,
    "flags_unavailable"
  );
  assert.equal(
    evaluateLiveWebhookIngestionPolicy({
      flagsLoaded: true,
      flags: { ...baseFlags, instagramWebhooksKillswitch: true, instagramWebhookIngestionEnabled: true },
      nodeEnv: "production",
      automationPaused: false,
      instadmModeRaw: "live",
      liveAutomationEnabled: true,
    }).status,
    "paused_by_killswitch"
  );
  assert.equal(
    evaluateLiveWebhookIngestionPolicy({
      flagsLoaded: true,
      flags: { ...baseFlags, instagramWebhookIngestionEnabled: true },
      nodeEnv: "test",
      automationPaused: false,
      instadmModeRaw: "sandbox",
      liveAutomationEnabled: true,
    }).status,
    "paused_live_ingestion"
  );
  assert.equal(
    evaluateLiveWebhookIngestionPolicy({
      flagsLoaded: true,
      flags: { ...baseFlags, instagramWebhookIngestionEnabled: true },
      nodeEnv: "production",
      automationPaused: true,
      instadmModeRaw: "live",
      liveAutomationEnabled: true,
    }).status,
    "paused_live_ingestion"
  );

  // Verify flag loaders require all keys present (no silent `?? false` fail-open).
  const accessSrc = fs.readFileSync(path.join(WEB_ROOT, "lib/server/instadm/access.ts"), "utf8");
  const ingestSrc = fs.readFileSync(path.join(WEB_ROOT, "lib/server/instadm/webhooks/ingestion.ts"), "utf8");
  assert.match(accessSrc, /INSTADM_FLAG_KEYS\.some\(\(key\) => !byKey\.has\(key\)\)/);
  assert.match(ingestSrc, /INGRESS_FLAG_KEYS\.some\(\(key\) => !byKey\.has\(key\)\)/);

  // Verify collision-resistant external event IDs avoid truncation collisions
  const longA = `evt_${"a".repeat(220)}_1`;
  const longB = `evt_${"a".repeat(220)}_2`;
  assert.notEqual(
    buildLosslessExternalIdKeySegment(longA),
    buildLosslessExternalIdKeySegment(longB)
  );
  const idA = buildInboundDedupKey({
    providerMode: "sandbox",
    connectionId: "conn-1",
    event: {
      channel: "instagram",
      kind: "comment",
      externalAccountId: "acc-1",
      externalEventId: "evt_dup_1",
      senderExternalId: "u-1",
      senderUsername: "ana",
      text: "guide",
      mediaId: "m-1",
      parentId: null,
      eventOccurredAt: "2026-12-19T00:00:00.000Z",
    },
  });
  const idB = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: {
      channel: "instagram",
      kind: "comment",
      externalAccountId: "acc-1",
      externalEventId: "evt_dup_1",
      senderExternalId: "u-1",
      senderUsername: "ana",
      text: "guide",
      mediaId: "m-1",
      parentId: null,
      eventOccurredAt: "2026-12-19T00:00:00.000Z",
    },
  });
  assert.notEqual(idA.dedupKey, idB.dedupKey, "sandbox and live dedup keys must remain isolated");
});
