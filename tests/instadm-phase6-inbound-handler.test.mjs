import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildOutboundDeliveryDedupKey,
  extractInboundTriggerDetails,
  verifyPostbackDeliveryOwnership,
} from "../lib/server/instadm/engine/inbound-event-handler-core.ts";
import { buildSandboxWebhookEnvelope } from "../lib/server/instadm/webhooks/sandbox-fixtures.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.10 inbound handler core scopes delivery dedup keys and verifies postback sender ownership", () => {
  const dedup = buildOutboundDeliveryDedupKey({
    providerMode: "sandbox",
    ruleId: "rule-1",
    triggerKind: "story_reply",
    externalEventId: "mid-1",
    inboundEventId: "in-1",
  });
  assert.equal(dedup, "sandbox:rule-1:story_reply:mid-1");

  const storyDetails = extractInboundTriggerDetails(
    {
      channel: "instagram",
      kind: "story_reply",
      externalAccountId: "ig-1",
      externalEventId: "mid-1",
      messageMid: "mid-1",
      recipientExternalId: "ig-1",
      senderExternalId: "sender-9",
      senderUsername: "alice",
      storyId: "story-1",
      storyUrl: null,
      text: "GUIDE",
      hasAttachments: false,
      attachmentTypes: [],
      eventOccurredAt: null,
    },
    "in-1"
  );
  assert.equal(storyDetails.triggerKind, "story_reply");
  assert.equal(storyDetails.senderExternalId, "sender-9");

  const baseDelivery = {
    id: "del-1",
    workspaceId: "ws-1",
    connectionId: "conn-1",
    contactExternalId: "sender-9",
    status: "AWAITING_RESPONSE",
    stage: "AWAITING_OPENING",
  };
  assert.equal(
    verifyPostbackDeliveryOwnership({
      delivery: baseDelivery,
      expectedWorkspaceId: "ws-1",
      expectedConnectionId: "conn-1",
      senderExternalId: "sender-9",
    }),
    true
  );

  // Reject cross-sender spoof
  assert.equal(
    verifyPostbackDeliveryOwnership({
      delivery: baseDelivery,
      expectedWorkspaceId: "ws-1",
      expectedConnectionId: "conn-1",
      senderExternalId: "attacker-1",
    }),
    false
  );

  // Reject SENT delivery (already completed)
  assert.equal(
    verifyPostbackDeliveryOwnership({
      delivery: { ...baseDelivery, status: "SENT", stage: "COMPLETED" },
      expectedWorkspaceId: "ws-1",
      expectedConnectionId: "conn-1",
      senderExternalId: "sender-9",
    }),
    false
  );
});

test("Stage 6.10 sandbox webhook fixtures honor senderExternalIdOverride for exact tap continuation", () => {
  const built = buildSandboxWebhookEnvelope({
    accountExternalId: "ig-1",
    kind: "postback",
    username: "alice",
    text: "Tap button",
    senderExternalIdOverride: "exact-contact-ext-42",
    postbackPayload: "cv1.del-1.sig",
  });
  assert.equal(built.senderExternalId, "exact-contact-ext-42");
  assert.equal(built.postbackPayload, "cv1.del-1.sig");
});

test("Stage 6.10 inbound handler & sandbox tap enforce HMAC postback read and PG queue RPCs", () => {
  const handlerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/inbound-event-handler.ts"),
    "utf8"
  );
  assert.match(handlerSrc, /import "server-only"/);
  assert.match(handlerSrc, /readPostbackToken/);
  assert.match(handlerSrc, /instadm_plan_delivery_with_actions/);
  assert.match(handlerSrc, /instadm_record_postback_continuation_v2/);
  assert.match(handlerSrc, /selectMatchingAutomationForEvent/);

  const accountsSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/accounts/service.ts"),
    "utf8"
  );
  assert.match(accountsSrc, /export async function simulateSandboxAccountTap/);
  assert.match(accountsSrc, /senderExternalIdOverride: delivery\.contact_external_id/);
});
