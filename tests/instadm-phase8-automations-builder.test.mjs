import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  filterAndSortAutomations,
  renderPreviewTemplate,
  testDraftKeywordMatch,
  validateAutomationDraftClient,
} from "../lib/instadm/builder-preview-core.ts";
import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

test("Stage 8.2 keyword tester and template preview match Conversa Unicode and @handle rules", () => {
  const wholeRes = testDraftKeywordMatch(
    { matchMode: "KEYWORDS", keywords: ["Guía", "prompt"], wholeWord: true },
    "Hey send the guia please!"
  );
  assert.equal(wholeRes.matches, true);
  assert.equal(wholeRes.matchedKeyword, "Guía");

  const blockedSubstring = testDraftKeywordMatch(
    { matchMode: "KEYWORDS", keywords: ["guide"], wholeWord: true },
    "misguided attempt"
  );
  assert.equal(blockedSubstring.matches, false);

  const anyRes = testDraftKeywordMatch(
    { matchMode: "ANYTHING", keywords: [], wholeWord: true },
    "anything goes"
  );
  assert.equal(anyRes.matches, true);
  assert.equal(anyRes.mode, "ANYTHING");

  assert.equal(
    renderPreviewTemplate("Hey {username}, check @{username}!", "ana.rios"),
    "Hey @ana.rios, check @ana.rios!"
  );
});

test("Stage 8.2 builder client validation enforces limits, scope selections, and http(s) URLs", () => {
  const badDraft = {
    name: "   ",
    channelId: "",
    triggerType: "COMMENT",
    postScope: "SPECIFIC",
    mediaIds: [],
    bufferPostId: null,
    matchMode: "KEYWORDS",
    keywords: [],
    wholeWord: true,
    oncePerContact: true,
    response: {
      publicReply: { enabled: true, variants: [] },
      opening: { enabled: true, text: "", buttonLabel: "A".repeat(25) },
      followGate: { enabled: true, text: "", buttonLabel: "" },
      message: {
        text: "",
        buttons: [{ label: "", url: "javascript:alert(1)" }],
      },
    },
  };

  const errors = validateAutomationDraftClient(badDraft);
  assert.ok(errors.name?.length);
  assert.ok(errors.channelId?.length);
  assert.ok(errors.mediaIds?.length);
  assert.ok(errors.keywords?.length);
  assert.ok(errors["response.publicReply.variants"]?.length);
  assert.ok(errors["response.opening.text"]?.length);
  assert.ok(errors["response.opening.buttonLabel"]?.length);
  assert.ok(errors["response.followGate.text"]?.length);
  assert.ok(errors["response.followGate.buttonLabel"]?.length);
  assert.ok(errors["response.message.text"]?.length);
  assert.ok(errors["response.message.buttons.0.label"]?.length);
  assert.ok(errors["response.message.buttons.0.url"]?.length);

  const validDraft = {
    name: "VIP Prompt Pack",
    channelId: "ch-1",
    triggerType: "COMMENT",
    postScope: "ANY",
    mediaIds: [],
    bufferPostId: null,
    matchMode: "KEYWORDS",
    keywords: ["prompt"],
    wholeWord: true,
    oncePerContact: true,
    response: {
      publicReply: { enabled: true, variants: ["Sent @{username}!"] },
      opening: { enabled: true, text: "Tap below", buttonLabel: "Send!" },
      followGate: { enabled: true, text: "Follow us!", buttonLabel: "Verified" },
      message: {
        text: "Enjoy {username}!",
        buttons: [{ label: "Download", url: "https://example.com/pack" }],
      },
    },
  };
  assert.deepEqual(validateAutomationDraftClient(validDraft), {});
});

test("Stage 8.2 automations filter and sort preserve deterministic order", () => {
  const rules = [
    {
      id: "r1",
      channelId: "c1",
      name: "Beta Rule",
      status: "PAUSED",
      triggerType: "MESSAGE",
      postScope: "ANY",
      keywords: ["beta"],
      stats: { triggered: 1, sent: 1, failed: 0, clicks: 5 },
      updatedAt: "2026-12-10T10:00:00.000Z",
    },
    {
      id: "r2",
      channelId: "c1",
      name: "Alpha Prompt",
      status: "ACTIVE",
      triggerType: "COMMENT",
      postScope: "ANY",
      keywords: ["guide"],
      stats: { triggered: 10, sent: 9, failed: 0, clicks: 2 },
      updatedAt: "2026-12-12T10:00:00.000Z",
    },
  ];
  const channels = new Map([["c1", "creator_one"]]);

  const searched = filterAndSortAutomations(rules, {
    status: "ALL",
    query: "guide",
    sort: "updated_desc",
    channelNamesById: channels,
  });
  assert.deepEqual(searched.map((r) => r.id), ["r2"]);

  const byClicks = filterAndSortAutomations(rules, {
    status: "ALL",
    query: "",
    sort: "clicks_desc",
    channelNamesById: channels,
  });
  assert.deepEqual(byClicks.map((r) => r.id), ["r1", "r2"]);
});

test("Stage 8.2 UI preserves E2E builder hooks, hydration safety, and EN/ES dictionary parity", () => {
  assert.deepEqual(
    Object.keys(INSTADM_MESSAGES_EN.automations).sort(),
    Object.keys(INSTADM_MESSAGES_ES.automations).sort()
  );

  const builderSrc = readSource("components/instadm/automation-builder-client.tsx");
  assert.match(builderSrc, /useIsHydrated\(\)/);
  assert.ok(builderSrc.includes("formatUtcDateTime"));
  assert.ok(builderSrc.includes('id="auto-name"'));
  assert.ok(builderSrc.includes('id="auto-channel"'));
  assert.ok(builderSrc.includes("4. Public comment reply variants"));
  assert.ok(builderSrc.includes("Interactive gates (before final DM link)"));
  assert.ok(builderSrc.includes('id="dm-message-text"'));
  assert.ok(builderSrc.includes('data-testid={`tracked-link-${idx}`}'));
  assert.ok(builderSrc.includes('data-testid="builder-tester-input"'));
  assert.ok(builderSrc.includes('data-testid="builder-dm-preview"'));
  assert.ok(builderSrc.includes('data-testid="builder-error-summary"'));

  const listSrc = readSource("components/instadm/automations-client.tsx");
  assert.match(listSrc, /useIsHydrated\(\)/);
  assert.ok(listSrc.includes("formatUtcDateTime"));
  assert.ok(listSrc.includes('data-testid="automations-search-input"'));
  assert.ok(listSrc.includes('data-testid="automations-sort-select"'));
});
