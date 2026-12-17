import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectConversaAutomation } from "../lib/server/instagram/conversa-core.ts";
import {
  buildSelectorEventInput,
  mapWebhookEventKindToTriggerType,
  toSelectableAutomationCandidate,
} from "../lib/server/instadm/engine/selector-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function makeAutomation(overrides) {
  return {
    id: "rule-default",
    workspaceId: "ws-1",
    channelId: "conn-1",
    name: "Rule",
    status: "ACTIVE",
    triggerType: "COMMENT",
    postScope: "ANY",
    mediaIds: [],
    targetMediaIds: [],
    bufferPostId: null,
    matchMode: "ANYTHING",
    keywords: [],
    wholeWord: true,
    oncePerContact: true,
    priority: 100,
    currentVersionId: "ver-1",
    armedAt: null,
    scopeResolvedAt: null,
    response: {
      publicReply: { enabled: false, variants: [] },
      message: { text: "Hi", buttons: [] },
      opening: { enabled: false, text: "", buttonLabel: "" },
      followGate: { enabled: false, text: "", buttonLabel: "" },
    },
    stats: { triggered: 0, sent: 0, failed: 0, clicks: 0 },
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    ...overrides,
  };
}

test("Stage 6.7 selector prefers SPECIFIC/ad-promoted post > ANY, KEYWORDS > ANYTHING, and newest createdAt", () => {
  const anyAnything = toSelectableAutomationCandidate(
    makeAutomation({
      id: "any-anything",
      postScope: "ANY",
      matchMode: "ANYTHING",
      createdAt: "2026-12-17T05:00:00.000Z",
    })
  );
  const anyKeyword = toSelectableAutomationCandidate(
    makeAutomation({
      id: "any-keyword",
      postScope: "ANY",
      matchMode: "KEYWORDS",
      keywords: ["GUIDE"],
      createdAt: "2026-12-17T01:00:00.000Z",
    })
  );
  const specificOld = toSelectableAutomationCandidate(
    makeAutomation({
      id: "specific-old",
      postScope: "SPECIFIC",
      targetMediaIds: ["promoted-orig-1"],
      matchMode: "KEYWORDS",
      keywords: ["guide"],
      createdAt: "2026-12-17T02:00:00.000Z",
    })
  );
  const specificNewer = toSelectableAutomationCandidate(
    makeAutomation({
      id: "specific-new",
      postScope: "NEXT_POST",
      targetMediaIds: ["promoted-orig-1"],
      scopeResolvedAt: "2026-12-17T03:00:00.000Z",
      matchMode: "KEYWORDS",
      keywords: ["GUIDE"],
      createdAt: "2026-12-17T04:00:00.000Z",
    })
  );

  // Ad comment carries both promoted originalMediaId + ad mediaId
  const commentInput = buildSelectorEventInput({
    channel: "instagram",
    kind: "comment",
    externalAccountId: "ig-1",
    externalEventId: "cmt-1",
    commentId: "cmt-1",
    parentId: null,
    mediaId: "ad-media-99",
    mediaProductType: "AD",
    adId: "ad-1",
    originalMediaId: "promoted-orig-1",
    senderExternalId: "u-1",
    senderUsername: "alice",
    text: "Send the GUIDE please!",
    eventOccurredAt: "2026-12-17T06:00:00.000Z",
  });

  assert.equal(commentInput.triggerType, "COMMENT");
  assert.deepEqual(commentInput.mediaIds, ["promoted-orig-1", "ad-media-99"]);
  assert.equal(commentInput.preferredScopeMediaId, "promoted-orig-1");

  const picked = selectConversaAutomation(
    [anyAnything, anyKeyword, specificOld, specificNewer],
    { text: commentInput.text, mediaIds: commentInput.mediaIds }
  );
  assert.equal(picked?.automation.id, "specific-new");
  assert.equal(picked?.matchedKeyword, "GUIDE");

  // Unmatched specific post falls back to anyKeyword over anyAnything
  const otherPostPicked = selectConversaAutomation(
    [anyAnything, anyKeyword, specificNewer],
    { text: "GUIDE please", mediaIds: ["unrelated-media"] }
  );
  assert.equal(otherPostPicked?.automation.id, "any-keyword");
});

test("Stage 6.7 selector treats both DM messages and story replies as MESSAGE triggers cleanly", () => {
  assert.equal(mapWebhookEventKindToTriggerType("message"), "MESSAGE");
  assert.equal(mapWebhookEventKindToTriggerType("story_reply"), "MESSAGE");

  const storyInput = buildSelectorEventInput({
    channel: "instagram",
    kind: "story_reply",
    externalAccountId: "ig-1",
    externalEventId: "msg-1",
    messageMid: "msg-1",
    recipientExternalId: "ig-1",
    senderExternalId: "u-1",
    senderUsername: "alice",
    storyId: "story-1",
    storyUrl: null,
    text: "pricing",
    hasAttachments: false,
    attachmentTypes: [],
    eventOccurredAt: "2026-12-17T06:00:00.000Z",
  });
  assert.equal(storyInput.triggerType, "MESSAGE");
  assert.equal(storyInput.mediaIds, undefined);

  const dmRule = toSelectableAutomationCandidate(
    makeAutomation({
      id: "dm-pricing",
      triggerType: "MESSAGE",
      postScope: "ANY",
      matchMode: "KEYWORDS",
      keywords: ["pricing"],
    })
  );
  const picked = selectConversaAutomation([dmRule], { text: storyInput.text });
  assert.equal(picked?.automation.id, "dm-pricing");
});

test("Stage 6.7 selector service wires resolveScopesForComment + ACTIVE status + selectConversaAutomation", () => {
  const src = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/selector.ts"),
    "utf8"
  );
  assert.match(src, /import "server-only"/);
  assert.match(src, /\.eq\("status", "ACTIVE"\)/);
  assert.match(src, /resolveScopesForComment/);
  assert.match(src, /selectConversaAutomation/);
});
