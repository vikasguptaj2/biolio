import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  renderConversaTemplate,
} from "../lib/server/instagram/conversa-core.ts";
import {
  DM_TEXT_SAFE_LIMIT,
  PUBLIC_REPLY_SAFE_LIMIT,
  computeMessagingEligibilityExpiresAt,
  planCompleteDeliveryDag,
  renderSafeOutboundText,
} from "../lib/server/instadm/engine/planner-core.ts";
import {
  buildTrackedLinkUrl,
  createPostbackToken,
  isValidTrackedLinkSlug,
  readPostbackToken,
  readTrackedLinkRef,
} from "../lib/server/instadm/engine/postback-token.ts";
import {
  canReleaseRateSlot,
  clampRateCeiling,
  normalizeAcquireRateSlotV2Response,
  resolveRateScopeForAction,
} from "../lib/server/instadm/engine/rate-limit-core.ts";
import {
  applyActiveVersionSlugsToTrackedLinks,
  buildSlugMapFromTrackedLinks,
  detectBotOrPreviewRequest,
  validateTrackedDestinationUrl,
} from "../lib/server/instadm/links/tracked-links-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

const TEST_ENV = {
  INSTAGRAM_TOKEN_ENCRYPTION_KEY:
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  VISITOR_HASH_SALT: "phase7_visitor_salt_min_16_chars",
};

function makeResponseConfig(overrides = {}) {
  return {
    publicReply: {
      enabled: true,
      variants: ["Variant A {username}", "Variant B {username}"],
    },
    message: {
      text: "Hey {username}, here is your creator toolkit!",
      buttons: [
        { label: "Open Notion", url: "https://notion.so/creator-toolkit" },
        { label: "Watch Guide", url: "https://biolio.site/guide" },
      ],
    },
    opening: {
      enabled: true,
      text: "Hey {username}! Ready to get the toolkit?",
      buttonLabel: "Send it to me",
    },
    followGate: {
      enabled: true,
      text: "Quick check {username}: follow me and tap below!",
      buttonLabel: "I followed",
    },
    ...overrides,
  };
}

test("Stage 7.4 template safety strips control chars, prevents token injection, and bounds lengths", () => {
  const clean = renderSafeOutboundText(
    "Hello {username}, grab your link!",
    "@@alice_\x00evil$1{username}",
    renderConversaTemplate,
    DM_TEXT_SAFE_LIMIT
  );
  assert.ok(clean.startsWith("Hello @alice_evil$1{username}, grab your link!"));
  assert.equal(clean.includes("\x00"), false);

  const missingUser = renderSafeOutboundText(
    "Hi {username}, welcome!",
    null,
    renderConversaTemplate,
    DM_TEXT_SAFE_LIMIT
  );
  assert.equal(missingUser, "Hi, welcome!");

  const boundedDm = renderSafeOutboundText(
    "A".repeat(900),
    null,
    renderConversaTemplate,
    DM_TEXT_SAFE_LIMIT
  );
  assert.equal(boundedDm.length, DM_TEXT_SAFE_LIMIT);

  const boundedPub = renderSafeOutboundText(
    "B".repeat(500),
    null,
    renderConversaTemplate,
    PUBLIC_REPLY_SAFE_LIMIT
  );
  assert.equal(boundedPub.length, PUBLIC_REPLY_SAFE_LIMIT);
});

test("Stage 7.4 complete DAG planner pre-plans immutable gates, variant index, eligibility windows & capability link fallback", () => {
  const deliveryId = "11111111-1111-4111-8111-111111111111";
  const slugs = buildSlugMapFromTrackedLinks([
    { position: 0, slug: "v1slug123456" },
    { position: 1, slug: "v1slug789012345678" },
  ]);

  const deps = {
    renderTemplate: (tpl, ctx) => renderConversaTemplate(tpl, ctx),
    createPostbackToken: (id, maxLen) => createPostbackToken(id, maxLen, TEST_ENV),
    buildTrackedButtonUrl: ({ slug, deliveryId: dId }) =>
      buildTrackedLinkUrl(
        { origin: "https://biolio.site", slug, deliveryId: dId },
        TEST_ENV
      ),
    randomInt: () => 1,
  };

  const commentDag = planCompleteDeliveryDag(
    {
      deliveryId,
      triggerKind: "comment",
      occurredAtIso: "2026-12-18T00:00:00.000Z",
      username: "maria.creator",
      response: makeResponseConfig(),
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
      supportsLinkButtons: true,
    },
    deps
  );

  assert.equal(commentDag.primaryActionKind, "opening_dm");
  assert.equal(commentDag.hasGate, true);
  assert.equal(commentDag.hasFollowGate, true);
  assert.equal(commentDag.plannedPublicReplyText, "Variant B @maria.creator");
  assert.equal(commentDag.plannedPublicReplyVariantIndex, 1);
  assert.equal(commentDag.eligibilityExpiresAtIso, "2026-12-25T00:00:00.000Z");

  assert.equal(commentDag.primaryPayload.buttons?.length, 1);
  const pbBtn = commentDag.primaryPayload.buttons[0];
  assert.equal(pbBtn.type, "postback");
  if (pbBtn.type === "postback") {
    assert.equal(readPostbackToken(pbBtn.payload, TEST_ENV), deliveryId);
  }

  assert.equal(commentDag.finalPayload.buttons?.length, 2);
  const finalBtn = commentDag.finalPayload.buttons[1];
  if (finalBtn.type === "web_url") {
    const u = new URL(finalBtn.url);
    assert.equal(u.pathname, "/l/v1slug789012345678");
    assert.equal(readTrackedLinkRef(u.searchParams.get("r"), TEST_ENV), deliveryId);
  }

  // Fallback when channel capability linkButtons = false
  const dmFallback = planCompleteDeliveryDag(
    {
      deliveryId,
      triggerKind: "message",
      occurredAtIso: "2026-12-18T00:00:00.000Z",
      username: "bob",
      response: makeResponseConfig({
        opening: { enabled: false, text: "", buttonLabel: "" },
        followGate: { enabled: false, text: "", buttonLabel: "" },
      }),
      slugsByPosition: slugs,
      postbackPayloadLimit: 1000,
      supportsLinkButtons: false,
    },
    deps
  );
  assert.equal(dmFallback.eligibilityExpiresAtIso, "2026-12-19T00:00:00.000Z");
  assert.equal(dmFallback.primaryActionKind, "content_dm");
  assert.deepEqual(dmFallback.primaryPayload.buttons, []);
  assert.match(dmFallback.primaryPayload.text, /Open Notion: https:\/\/biolio\.site\/l\/v1slug123456/);
  assert.equal(
    computeMessagingEligibilityExpiresAt({
      triggerKind: "story_reply",
      occurredAtIso: "2026-12-18T00:00:00.000Z",
    }),
    "2026-12-19T00:00:00.000Z"
  );
});

test("Stage 7.4 tracked links validate 24-char version slugs, safe redirects, and bot/preview detection", () => {
  assert.equal(isValidTrackedLinkSlug("abc123v12"), true);
  assert.equal(isValidTrackedLinkSlug("slug12345678901234567890"), true);
  assert.equal(isValidTrackedLinkSlug("tiny"), false);
  assert.equal(isValidTrackedLinkSlug("bad-slug!"), false);

  assert.throws(
    () => createPostbackToken("11111111-1111-4111-8111-111111111111", 10, TEST_ENV),
    /POSTBACK_TOKEN_EXCEEDS_MAX_LENGTH/
  );

  assert.equal(validateTrackedDestinationUrl("javascript:alert(1)"), null);
  assert.equal(validateTrackedDestinationUrl("https://example.com/ok\nheader"), null);
  assert.equal(validateTrackedDestinationUrl("https://example.com/path?a=1"), "https://example.com/path?a=1");

  // Bot & preview scanners
  assert.equal(
    detectBotOrPreviewRequest({
      method: "GET",
      userAgent: "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    }),
    true
  );
  assert.equal(
    detectBotOrPreviewRequest({
      method: "GET",
      userAgent: "Mozilla/5.0",
      secPurpose: "prefetch",
    }),
    true
  );
  assert.equal(detectBotOrPreviewRequest({ method: "HEAD", userAgent: "Mozilla/5.0" }), true);
  assert.equal(detectBotOrPreviewRequest({ method: "GET", userAgent: "" }), true);

  // Genuine human mobile / Instagram in-app browser GET
  assert.equal(
    detectBotOrPreviewRequest({
      method: "GET",
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A3354 Instagram 350.0",
    }),
    false
  );
});

test("Stage 7.4 rate limiter enforces scopes, cooldown normalization, strict unsent release & Phase 7 RPC contracts", () => {
  assert.equal(resolveRateScopeForAction("public_reply", true), "public_reply");
  assert.equal(resolveRateScopeForAction("opening_dm", true), "private_reply");
  assert.equal(resolveRateScopeForAction("content_dm", false), "direct_message");

  assert.equal(clampRateCeiling(undefined), 750);
  assert.equal(clampRateCeiling(9999), 750);
  assert.equal(clampRateCeiling(0), 1);

  assert.equal(canReleaseRateSlot(false), false);
  assert.equal(canReleaseRateSlot(true), true);

  const okRes = normalizeAcquireRateSlotV2Response(
    { allowed: true, slot_id: 42, used: 10, ceiling: 750 },
    "private_reply",
    750
  );
  assert.equal(okRes.allowed, true);
  if (okRes.allowed) {
    assert.equal(okRes.slotId, 42);
  }

  const coolRes = normalizeAcquireRateSlotV2Response(
    {
      allowed: false,
      code: "ACCOUNT_COOLDOWN_ACTIVE",
      used: 5,
      ceiling: 750,
      retry_after_seconds: 120,
      next_slot_at: "2026-12-18T01:02:00.000Z",
    },
    "private_reply",
    750
  );
  assert.equal(coolRes.allowed, false);
  if (!coolRes.allowed) {
    assert.equal(coolRes.code, "ACCOUNT_COOLDOWN_ACTIVE");
    assert.equal(coolRes.retryAfterSeconds, 120);
  }

  const rlSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/send-rate-limiter.ts"),
    "utf8"
  );
  assert.match(rlSrc, /instadm_acquire_account_rate_slot_v2/);
  assert.match(rlSrc, /instadm_release_account_rate_slot_v2/);

  const tlSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/links/tracked-links.ts"),
    "utf8"
  );
  assert.match(tlSrc, /instadm_rule_version_links/);
  assert.match(tlSrc, /p_is_bot_suspected/);

  const map = buildSlugMapFromTrackedLinks([
    { position: 0, slug: "v1slug123456" },
    { position: 1, slug: "v1slug789012345678" },
  ]);
  assert.equal(map.get(0), "v1slug123456");

  // Active version slug overlay keeps v1 unchanged when no version overrides, and overlays v2 immutable slugs
  const overlaid = applyActiveVersionSlugsToTrackedLinks(
    [
      {
        id: "tl-0",
        position: 0,
        slug: "v1initial0",
        label: "Guide",
        destinationUrl: "https://example.com/v2",
        shortPath: "/l/v1initial0",
        clickCount: 3,
      },
    ],
    [{ tracked_link_id: "tl-0", position: 0, slug: "8ba553efce51" }]
  );
  assert.equal(overlaid[0].slug, "8ba553efce51");
  assert.equal(overlaid[0].shortPath, "/l/8ba553efce51");
  assert.equal(overlaid[0].clickCount, 3);

  const routeSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/l/[slug]/route.ts"),
    "utf8"
  );
  assert.match(routeSrc, /secPurpose/);
  assert.match(routeSrc, /no-referrer/);
});
