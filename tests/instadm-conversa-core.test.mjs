import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONVERSA_LIMITS,
  ConversaAutomationStatus,
  ConversaMatchMode,
  ConversaPostScope,
  ConversaTriggerType,
  isAllowedHttpUrl,
  mapLegacyMatchModeToConversa,
  matchConversaKeywords,
  normalizeConversaText,
  parseInstagramWebhookPayload,
  renderConversaTemplate,
  selectConversaAutomation,
  validateCreateAutomationInput,
  validateSetAutomationStatusInput,
} from "../lib/server/instagram/conversa-core.ts";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("Conversa keyword normalization folds Latin accents while preserving non-Latin combining marks", () => {
  assert.equal(normalizeConversaText("PRECIO!!"), "precio");
  assert.equal(normalizeConversaText("info 🙏"), "info");

  const latinAccent = matchConversaKeywords("¡Hola! Quiero INFORMACIÓN ahora.", ["informacion"], true);
  assert.deepEqual(latinAccent, { matched: true, keyword: "informacion" });

  // Devanagari vowel sign aa (\u093e): distinct words must not merge
  const devanagariDiff = matchConversaKeywords("कम करो", ["काम"], true);
  assert.equal(devanagariDiff.matched, false);
  const devanagariExact = matchConversaKeywords("काम करो!", ["काम"], true);
  assert.deepEqual(devanagariExact, { matched: true, keyword: "काम" });
});

test("Conversa matcher enforces whole-word vs substring boundaries and phrase edges", () => {
  assert.equal(matchConversaKeywords("Send me the GUIDE!", ["guide"], true).matched, true);
  assert.equal(matchConversaKeywords("That was completely misguided", ["guide"], true).matched, false);
  assert.equal(matchConversaKeywords("Need more information", ["info"], true).matched, false);
  assert.equal(matchConversaKeywords("Need more information", ["info"], false).matched, true);
  assert.equal(matchConversaKeywords("Please send info soon", ["send info"], true).matched, true);
  assert.equal(matchConversaKeywords("Please resend info soon", ["send info"], true).matched, false);
});

test("Conversa rule selector enforces SPECIFIC > ANY, KEYWORDS > ANYTHING, newest tie-break", () => {
  const candidates = [
    {
      id: "any-new",
      postScope: ConversaPostScope.ANY,
      mediaIds: [],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.ANYTHING,
      keywords: [],
      wholeWord: true,
      createdAt: new Date("2026-12-10T12:00:00Z"),
    },
    {
      id: "spec-anything-older",
      postScope: ConversaPostScope.SPECIFIC,
      mediaIds: ["media-org-1"],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.ANYTHING,
      keywords: [],
      wholeWord: true,
      createdAt: new Date("2026-12-08T12:00:00Z"),
    },
    {
      id: "spec-keyword-newer",
      postScope: ConversaPostScope.SPECIFIC,
      mediaIds: ["media-org-1"],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-09T12:00:00Z"),
    },
    {
      id: "other-post",
      postScope: ConversaPostScope.SPECIFIC,
      mediaIds: ["media-other"],
      scopeResolvedAt: null,
      matchMode: ConversaMatchMode.KEYWORDS,
      keywords: ["guide"],
      wholeWord: true,
      createdAt: new Date("2026-12-11T12:00:00Z"),
    },
  ];

  // Ad media ID + organic media ID matches specific rule bound to organic post
  const selected = selectConversaAutomation(candidates, {
    text: "Send the guide please",
    mediaIds: ["media-ad-99", "media-org-1"],
  });
  assert.equal(selected?.automation.id, "spec-keyword-newer");
  assert.equal(selected?.matchedKeyword, "guide");

  // Non-matching keyword falls back to post-bound ANYTHING rather than global ANY
  const fallbackPost = selectConversaAutomation(candidates, {
    text: "Loving this reel",
    mediaIds: ["media-org-1"],
  });
  assert.equal(fallbackPost?.automation.id, "spec-anything-older");
  assert.equal(fallbackPost?.matchedKeyword, null);

  // Unmatched post falls back to global ANY
  const globalMatch = selectConversaAutomation(candidates, {
    text: "Loving this other reel",
    mediaIds: ["media-unlisted"],
  });
  assert.equal(globalMatch?.automation.id, "any-new");
});

test("Conversa template renderer handles {username}, space collapsing, and unknown placeholders", () => {
  assert.equal(
    renderConversaTemplate("Hey {username}, check {unknown} now!", { username: "aria" }),
    "Hey @aria, check {unknown} now!"
  );
  assert.equal(
    renderConversaTemplate("Hey  {username}  welcome!", { username: "@aria" }),
    "Hey @aria welcome!"
  );
  assert.equal(
    renderConversaTemplate("Hey {username} welcome!", { username: null }),
    "Hey welcome!"
  );
});

test("Conversa validation enforces Meta limits, http(s)-only buttons, and cross-field constraints", () => {
  assert.equal(isAllowedHttpUrl("https://biolio.site/aria"), true);
  assert.equal(isAllowedHttpUrl("javascript:alert(1)"), false);
  assert.equal(isAllowedHttpUrl("data:text/html,xss"), false);

  const valid = validateCreateAutomationInput({
    name: "City Guide Flow",
    channelId: "conn_1",
    triggerType: ConversaTriggerType.COMMENT,
    postScope: ConversaPostScope.SPECIFIC,
    mediaIds: ["1790001"],
    matchMode: ConversaMatchMode.KEYWORDS,
    keywords: ["GUIDE"],
    response: {
      publicReply: { enabled: true, variants: ["Sent it over!", "Check your DMs"] },
      message: {
        text: "Hey {username}, here is your guide.",
        buttons: [{ label: "Open Guide", url: "https://biolio.site/aria" }],
      },
      opening: { enabled: true, text: "Ready for the link?", buttonLabel: "Yes please" },
      followGate: { enabled: false, text: "", buttonLabel: "" },
    },
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.status, ConversaAutomationStatus.DRAFT);
  }

  const invalid = validateCreateAutomationInput({
    name: "Bad DM Flow",
    channelId: "conn_1",
    triggerType: ConversaTriggerType.MESSAGE,
    matchMode: ConversaMatchMode.KEYWORDS,
    keywords: [],
    response: {
      publicReply: { enabled: true, variants: [] },
      message: {
        text: "x".repeat(CONVERSA_LIMITS.dmTextLength + 1),
        buttons: [
          { label: "Too Long Button Label Text", url: "javascript:alert(1)" },
          { label: "B2", url: "https://a.example" },
          { label: "B3", url: "https://b.example" },
          { label: "B4", url: "https://c.example" },
        ],
      },
      opening: { enabled: true, text: "", buttonLabel: "" },
    },
  });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.ok(invalid.fields.keywords?.includes("keywords_required"));
    assert.ok(invalid.fields["response.publicReply.enabled"]?.includes("public_reply_comment_only"));
    assert.ok(invalid.fields["response.message.text"]?.includes("too_long"));
    assert.ok(invalid.fields["response.message.buttons.0.url"]?.includes("invalid_url"));
    assert.ok(invalid.fields["response.message.buttons"]?.includes("too_many"));
    assert.ok(invalid.fields["response.opening.text"]?.includes("required"));
  }

  const statusCheck = validateSetAutomationStatusInput({ status: "ACTIVE" });
  assert.equal(statusCheck.ok, true);
});

test("Instagram webhook parser normalizes comments, DMs, story replies, postbacks, and drops echoes/self-events", () => {
  const events = parseInstagramWebhookPayload({
    object: "instagram",
    entry: [
      {
        id: "ig-acct-1",
        time: 1734000000,
        changes: [
          {
            field: "comments",
            value: {
              id: "c-self",
              text: "GUIDE",
              from: { id: "ig-acct-1", username: "owner" },
              media: { id: "m-1" },
            },
          },
          {
            field: "comments",
            value: {
              id: "c-valid",
              text: "Send GUIDE!",
              created_time: 1734000100,
              from: { id: "user-2", username: "visitor" },
              media: { id: "m-ad-1", original_media_id: "m-org-1" },
            },
          },
        ],
        messaging: [
          {
            sender: { id: "ig-acct-1" },
            message: { mid: "m-self", text: "Hello" },
          },
          {
            sender: { id: "user-3" },
            message: { mid: "m-echo", text: "Echoed", is_echo: true },
          },
          {
            sender: { id: "user-3" },
            message: {
              mid: "m-story",
              text: "Love this story!",
              reply_to: { story: { id: "story-9" } },
            },
          },
          {
            sender: { id: "user-4" },
            postback: { payload: "cv1.deliv_1.sig123" },
          },
          {
            sender: { id: "user-5" },
            message: {
              mid: "m-qr",
              text: "Check now",
              quick_reply: { payload: "c1.deliv_2.sig456" },
            },
          },
        ],
      },
    ],
  });

  assert.equal(events.length, 4);
  assert.deepEqual(events[0], {
    kind: "comment",
    accountExternalId: "ig-acct-1",
    commentId: "c-valid",
    text: "Send GUIDE!",
    author: { externalId: "user-2", username: "visitor" },
    mediaIds: ["m-ad-1", "m-org-1"],
    createdTime: 1734000100,
  });
  assert.deepEqual(events[1], {
    kind: "message",
    accountExternalId: "ig-acct-1",
    messageId: "m-story",
    text: "Love this story!",
    sender: { externalId: "user-3" },
    isStoryReply: true,
  });
  assert.deepEqual(events[2], {
    kind: "postback",
    accountExternalId: "ig-acct-1",
    sender: { externalId: "user-4" },
    payload: "cv1.deliv_1.sig123",
  });
  assert.deepEqual(events[3], {
    kind: "postback",
    accountExternalId: "ig-acct-1",
    sender: { externalId: "user-5" },
    payload: "c1.deliv_2.sig456",
  });

  assert.deepEqual(parseInstagramWebhookPayload({ object: "page", entry: [] }), []);
  assert.deepEqual(parseInstagramWebhookPayload(null), []);
});

test("Legacy Biolio match mode adapter and Conversa MIT license attribution exist cleanly", () => {
  assert.equal(mapLegacyMatchModeToConversa("all_comments").matchMode, ConversaMatchMode.ANYTHING);
  assert.equal(mapLegacyMatchModeToConversa("contains").wholeWord, false);
  assert.equal(mapLegacyMatchModeToConversa("exact_token").wholeWord, true);

  const licenseTxt = fs.readFileSync(
    path.join(webRoot, "lib/server/instagram/CONVERSA-LICENSE.txt"),
    "utf8"
  );
  assert.match(licenseTxt, /MIT License/);
  assert.match(licenseTxt, /Demóstenes García/);
  assert.match(licenseTxt, /e729bc18744d1a27b60c907d1ad1b245aea993e8/);
});

test("Phase 1 cleanup removes synthetic IG connection creation and fake accepted dispatch", () => {
  const workflowsSrc = fs.readFileSync(
    path.join(webRoot, "app/api/automation/workflows/route.ts"),
    "utf8"
  );
  assert.doesNotMatch(workflowsSrc, /178414_/, "Must never fabricate synthetic Instagram account IDs");
  assert.match(workflowsSrc, /NO_CONNECTED_INSTAGRAM_ACCOUNT/);
  assert.match(workflowsSrc, /DIRECT_CONNECTION_MUTATION_REMOVED/);
  assert.match(workflowsSrc, /parsedDest\.protocol !== "https:"/);

  const drainSrc = fs.readFileSync(
    path.join(webRoot, "app/api/jobs/drain/route.ts"),
    "utf8"
  );
  assert.doesNotMatch(drainSrc, /status:\s*["']accepted["']/, "Must never mark queued executions accepted without real Meta delivery");
  assert.doesNotMatch(drainSrc, /automation_monthly_actions_used/, "Must never debit monthly quota without real Meta send");
  assert.match(drainSrc, /OUTBOUND_WORKER_REQUIRED/);
  assert.match(drainSrc, /status:\s*501/);
});
