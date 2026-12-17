import test from "node:test";
import assert from "node:assert/strict";
import { renderConversaTemplate } from "../lib/server/instagram/conversa-core.ts";
import {
  buildTrackedLinkUrl,
  createPostbackToken,
  readPostbackToken,
  readTrackedLinkRef,
} from "../lib/server/instadm/engine/postback-token.ts";
import {
  MAX_FOLLOW_PROMPTS,
  planFollowupAfterTap,
  planInitialDeliveryStep,
  resolveActiveGate,
  responseMentionsUsername,
} from "../lib/server/instadm/engine/planner-core.ts";

const TEST_ENV = {
  INSTAGRAM_TOKEN_ENCRYPTION_KEY: "test-instadm-token-encryption-key-0001",
};

const deps = {
  renderTemplate: (tpl, ctx) => renderConversaTemplate(tpl, ctx),
  createPostbackToken: (deliveryId, maxLen) =>
    createPostbackToken(deliveryId, maxLen, TEST_ENV),
  buildTrackedButtonUrl: ({ slug, deliveryId }) =>
    buildTrackedLinkUrl(
      { origin: "https://biolio.site", slug, deliveryId },
      TEST_ENV
    ),
  randomInt: (max) => (max > 1 ? 1 : 0),
};

function makeResponse(overrides = {}) {
  return {
    publicReply: { enabled: false, variants: [] },
    message: {
      text: "Hey {username}, here is your link!",
      buttons: [{ label: "Download", url: "https://biolio.site/guide" }],
    },
    opening: { enabled: false, text: "", buttonLabel: "" },
    followGate: { enabled: false, text: "", buttonLabel: "" },
    ...overrides,
  };
}

test("Stage 6.8 planner enforces gate precedence (opening > followGate > content) and template/token rendering", () => {
  const deliveryId = "88888888-8888-4888-8888-888888888888";
  const slugs = new Map([[0, "GuideSl9"]]);

  const bothGates = makeResponse({
    publicReply: { enabled: true, variants: ["Reply A", "Sent to {username}!"] },
    opening: { enabled: true, text: "Hi {username}, ready?", buttonLabel: "Send DM" },
    followGate: { enabled: true, text: "Follow us first", buttonLabel: "Done" },
  });

  assert.equal(resolveActiveGate(bothGates)?.kind, "opening");
  assert.equal(responseMentionsUsername(bothGates), true);

  const initial = planInitialDeliveryStep(
    {
      deliveryId,
      isCommentTrigger: true,
      username: "alice",
      response: bothGates,
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
    },
    deps
  );

  assert.equal(initial.isGate, true);
  assert.equal(initial.actionKind, "opening_dm");
  assert.equal(initial.nextDeliveryStatus, "AWAITING_RESPONSE");
  assert.equal(initial.nextDeliveryStage, "AWAITING_OPENING");
  assert.equal(initial.outboundMessage.text, "Hi @alice, ready?");
  assert.equal(initial.outboundMessage.buttons?.[0]?.type, "postback");
  if (initial.outboundMessage.buttons?.[0]?.type === "postback") {
    assert.equal(
      readPostbackToken(initial.outboundMessage.buttons[0].payload, TEST_ENV),
      deliveryId
    );
  }
  assert.equal(initial.publicReplyText, "Sent to @alice!");

  // Without opening gate, follow gate wins
  const followOnly = makeResponse({
    followGate: { enabled: true, text: "Follow @studio", buttonLabel: "Verify" },
  });
  const followPlan = planInitialDeliveryStep(
    {
      deliveryId,
      isCommentTrigger: false,
      username: null,
      response: followOnly,
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
    },
    deps
  );
  assert.equal(followPlan.actionKind, "follow_gate_dm");
  assert.equal(followPlan.nextDeliveryStage, "AWAITING_FOLLOW");
  assert.equal(followPlan.publicReplyText, null);
});

test("Stage 6.8 planner sends tracked content URLs when no gate enabled, and handles tap followGate re-prompts + fail-open unknown", () => {
  const deliveryId = "99999999-9999-4999-8999-999999999999";
  const slugs = new Map([[0, "OfferAb2"]]);
  const withFollowGate = makeResponse({
    followGate: { enabled: true, text: "Please follow first", buttonLabel: "I follow" },
  });

  // Non-follower (< MAX_FOLLOW_PROMPTS) re-prompts with follow_gate_dm and increments counter
  const reprompt = planFollowupAfterTap(
    {
      deliveryId,
      username: "bob",
      followPrompts: 0,
      isFollower: false,
      response: withFollowGate,
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
    },
    deps
  );
  assert.equal(reprompt.action, "reprompt_follow");
  if (reprompt.action === "reprompt_follow") {
    assert.equal(reprompt.incrementFollowPrompts, true);
    assert.equal(reprompt.stepTag, "prompt:0");
  }

  // Max follow prompts reached -> exhausted without spamming user further
  const exhausted = planFollowupAfterTap(
    {
      deliveryId,
      username: "bob",
      followPrompts: MAX_FOLLOW_PROMPTS,
      isFollower: false,
      response: withFollowGate,
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
    },
    deps
  );
  assert.equal(exhausted.action, "exhausted");

  // Unknown follower check (null) fails OPEN -> delivers tracked link content cleanly!
  const unknownFollower = planFollowupAfterTap(
    {
      deliveryId,
      username: "bob",
      followPrompts: 1,
      isFollower: null,
      response: withFollowGate,
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
    },
    deps
  );
  assert.equal(unknownFollower.action, "send_content");
  if (unknownFollower.action === "send_content") {
    assert.equal(unknownFollower.nextDeliveryStatus, "SENT");
    assert.equal(unknownFollower.nextDeliveryStage, "COMPLETED");
    const btn = unknownFollower.outboundMessage.buttons?.[0];
    assert.equal(btn?.type, "web_url");
    if (btn?.type === "web_url") {
      const url = new URL(btn.url);
      assert.equal(url.pathname, "/l/OfferAb2");
      assert.equal(readTrackedLinkRef(url.searchParams.get("r"), TEST_ENV), deliveryId);
    }
  }
});
