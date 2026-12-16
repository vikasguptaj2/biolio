import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  readBoundedRawWebhookBody,
  signMetaWebhookPayload,
  verifyMetaWebhookSignature,
} from "../lib/server/instadm/webhooks/signature.ts";
import { verifyMetaWebhookChallenge } from "../lib/server/instadm/webhooks/verification.ts";
import { parseBoundedWebhookJson } from "../lib/server/instadm/webhooks/validation.ts";
import {
  buildInboundDedupKey,
  buildSanitizedEventSummary,
} from "../lib/server/instadm/webhooks/event-identity.ts";
import { normalizeInstagramWebhookPayload } from "../lib/server/instadm/webhooks/normalizer.ts";
import {
  evaluateLiveWebhookIngestionPolicy,
  evaluateOutboundDispatchPolicy,
  evaluateSandboxWebhookIngestionPolicy,
} from "../lib/server/instadm/webhooks/policy.ts";
import {
  getEffectiveCommentMediaId,
  isAdCommentEvent,
} from "../lib/server/instadm/events/comment.ts";
import { isIncomingEchoFlagged } from "../lib/server/instadm/events/message.ts";
import { extractStoryReplyContext } from "../lib/server/instadm/events/story-reply.ts";
import { isQuickReplyPostback } from "../lib/server/instadm/events/postback.ts";
import { buildSandboxWebhookEnvelope } from "../lib/server/instadm/webhooks/sandbox-fixtures.ts";

const TEST_APP_SECRET = "instadm_meta_webhook_secret_32bytes_min";
const TEST_VERIFY_TOKEN = "biolio_verify_token_phase5";

test("Meta GET webhook verification accepts exact challenge independently of automation pause", () => {
  const missingTokenCfg = verifyMetaWebhookChallenge(
    { mode: "subscribe", verifyToken: TEST_VERIFY_TOKEN, challenge: "ch_123" },
    ""
  );
  assert.equal(missingTokenCfg.ok, false);
  assert.equal(missingTokenCfg.status, 500);

  const wrongMode = verifyMetaWebhookChallenge(
    { mode: "unsubscribe", verifyToken: TEST_VERIFY_TOKEN, challenge: "ch_123" },
    TEST_VERIFY_TOKEN
  );
  assert.equal(wrongMode.ok, false);
  assert.equal(wrongMode.status, 403);

  const wrongToken = verifyMetaWebhookChallenge(
    { mode: "subscribe", verifyToken: "wrong-token", challenge: "ch_123" },
    TEST_VERIFY_TOKEN
  );
  assert.equal(wrongToken.ok, false);
  assert.equal(wrongToken.status, 403);

  const unsafeChallenge = verifyMetaWebhookChallenge(
    { mode: "subscribe", verifyToken: TEST_VERIFY_TOKEN, challenge: "<script>alert(1)</script>" },
    TEST_VERIFY_TOKEN
  );
  assert.equal(unsafeChallenge.ok, false);
  assert.equal(unsafeChallenge.status, 400);

  const valid = verifyMetaWebhookChallenge(
    { mode: "subscribe", verifyToken: TEST_VERIFY_TOKEN, challenge: "1158201444.meta_chk-9" },
    TEST_VERIFY_TOKEN
  );
  assert.equal(valid.ok, true);
  assert.equal(valid.challenge, "1158201444.meta_chk-9");
});

test("X-Hub-Signature-256 validates raw UTF-8 bytes and rejects tampering/missing/malformed headers", async () => {
  const payloadText = JSON.stringify({
    object: "instagram",
    emoji: "🔥 guide",
    entry: [],
  });
  const rawBytes = Buffer.from(payloadText, "utf8");
  const validSig = signMetaWebhookPayload(rawBytes, TEST_APP_SECRET);

  assert.equal(verifyMetaWebhookSignature(rawBytes, validSig, TEST_APP_SECRET).valid, true);
  assert.equal(
    verifyMetaWebhookSignature(rawBytes, validSig.toUpperCase().replace("SHA256=", "sha256="), TEST_APP_SECRET).valid,
    true
  );

  // Whitespace tamper changes raw bytes -> must fail even with same parsed JSON
  const formattedBytes = Buffer.from(JSON.stringify(JSON.parse(payloadText), null, 2), "utf8");
  const tampered = verifyMetaWebhookSignature(formattedBytes, validSig, TEST_APP_SECRET);
  assert.equal(tampered.valid, false);
  assert.equal(tampered.reason, "signature_mismatch");

  assert.equal(verifyMetaWebhookSignature(rawBytes, null, TEST_APP_SECRET).reason, "missing_header");
  assert.equal(verifyMetaWebhookSignature(rawBytes, "sha256=nothex", TEST_APP_SECRET).reason, "invalid_header_format");
  assert.equal(verifyMetaWebhookSignature(rawBytes, validSig, "").reason, "missing_secret");

  // Bounded body check rejects oversized payloads (> limit) with HTTP 413
  const bigBody = "a".repeat(2048);
  const req = new Request("https://biolio.site/api/webhooks/instagram", {
    method: "POST",
    body: bigBody,
  });
  const bounded = await readBoundedRawWebhookBody(req, 1024);
  assert.equal(bounded.ok, false);
  assert.equal(bounded.status, 413);
});

test("JSON envelope validation rejects empty, non-JSON, arrays, and non-string objects", () => {
  assert.equal(parseBoundedWebhookJson("").ok, false);
  assert.equal(parseBoundedWebhookJson("{bad").ok, false);
  assert.equal(parseBoundedWebhookJson("[]").ok, false);
  assert.equal(parseBoundedWebhookJson('{"object":123}').ok, false);
  const ok = parseBoundedWebhookJson('{"object":"instagram","entry":[]}');
  assert.equal(ok.ok, true);
});

test("Canonical normalizer handles comments, reels, ads, DMs, story replies, postbacks, quick replies & suppresses echoes cleanly", () => {
  const accountId = "178414000001";
  const payload = {
    object: "instagram",
    entry: [
      {
        id: accountId,
        time: 1734400000,
        changes: [
          {
            field: "comments",
            value: {
              id: "cmt_feed_1",
              text: "Send pricing!",
              created_time: 1734400010,
              from: { id: "fan_1", username: "alex_creator" },
              media: { id: "media_1", media_product_type: "REELS" },
            },
          },
          {
            field: "comments",
            value: {
              id: "cmt_ad_2",
              text: "GUIDE please",
              parent_id: "cmt_parent_0",
              from: { id: "fan_2", username: "ad_fan" },
              media: {
                id: "ad_proxy_9",
                media_product_type: "AD",
                ad_id: "ad_777",
                original_media_id: "orig_media_1",
              },
            },
          },
          {
            field: "comments",
            value: {
              id: "cmt_self_3",
              text: "Creator replying here",
              from: { id: accountId, username: "brand_owner" },
              media: { id: "media_1" },
            },
          },
          {
            field: "mentions",
            value: { comment_id: "mention_ignored" },
          },
        ],
        messaging: [
          {
            sender: { id: "fan_3", username: "dm_sender" },
            recipient: { id: accountId },
            timestamp: 1734400020000,
            message: {
              mid: "mid_dm_1",
              text: "Hello DM",
            },
          },
          {
            sender: { id: "fan_4", username: "story_fan" },
            recipient: { id: accountId },
            timestamp: 1734400030000,
            message: {
              mid: "mid_story_1",
              text: "Link from story?",
              reply_to: {
                story: { id: "story_88", url: "https://instagram.com/stories/88" },
              },
            },
          },
          {
            sender: { id: "fan_5", username: "btn_fan" },
            recipient: { id: accountId },
            timestamp: 1734400040000,
            postback: {
              mid: "mid_pb_1",
              title: "Get Template",
              payload: "FOLLOW_CHECK:rule_1:" + "x".repeat(500),
            },
          },
          {
            sender: { id: "fan_6", username: "qr_fan" },
            recipient: { id: accountId },
            timestamp: 1734400050000,
            message: {
              mid: "mid_qr_1",
              text: "Send it!",
              quick_reply: { payload: "QUICK_CONFIRM:rule_2" },
            },
          },
          {
            sender: { id: "fan_7" },
            recipient: { id: accountId },
            timestamp: 1734400060000,
            message: { mid: "mid_echo_1", text: "outbound", is_echo: true },
          },
          {
            sender: { id: "fan_8" },
            recipient: { id: accountId },
            timestamp: 1734400070000,
            message: { mid: "mid_del_1", is_deleted: true },
          },
          {
            sender: { id: "fan_9" },
            recipient: { id: accountId },
            timestamp: 1734400080000,
            message: { mid: "mid_unsup_1", is_unsupported: true },
          },
          {
            sender: { id: "fan_10" },
            recipient: { id: accountId },
            timestamp: 1734400090000,
            message: {
              mid: "mid_att_only",
              attachments: [{ type: "image" }],
            },
          },
        ],
      },
    ],
  };

  const res = normalizeInstagramWebhookPayload(payload);
  assert.equal(res.ok, true);
  assert.equal(res.events.length, 6);

  const [reelCmt, adCmt, dmEvt, storyEvt, pbEvt, qrEvt] = res.events;
  assert.equal(reelCmt.kind, "comment");
  assert.equal(reelCmt.mediaProductType, "REELS");
  assert.equal(adCmt.kind, "comment");
  assert.equal(isAdCommentEvent(adCmt), true);
  assert.equal(getEffectiveCommentMediaId(adCmt), "orig_media_1");

  assert.equal(dmEvt.kind, "message");
  assert.equal(dmEvt.text, "Hello DM");

  assert.equal(storyEvt.kind, "story_reply");
  assert.equal(extractStoryReplyContext(storyEvt).storyId, "story_88");

  // Long button postbacks (>256 chars up to 1000 chars) preserved cleanly
  assert.equal(pbEvt.kind, "postback");
  assert.equal(pbEvt.source, "postback");
  assert.ok(pbEvt.payload.length > 500);

  // Quick reply emits strictly a single postback event (never double-fires DM event)
  assert.equal(qrEvt.kind, "postback");
  assert.equal(isQuickReplyPostback(qrEvt), true);
  assert.equal(res.events.filter((e) => e.senderExternalId === "fan_6").length, 1);

  const ignoreReasons = res.ignored.map((i) => i.reason);
  assert.ok(ignoreReasons.includes("self_comment"));
  assert.ok(ignoreReasons.includes("unsupported_field"));
  assert.ok(ignoreReasons.includes("message_echo"));
  assert.ok(ignoreReasons.includes("deleted_message"));
  assert.ok(ignoreReasons.includes("unsupported_message"));
  assert.ok(ignoreReasons.includes("attachment_only"));

  assert.equal(isIncomingEchoFlagged({ is_echo: true }), "message_echo");
  assert.equal(isIncomingEchoFlagged({ is_deleted: true }), "deleted_message");
  assert.equal(isIncomingEchoFlagged({ is_unsupported: true }), "unsupported_message");
});

test("Normalizer handles in-batch duplicates, staleness, batch truncation, unknown objects, and sandbox envelopes", () => {
  const dupRes = normalizeInstagramWebhookPayload(
    {
      object: "instagram",
      entry: [
        {
          id: "acc_1",
          time: 1734400000,
          messaging: [
            { sender: { id: "u1" }, timestamp: 1734400000000, message: { mid: "m_dup", text: "hi" } },
            { sender: { id: "u1" }, timestamp: 1734400000000, message: { mid: "m_dup", text: "hi" } },
            { sender: { id: "u2" }, timestamp: 1000000000000, message: { mid: "m_old", text: "stale" } },
          ],
        },
      ],
    },
    { maxAgeMs: 24 * 60 * 60 * 1000, nowMs: 1734400100000 }
  );
  assert.equal(dupRes.events.length, 1);
  assert.deepEqual(
    dupRes.ignored.map((x) => x.reason),
    ["in_batch_duplicate", "stale_event"]
  );

  const unknownObj = normalizeInstagramWebhookPayload({ object: "page", entry: [] });
  assert.equal(unknownObj.ok, false);
  assert.equal(unknownObj.ignored[0].reason, "unknown_object");

  const built = buildSandboxWebhookEnvelope({
    accountExternalId: "sbx_acc_1",
    kind: "quick_reply",
    username: "@Tester_Fan",
    text: "Confirm",
    postbackPayload: "QR_YES",
  });
  const parsedSbx = normalizeInstagramWebhookPayload(built.payload);
  assert.equal(parsedSbx.events.length, 1);
  assert.equal(parsedSbx.events[0].kind, "postback");
  assert.equal(parsedSbx.events[0].payload, "QR_YES");
});

test("Dedup identity scopes live vs sandbox vs fallback hash and redacts tokens in sanitized summary", () => {
  const baseEvent = {
    channel: "instagram",
    kind: "message",
    externalAccountId: "ig_acc_1",
    externalEventId: "mid_123",
    messageMid: "mid_123",
    senderExternalId: "sender_999111",
    senderUsername: "fan_ok",
    recipientExternalId: "ig_acc_1",
    text: "Check my Bearer supersecret_token_123456 please",
    hasAttachments: false,
    attachmentTypes: [],
    eventOccurredAt: "2026-12-16T10:00:00.000Z",
  };

  const liveKey = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: baseEvent,
  });
  const sbxKey = buildInboundDedupKey({
    providerMode: "sandbox",
    connectionId: "conn-1",
    event: baseEvent,
  });
  assert.notEqual(liveKey.dedupKey, sbxKey.dedupKey);
  assert.equal(liveKey.idSource, "external_id");

  const hashFallback = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: { ...baseEvent, externalEventId: null, messageMid: null },
  });
  assert.equal(hashFallback.idSource, "content_hash");
  assert.ok(hashFallback.dedupKey.includes(":hash:"));

  const summary = buildSanitizedEventSummary(baseEvent);
  assert.equal(summary.kind, "message");
  assert.equal(String(summary.preview).includes("supersecret_token"), false);
  assert.ok(String(summary.preview).includes("[REDACTED]"));
});

test("Five-control webhook and dispatch policy keeps live dispatch locked while permitting decoupled sandbox/ingestion controls", () => {
  const baseFlags = {
    instadmGlobalKillswitch: false,
    automationDispatchKillswitch: false,
    instagramWebhooksKillswitch: false,
    instadmSandboxEnabled: true,
    instagramAutomationEnabled: false,
    instagramWebhookIngestionEnabled: false,
  };

  // Pilot paused locks live ingestion
  const pausedLive = evaluateLiveWebhookIngestionPolicy({
    flagsLoaded: true,
    flags: baseFlags,
    nodeEnv: "production",
    automationPaused: true,
    instadmModeRaw: "live",
    liveAutomationEnabled: false,
  });
  assert.equal(pausedLive.allowed, false);
  assert.equal(pausedLive.status, "paused_live_ingestion");

  // Even if live webhook ingestion flag is staged ON while automationPaused=false, outbound dispatch stays locked when LIVE_AUTOMATION_ENABLED=false
  const liveIngestionOn = evaluateLiveWebhookIngestionPolicy({
    flagsLoaded: true,
    flags: { ...baseFlags, instagramWebhookIngestionEnabled: true },
    nodeEnv: "production",
    automationPaused: false,
    instadmModeRaw: "live",
    liveAutomationEnabled: false,
  });
  assert.equal(liveIngestionOn.allowed, true);

  const outboundStillLocked = evaluateOutboundDispatchPolicy({
    flagsLoaded: true,
    flags: { ...baseFlags, instagramWebhookIngestionEnabled: true },
    nodeEnv: "production",
    automationPaused: false,
    instadmModeRaw: "live",
    liveAutomationEnabled: false,
    targetMode: "live",
  });
  assert.equal(outboundStillLocked.allowed, false);
  assert.equal(outboundStillLocked.code, "LIVE_MODE_LOCKED");

  // Webhook killswitch immediately stops live ingestion even if everything else enabled
  const webhookKilled = evaluateLiveWebhookIngestionPolicy({
    flagsLoaded: true,
    flags: {
      ...baseFlags,
      instagramWebhookIngestionEnabled: true,
      instagramWebhooksKillswitch: true,
    },
    nodeEnv: "production",
    automationPaused: false,
    instadmModeRaw: "live",
    liveAutomationEnabled: true,
  });
  assert.equal(webhookKilled.allowed, false);
  assert.equal(webhookKilled.status, "paused_by_killswitch");

  // Sandbox ingestion remains independent and active when sandbox enabled
  const sbxOk = evaluateSandboxWebhookIngestionPolicy({
    flagsLoaded: true,
    flags: baseFlags,
  });
  assert.equal(sbxOk.allowed, true);
});

test("Phase 5 Webhook Architecture & Security Contract: raw body HMAC, non-oracle responses, column RLS, and zero legacy fake queueing", () => {
  const root = process.cwd();
  const routeSrc = fs.readFileSync(
    path.join(root, "app/api/webhooks/instagram/route.ts"),
    "utf8"
  );
  assert.match(routeSrc, /verifyMetaWebhookChallenge/);
  assert.match(routeSrc, /readBoundedRawWebhookBody/);
  assert.match(routeSrc, /verifyMetaWebhookSignature/);
  assert.match(routeSrc, /status:\s*retryable\s*\?\s*503\s*:\s*500/);
  assert.doesNotMatch(routeSrc, /instagram_webhook_events/);
  assert.doesNotMatch(routeSrc, /automation_executions/);
  assert.doesNotMatch(routeSrc, /JSON\.stringify\(/);

  for (const rel of [
    "app/api/instagram/accounts/[id]/webhook-status/route.ts",
    "app/api/instadm/events/route.ts",
    "app/api/instadm/events/[id]/route.ts",
    "app/api/instadm/queue/status/route.ts",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.match(src, /requireInstadmWorkspaceAccess/, `${rel} must authorize workspace access`);
  }

  const repoSrc = fs.readFileSync(
    path.join(root, "lib/server/instadm/webhooks/repository.ts"),
    "utf8"
  );
  assert.match(repoSrc, /SANITIZED_INBOUND_EVENT_COLUMNS/);
  assert.doesNotMatch(
    repoSrc,
    /\.select\(\s*["'`]\*["'`]\s*\)/,
    "repository.ts must never select raw '*' on instadm_inbound_events"
  );

  const adminQueueSrc = fs.readFileSync(
    path.join(root, "app/api/admin/instadm/queues/route.ts"),
    "utf8"
  );
  assert.match(adminQueueSrc, /requireAdminPermission\("automation\.read"\)/);
  assert.match(adminQueueSrc, /requireAdminPermission\("automation\.ops"\)/);
});
