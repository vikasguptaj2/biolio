import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildDesiredTrackedLinkSpecs,
  buildSlugMapFromTrackedLinks,
  mapTrackedLinkRowToDto,
  validateTrackedDestinationUrl,
} from "../lib/server/instadm/links/tracked-links-core.ts";
import {
  normalizeStatsRpcResult,
  normalizeStoredAutomationResponse,
  parseAutomationRowToDto,
  parseRuleVersionRowToDto,
  validateChannelCompatibilityForAutomation,
} from "../lib/server/instadm/automations/core.ts";
import { generateTrackedLinkSlug } from "../lib/server/instadm/engine/postback-token.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.3 tracked links core validates destination schemes, preserves position order, and blocks open redirects", () => {
  assert.equal(validateTrackedDestinationUrl("https://biolio.site/offer"), "https://biolio.site/offer");
  assert.equal(validateTrackedDestinationUrl("http://localhost:3000/guide"), "http://localhost:3000/guide");
  assert.equal(validateTrackedDestinationUrl("javascript:alert(1)"), null);
  assert.equal(validateTrackedDestinationUrl("data:text/html,hi"), null);
  assert.equal(validateTrackedDestinationUrl("https://biolio.site/x\r\ny"), null);

  const specs = buildDesiredTrackedLinkSpecs(
    [
      { label: "  Get Guide Now!!  ", url: "https://biolio.site/guide" },
      { label: "VIP Offer", url: "https://biolio.site/vip" },
    ],
    generateTrackedLinkSlug
  );
  assert.equal(specs.length, 2);
  assert.equal(specs[0].position, 0);
  assert.equal(specs[0].label, "Get Guide Now!!");
  assert.equal(specs[1].position, 1);
  assert.notEqual(specs[0].slug, specs[1].slug);

  assert.throws(
    () =>
      buildDesiredTrackedLinkSpecs(
        [{ label: "Bad", url: "ftp://example.com" }],
        generateTrackedLinkSlug
      ),
    /INVALID_BUTTON_DESTINATION_URL_0/
  );

  const dto = mapTrackedLinkRowToDto({
    id: "link-1",
    position: 0,
    slug: specs[0].slug,
    label: specs[0].label,
    destination_url: specs[0].destination_url,
    click_count: 7,
  });
  assert.equal(dto.shortPath, `/l/${specs[0].slug}`);
  assert.equal(dto.clickCount, 7);

  const map = buildSlugMapFromTrackedLinks([
    { position: 0, slug: specs[0].slug },
    { position: 1, slug: specs[1].slug },
  ]);
  assert.equal(map.get(0), specs[0].slug);
  assert.equal(map.get(1), specs[1].slug);
});

test("Stage 6.3 automations serializer parses modern JSONB responses, reconstructs legacy rules, and reads versions/stats", () => {
  // Legacy row fallback (pre-Phase 6 Bio rule with empty response_config)
  const legacyNormalized = normalizeStoredAutomationResponse(
    {},
    {
      privateMessageTemplate: "Thanks for commenting!",
      ctaButtonLabel: "Visit",
      destinationUrl: "https://biolio.site/me",
      sendPublicReply: true,
      publicReplyTemplate: "Check DM!",
    }
  );
  assert.equal(legacyNormalized.message.text, "Thanks for commenting!");
  assert.deepEqual(legacyNormalized.message.buttons, [
    { label: "Visit", url: "https://biolio.site/me" },
  ]);
  assert.equal(legacyNormalized.publicReply.enabled, true);
  assert.deepEqual(legacyNormalized.publicReply.variants, ["Check DM!"]);

  const ruleDto = parseAutomationRowToDto(
    {
      id: "rule-1",
      workspace_id: "ws-1",
      instagram_connection_id: "conn-1",
      name: "Next Post Launch",
      status: "ACTIVE",
      trigger_type: "COMMENT",
      post_scope: "NEXT_POST",
      target_media_ids: ["media-resolved-1"],
      buffer_post_id: null,
      match_mode: "keyword_list",
      conversa_match_mode: "KEYWORDS",
      keywords: ["LAUNCH"],
      whole_word: true,
      once_per_contact: true,
      priority: 100,
      current_version_id: "ver-2",
      armed_at: "2026-12-17T01:00:00.000Z",
      scope_resolved_at: "2026-12-17T02:00:00.000Z",
      response_config: {
        publicReply: { enabled: false, variants: [] },
        message: { text: "Hey {username}!", buttons: [] },
        opening: { enabled: true, text: "Ready?", buttonLabel: "Send" },
        followGate: { enabled: false, text: "", buttonLabel: "" },
      },
      created_at: "2026-12-17T00:00:00.000Z",
      updated_at: "2026-12-17T02:00:00.000Z",
    },
    {
      stats: { triggered: 10, sent: 8, failed: 1, clicks: 4 },
    }
  );
  assert.equal(ruleDto.postScope, "NEXT_POST");
  assert.deepEqual(ruleDto.mediaIds, ["media-resolved-1"]);
  assert.deepEqual(ruleDto.targetMediaIds, ["media-resolved-1"]);
  assert.equal(ruleDto.stats.clicks, 4);
  assert.equal(ruleDto.response.opening.enabled, true);

  const versionDto = parseRuleVersionRowToDto({
    id: "ver-2",
    version_number: 2,
    trigger_type: "COMMENT",
    post_scope: "NEXT_POST",
    match_mode: "KEYWORDS",
    keywords: ["LAUNCH"],
    whole_word: true,
    once_per_contact: true,
    response_config: {
      message: { text: "v2", buttons: [] },
    },
    created_at: "2026-12-17T02:00:00.000Z",
  });
  assert.equal(versionDto.versionNumber, 2);
  assert.equal(versionDto.response.message.text, "v2");

  const statsMap = normalizeStatsRpcResult([
    { rule_id: "rule-1", triggered: 5, sent: 4, failed: 1, clicks: 2 },
  ]);
  assert.deepEqual(statsMap.get("rule-1"), {
    triggered: 5,
    sent: 4,
    failed: 1,
    clicks: 2,
  });
});

test("Stage 6.3 channel compatibility enforces workspace ownership, active connection, and comment trigger capability", () => {
  const wrongWorkspace = validateChannelCompatibilityForAutomation({
    channel: {
      id: "conn-1",
      workspace_id: "ws-other",
      channel_type: "instagram",
      provider_mode: "sandbox",
      status: "connected",
      disconnected_at: null,
    },
    expectedWorkspaceId: "ws-1",
    triggerType: "COMMENT",
    commentTriggersSupported: true,
  });
  assert.equal(wrongWorkspace.ok, false);
  if (!wrongWorkspace.ok) {
    assert.deepEqual(wrongWorkspace.fields, { channelId: ["not_found"] });
  }

  const noComments = validateChannelCompatibilityForAutomation({
    channel: {
      id: "conn-tk",
      workspace_id: "ws-1",
      channel_type: "tiktok",
      provider_mode: "sandbox",
      status: "connected",
      disconnected_at: null,
    },
    expectedWorkspaceId: "ws-1",
    triggerType: "COMMENT",
    commentTriggersSupported: false,
  });
  assert.equal(noComments.ok, false);
  if (!noComments.ok) {
    assert.deepEqual(noComments.fields, {
      triggerType: ["not_supported_by_channel"],
    });
  }
});

test("Stage 6.3 source contract ensures automations/links services isolate credentials and modes", () => {
  const autoSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/automations/service.ts"),
    "utf8"
  );
  assert.match(autoSrc, /import "server-only"/);
  assert.match(autoSrc, /assertConnectionMatchesOperatingMode/);
  assert.match(autoSrc, /instadm_save_automation_rule/);
  assert.match(autoSrc, /instadm_duplicate_automation_rule/);

  const accountsSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/accounts/service.ts"),
    "utf8"
  );
  assert.match(accountsSrc, /export async function loadChannelSessionByConnectionId/);
  assert.match(accountsSrc, /export async function markConnectionNeedsReauth/);
});
