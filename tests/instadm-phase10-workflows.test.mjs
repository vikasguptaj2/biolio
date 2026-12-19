import test from "node:test";
import assert from "node:assert/strict";
import {
  ConversaMatchMode,
  ConversaPostScope,
  matchConversaKeywords,
  selectConversaAutomation,
  validateCreateAutomationInput,
} from "../lib/server/instagram/conversa-core.ts";

test("Phase 10.5 automation matcher handles Unicode, emoji, whitespace, empty keywords & precedence edge cases", () => {
  assert.equal(matchConversaKeywords("   ", ["guide"], true).matched, false);
  assert.equal(matchConversaKeywords("hello", ["", "   "], true).matched, false);
  assert.equal(matchConversaKeywords("   GUI\u0301A!  🔥 ", ["guia"], true).matched, true);
  assert.equal(matchConversaKeywords("पाठ भेजो", ["पाठ"], true).matched, true);
  assert.equal(matchConversaKeywords("पठ भेजो", ["पाठ"], true).matched, false);

  const candidates = [
    {
      id: "any-kw-old",
      postScope: ConversaPostScope.ANY,
      mediaIds: [],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    },
    {
      id: "any-kw-new",
      postScope: ConversaPostScope.ANY,
      mediaIds: [],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-05T00:00:00Z"),
    },
    {
      id: "buf-kw",
      postScope: ConversaPostScope.BUFFER_POST,
      mediaIds: ["media-buf-1"],
      scopeResolvedAt: new Date("2026-12-06T00:00:00Z"),
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-04T00:00:00Z"),
    },
    {
      id: "next-kw",
      postScope: ConversaPostScope.NEXT_POST,
      mediaIds: ["media-next-1"],
      scopeResolvedAt: new Date("2026-12-07T00:00:00Z"),
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-03T00:00:00Z"),
    },
    {
      id: "specific-kw",
      postScope: ConversaPostScope.SPECIFIC,
      mediaIds: ["media-spec-1"],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-02T00:00:00Z"),
    },
  ];

  // Specific wins even when older than ANY/NEXT/BUFFER
  assert.equal(
    selectConversaAutomation(candidates, { text: "guide", mediaIds: ["media-spec-1"] })?.automation.id,
    "specific-kw"
  );
  // Resolved NEXT_POST wins over ANY
  assert.equal(
    selectConversaAutomation(candidates, { text: "guide", mediaIds: ["media-next-1"] })?.automation.id,
    "next-kw"
  );
  // Resolved BUFFER_POST wins over ANY
  assert.equal(
    selectConversaAutomation(candidates, { text: "guide", mediaIds: ["media-buf-1"] })?.automation.id,
    "buf-kw"
  );
  // Newest tie-break on ANY
  assert.equal(
    selectConversaAutomation(candidates, { text: "guide", mediaIds: ["media-unmatched"] })?.automation.id,
    "any-kw-new"
  );
});

test("Phase 10.5 rejects unsafe button schemes and enforces Meta payload limits", () => {
  const unsafeUrl = validateCreateAutomationInput({
    name: "Bad URL Rule",
    channelId: "conn_1",
    triggerType: "COMMENT",
    postScope: "ANY",
    matchMode: "KEYWORDS",
    keywords: ["hi"],
    response: {
      publicReply: { enabled: false, variants: [] },
      message: {
        text: "Click",
        buttons: [{ label: "Bad", url: "javascript:alert(1)" }],
      },
      opening: { enabled: false, text: "", buttonLabel: "" },
      followGate: { enabled: false, text: "", buttonLabel: "", notFollowingText: "" },
    },
  });
  assert.equal(unsafeUrl.ok, false);
  if (!unsafeUrl.ok) {
    assert.ok(unsafeUrl.fields["response.message.buttons.0.url"]?.includes("invalid_url"));
  }

  const tooManyButtons = validateCreateAutomationInput({
    name: "Too Many Buttons",
    channelId: "conn_1",
    triggerType: "COMMENT",
    postScope: "ANY",
    matchMode: "KEYWORDS",
    keywords: ["hi"],
    response: {
      publicReply: { enabled: false, variants: [] },
      message: {
        text: "Pick one",
        buttons: [
          { label: "One", url: "https://example.com/1" },
          { label: "Two", url: "https://example.com/2" },
          { label: "Three", url: "https://example.com/3" },
          { label: "Four", url: "https://example.com/4" },
        ],
      },
      opening: { enabled: false, text: "", buttonLabel: "" },
      followGate: { enabled: false, text: "", buttonLabel: "", notFollowingText: "" },
    },
  });
  assert.equal(tooManyButtons.ok, false);
  if (!tooManyButtons.ok) {
    assert.ok(tooManyButtons.fields["response.message.buttons"]?.includes("too_many"));
  }
});
