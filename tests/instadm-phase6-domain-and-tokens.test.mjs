import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTOMATION_FIELD_LIMITS,
  clampAnalyticsDays,
  clampPageLimit,
  decodeCursor,
  draftFromAutomation,
  draftToInput,
  emptyAutomationDraft,
  encodeCursor,
  getFirstFieldError,
  mapDbDeliveryStatusToDisplay,
  normalizeAutomationStatusFilter,
  normalizeDeliveryStatusFilter,
  normalizeProviderModeFilter,
} from "../lib/instadm/automation-schemas.ts";
import {
  CONVERSA_LIMITS,
  validateAutomationResponseInput,
  validateCreateAutomationInput,
  validateSetAutomationStatusInput,
  validateUpdateAutomationInput,
} from "../lib/server/instagram/conversa-core.ts";
import {
  buildTrackedLinkUrl,
  createPostbackToken,
  createTrackedLinkRef,
  generateTrackedLinkSlug,
  hashTrackedLinkVisitor,
  isValidTrackedLinkSlug,
  readPostbackToken,
  readTrackedLinkRef,
  TRACKED_LINK_SLUG_ALPHABET,
} from "../lib/server/instadm/engine/postback-token.ts";

const TEST_ENV = {
  INSTAGRAM_TOKEN_ENCRYPTION_KEY: "test-instadm-token-encryption-key-0001",
  INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS: "previous-instadm-token-encryption-key-9999",
  VISITOR_HASH_SALT: "test-visitor-hash-salt-2026",
  ADMIN_SESSION_SECRET: "forbidden-admin-session-secret-should-never-be-used",
  SUPABASE_SERVICE_ROLE_KEY: "forbidden-service-role-key-should-never-be-used",
};

test("Stage 6.2 schema limits stay aligned with Conversa core and draft helpers strip MESSAGE-incompatible options", () => {
  assert.deepEqual(AUTOMATION_FIELD_LIMITS, {
    keywordsPerAutomation: CONVERSA_LIMITS.keywordsPerAutomation,
    keywordLength: CONVERSA_LIMITS.keywordLength,
    publicReplyVariants: CONVERSA_LIMITS.publicReplyVariants,
    publicReplyLength: CONVERSA_LIMITS.publicReplyLength,
    dmTextLength: CONVERSA_LIMITS.dmTextLength,
    dmButtons: CONVERSA_LIMITS.dmButtons,
    buttonLabelLength: CONVERSA_LIMITS.buttonLabelLength,
    urlLength: CONVERSA_LIMITS.urlLength,
    mediaIdsPerAutomation: CONVERSA_LIMITS.mediaIdsPerAutomation,
    automationNameLength: CONVERSA_LIMITS.automationNameLength,
  });

  const bufferDraft = emptyAutomationDraft({
    channelId: "11111111-1111-4111-8111-111111111111",
    bufferPostId: "buf_post_1",
  });
  assert.equal(bufferDraft.postScope, "BUFFER_POST");
  assert.equal(bufferDraft.bufferPostId, "buf_post_1");

  const switchedToDm = draftToInput({
    ...bufferDraft,
    name: "DM Flow",
    triggerType: "MESSAGE",
    postScope: "SPECIFIC",
    mediaIds: ["media-1"],
    matchMode: "ANYTHING",
    keywords: ["stale-keyword"],
    response: {
      publicReply: { enabled: true, variants: ["Sent!"] },
      message: { text: "Hello", buttons: [] },
      opening: { enabled: false, text: "", buttonLabel: "" },
      followGate: { enabled: false, text: "", buttonLabel: "" },
    },
  });
  assert.equal(switchedToDm.postScope, "ANY");
  assert.deepEqual(switchedToDm.mediaIds, []);
  assert.equal(switchedToDm.bufferPostId, null);
  assert.deepEqual(switchedToDm.keywords, []);
  assert.deepEqual(switchedToDm.response, {
    publicReply: { enabled: false, variants: [] },
    message: { text: "Hello", buttons: [] },
    opening: { enabled: false, text: "", buttonLabel: "" },
    followGate: { enabled: false, text: "", buttonLabel: "" },
  });

  const validated = validateCreateAutomationInput(switchedToDm);
  assert.equal(validated.ok, true);

  const hydratedDraft = draftFromAutomation({
    id: "22222222-2222-4222-8222-222222222222",
    workspaceId: "33333333-3333-4333-8333-333333333333",
    channelId: "11111111-1111-4111-8111-111111111111",
    name: "Comment Link",
    status: "ACTIVE",
    triggerType: "COMMENT",
    postScope: "ANY",
    mediaIds: [],
    targetMediaIds: [],
    bufferPostId: null,
    matchMode: "KEYWORDS",
    keywords: ["GUIDE"],
    wholeWord: true,
    oncePerContact: true,
    priority: 100,
    currentVersionId: "44444444-4444-4444-8444-444444444444",
    armedAt: null,
    scopeResolvedAt: null,
    response: {
      publicReply: { enabled: true, variants: ["Sent DM!"] },
      message: {
        text: "Grab it here",
        buttons: [{ label: "Get Guide", url: "https://biolio.site/guide" }],
      },
      opening: { enabled: false, text: "", buttonLabel: "" },
      followGate: { enabled: true, text: "Follow first", buttonLabel: "I follow" },
    },
    stats: { triggered: 1, sent: 1, failed: 0, clicks: 0 },
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
  assert.equal(hydratedDraft.name, "Comment Link");
  assert.equal(hydratedDraft.response.message.buttons[0].label, "Get Guide");
});

test("Stage 6.2 Conversa validation enforces Meta button/URL limits, gate fields, and status transitions", () => {
  const badUrl = validateAutomationResponseInput({
    publicReply: { enabled: false, variants: [] },
    message: {
      text: "Click below",
      buttons: [{ label: "Bad", url: "javascript:alert(1)" }],
    },
    opening: { enabled: true, text: "", buttonLabel: "" },
    followGate: { enabled: true, text: "Follow", buttonLabel: "" },
  });
  assert.equal(badUrl.ok, false);
  if (!badUrl.ok) {
    assert.equal(getFirstFieldError(badUrl.fields, "message.buttons.0.url"), "invalid_url");
    assert.equal(getFirstFieldError(badUrl.fields, "opening.text"), "required");
    assert.equal(getFirstFieldError(badUrl.fields, "opening.buttonLabel"), "required");
    assert.equal(getFirstFieldError(badUrl.fields, "followGate.buttonLabel"), "required");
  }

  const missingSpecificMedia = validateUpdateAutomationInput({
    name: "Specific Post",
    channelId: "11111111-1111-4111-8111-111111111111",
    triggerType: "COMMENT",
    postScope: "SPECIFIC",
    mediaIds: [],
    matchMode: "KEYWORDS",
    keywords: [],
    response: {
      publicReply: { enabled: false, variants: [] },
      message: { text: "Here", buttons: [] },
    },
  });
  assert.equal(missingSpecificMedia.ok, false);
  if (!missingSpecificMedia.ok) {
    assert.equal(getFirstFieldError(missingSpecificMedia.fields, "mediaIds"), "posts_required");
    assert.equal(getFirstFieldError(missingSpecificMedia.fields, "keywords"), "keywords_required");
  }

  const badStatus = validateSetAutomationStatusInput({ status: "DRAFT" });
  assert.equal(badStatus.ok, false);
  const goodStatus = validateSetAutomationStatusInput({ status: "PAUSED" });
  assert.equal(goodStatus.ok, true);
});

test("Stage 6.2 cursors, query clamps, and DB delivery display status mapping are fail-closed", () => {
  assert.equal(mapDbDeliveryStatusToDisplay("QUEUED", "PENDING"), "PENDING");
  assert.equal(mapDbDeliveryStatusToDisplay("AWAITING_RESPONSE", "AWAITING_OPENING"), "AWAITING_TAP");
  assert.equal(mapDbDeliveryStatusToDisplay("AWAITING_RESPONSE", "AWAITING_FOLLOW"), "AWAITING_FOLLOW");
  assert.equal(mapDbDeliveryStatusToDisplay("SENT", "COMPLETED"), "SENT");
  assert.equal(mapDbDeliveryStatusToDisplay("OUTCOME_UNKNOWN", "CONTENT_PENDING"), "FAILED");
  assert.equal(mapDbDeliveryStatusToDisplay("CANCELED", "COMPLETED"), "SKIPPED");

  assert.equal(normalizeAutomationStatusFilter("active"), "ACTIVE");
  assert.equal(normalizeAutomationStatusFilter("INVALID"), null);
  assert.equal(normalizeDeliveryStatusFilter("awaiting_follow"), "AWAITING_FOLLOW");
  assert.equal(normalizeDeliveryStatusFilter("bogus"), null);
  assert.equal(normalizeProviderModeFilter("SANDBOX"), "sandbox");
  assert.equal(normalizeProviderModeFilter("prod"), null);

  assert.equal(clampPageLimit("0"), 25);
  assert.equal(clampPageLimit("100"), 50);
  assert.equal(clampPageLimit("12"), 12);
  assert.equal(clampAnalyticsDays("120"), 90);
  assert.equal(clampAnalyticsDays(null), 30);

  const cursor = encodeCursor(
    "2026-12-17T10:20:30.000Z",
    "55555555-5555-4555-8555-555555555555"
  );
  assert.deepEqual(decodeCursor(cursor), {
    sortAt: "2026-12-17T10:20:30.000Z",
    id: "55555555-5555-4555-8555-555555555555",
  });
  assert.equal(decodeCursor("not-valid-base64!!!"), null);
  assert.equal(decodeCursor(Buffer.from('{"t":"bad","i":"x"}').toString("base64url")), null);
});

test("Stage 6.2 postback tokens, tracked link refs, slugs, and visitor hashes enforce HKDF isolation & rotation", () => {
  const deliveryUuid = "66666666-6666-4666-8666-666666666666";
  const cuidDelivery = "cm9abc1234567890defghijkl";

  const fullToken = createPostbackToken(deliveryUuid, Infinity, TEST_ENV);
  assert.match(fullToken, /^cv1\.66666666-6666-4666-8666-666666666666\.[A-Za-z0-9_-]{22}$/);
  assert.equal(readPostbackToken(fullToken, TEST_ENV), deliveryUuid);

  const compactToken = createPostbackToken(cuidDelivery, 48, TEST_ENV);
  assert.match(compactToken, /^c1\.cm9abc1234567890defghijkl\.[A-Za-z0-9_-]{11}$/);
  assert.ok(compactToken.length <= 40);
  assert.equal(readPostbackToken(compactToken, TEST_ENV), cuidDelivery);

  // Tamper and cross-prefix spoofing rejection
  const tamperedChar = fullToken.endsWith("A") ? "B" : "A";
  assert.equal(readPostbackToken(fullToken.slice(0, -1) + tamperedChar, TEST_ENV), null);
  assert.equal(readPostbackToken(`c1.${deliveryUuid}.${fullToken.split(".")[2].slice(0, 11)}`, {
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: "different-secret-that-does-not-match-0000",
  }), null);
  assert.equal(readPostbackToken(`${fullToken}.extra`, TEST_ENV), null);
  assert.equal(readPostbackToken(` ${fullToken}`, TEST_ENV), null);

  // Purpose separation: tracked link ref must never verify as postback and vice versa
  const linkRef = createTrackedLinkRef(deliveryUuid, TEST_ENV);
  assert.equal(readTrackedLinkRef(linkRef, TEST_ENV), deliveryUuid);
  assert.equal(readPostbackToken(`cv1.${linkRef}`, TEST_ENV), null);
  assert.equal(
    readTrackedLinkRef(`${deliveryUuid}.${fullToken.split(".")[2].slice(0, 16)}`, TEST_ENV),
    null
  );

  // Key rotation backward readability for active conversation buttons and link clicks
  const oldSignedPostback = createPostbackToken(
    deliveryUuid,
    Infinity,
    { INSTAGRAM_TOKEN_ENCRYPTION_KEY: TEST_ENV.INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS }
  );
  const oldSignedRef = createTrackedLinkRef(
    deliveryUuid,
    { INSTAGRAM_TOKEN_ENCRYPTION_KEY: TEST_ENV.INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS }
  );
  assert.equal(readPostbackToken(oldSignedPostback, TEST_ENV), deliveryUuid);
  assert.equal(readTrackedLinkRef(oldSignedRef, TEST_ENV), deliveryUuid);

  // Fail closed when token keys missing (must NOT fall back to admin or service-role secrets)
  assert.throws(
    () =>
      createPostbackToken(deliveryUuid, Infinity, {
        ADMIN_SESSION_SECRET: TEST_ENV.ADMIN_SESSION_SECRET,
        SUPABASE_SERVICE_ROLE_KEY: TEST_ENV.SUPABASE_SERVICE_ROLE_KEY,
      }),
    /required for InstaDM tokens/
  );

  // Slugs, /l/[slug] redirect URL builder, and visitor hash determinism + isolation
  const slug = generateTrackedLinkSlug();
  assert.equal(isValidTrackedLinkSlug(slug), true);
  assert.equal(slug.length, 9);
  for (const ch of slug) {
    assert.ok(TRACKED_LINK_SLUG_ALPHABET.includes(ch));
  }
  assert.equal(isValidTrackedLinkSlug("abc"), false);
  assert.equal(isValidTrackedLinkSlug("bad/slug"), false);

  const trackedUrl = buildTrackedLinkUrl(
    { origin: "https://biolio.site/", slug, deliveryId: deliveryUuid },
    TEST_ENV
  );
  const parsedUrl = new URL(trackedUrl);
  assert.equal(parsedUrl.pathname, `/l/${slug}`);
  assert.equal(readTrackedLinkRef(parsedUrl.searchParams.get("r"), TEST_ENV), deliveryUuid);

  const h1 = hashTrackedLinkVisitor("link-1", "203.0.113.10", TEST_ENV);
  const h2 = hashTrackedLinkVisitor("link-1", "203.0.113.10", TEST_ENV);
  const h3 = hashTrackedLinkVisitor("link-2", "203.0.113.10", TEST_ENV);
  const h4 = hashTrackedLinkVisitor("link-1", "203.0.113.11", TEST_ENV);
  assert.match(h1, /^[0-9a-f]{32}$/);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
  assert.notEqual(h1, h4);
});
