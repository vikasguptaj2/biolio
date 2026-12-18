import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildAutomationFromBufferPostHref,
  buildAutomationFromMediaHref,
  filterBufferContentPosts,
  filterContentMedia,
  findLinkedAutomationsForMedia,
  isSafeHttpUrl,
  isSafeMediaThumbnailUrl,
  pickDefaultInstagramAccountId,
} from "../lib/server/instadm/content/core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 8.4 pickDefaultInstagramAccountId prefers connected healthy account", () => {
  const chosen = pickDefaultInstagramAccountId([
    { id: "acc-reauth", status: "expired", isPaused: false },
    { id: "acc-paused", status: "connected", isPaused: true },
    { id: "acc-healthy", status: "connected", isPaused: false },
  ]);
  assert.equal(chosen, "acc-healthy");
  assert.equal(pickDefaultInstagramAccountId([]), "");
});

test("Stage 8.4 findLinkedAutomationsForMedia matches SPECIFIC/resolved COMMENT rules and separates ANY rules", () => {
  const summary = findLinkedAutomationsForMedia("post_1", "conn-1", [
    {
      id: "rule-specific-active",
      name: "Reel Guide",
      status: "ACTIVE",
      channelId: "conn-1",
      triggerType: "COMMENT",
      postScope: "SPECIFIC",
      mediaIds: ["post_1", "post_2"],
    },
    {
      id: "rule-next-resolved",
      name: "Launch Drop",
      status: "PAUSED",
      channelId: "conn-1",
      triggerType: "COMMENT",
      postScope: "NEXT_POST",
      mediaIds: ["post_1"],
    },
    {
      id: "rule-any",
      name: "Catch-all Welcome",
      status: "ACTIVE",
      channelId: "conn-1",
      triggerType: "COMMENT",
      postScope: "ANY",
      mediaIds: [],
    },
    {
      id: "rule-dm-ignored",
      name: "DM Auto",
      status: "ACTIVE",
      channelId: "conn-1",
      triggerType: "MESSAGE",
      postScope: "ANY",
      mediaIds: [],
    },
    {
      id: "rule-other-channel",
      name: "Other Channel",
      status: "ACTIVE",
      channelId: "conn-2",
      triggerType: "COMMENT",
      postScope: "SPECIFIC",
      mediaIds: ["post_1"],
    },
  ]);

  assert.deepEqual(
    summary.specific.map((r) => r.id),
    ["rule-specific-active", "rule-next-resolved"]
  );
  assert.deepEqual(
    summary.catchAll.map((r) => r.id),
    ["rule-any"]
  );
});

test("Stage 8.4 filters, URL guards, and builder href helpers behave safely", () => {
  assert.equal(isSafeHttpUrl("https://instagram.com/p/abc"), true);
  assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
  assert.equal(
    isSafeMediaThumbnailUrl("data:image/svg+xml;utf8,%3Csvg%3E%3C/svg%3E"),
    true
  );
  assert.equal(isSafeMediaThumbnailUrl("data:text/html,<script>"), false);

  const mediaFiltered = filterContentMedia(
    [
      {
        id: "m1",
        mediaType: "REEL",
        caption: "Comment LINK for toolkit",
        thumbnailUrl: null,
        mediaUrl: null,
        permalink: null,
        publishedAt: "2026-12-18T00:00:00.000Z",
      },
      {
        id: "m2",
        mediaType: "IMAGE",
        caption: "Espresso shot",
        thumbnailUrl: null,
        mediaUrl: null,
        permalink: null,
        publishedAt: "2026-12-17T00:00:00.000Z",
      },
    ],
    "toolkit"
  );
  assert.deepEqual(
    mediaFiltered.map((m) => m.id),
    ["m1"]
  );

  const channelMap = new Map([["buf_ch_1", "@atelier_creator"]]);
  const bufFiltered = filterBufferContentPosts(
    [
      {
        id: "bp1",
        channelId: "buf_ch_1",
        text: "Launch reel scheduled",
        status: "scheduled",
        dueAt: "2026-12-20T12:00:00.000Z",
        sentAt: null,
        externalLink: null,
        thumbnailUrl: null,
        automationIds: [],
      },
    ],
    "atelier",
    channelMap
  );
  assert.equal(bufFiltered.length, 1);

  assert.equal(
    buildAutomationFromMediaHref("conn-1", "m1"),
    "/dashboard/automation/automations/new?channelId=conn-1&postId=m1"
  );
  assert.equal(
    buildAutomationFromBufferPostHref("bp1", "conn-1"),
    "/dashboard/automation/automations/new?bufferPostId=bp1&channelId=conn-1"
  );
});

test("Stage 8.4 Content page, nav, and builder ?postId= wiring honor SSR & hydration contracts", () => {
  const pageSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/dashboard/automation/content/page.tsx"),
    "utf8"
  );
  assert.match(pageSrc, /export const instant = false;/);
  assert.match(pageSrc, /redirect\("\/signin"\)/);
  assert.match(pageSrc, /permission:\s*"automations\.read"/);

  const clientSrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/instadm/content-client.tsx"),
    "utf8"
  );
  assert.match(clientSrc, /useIsHydrated/);
  assert.match(clientSrc, /formatUtcShortDate/);
  assert.match(clientSrc, /formatUtcDateTime/);
  assert.equal(/\.toLocale\w*\s*\(/.test(clientSrc), false);

  const newAutoPage = fs.readFileSync(
    path.join(WEB_ROOT, "app/dashboard/automation/automations/new/page.tsx"),
    "utf8"
  );
  assert.match(newAutoPage, /sp\.postId/);

  const sidebarSrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/dashboard/creator-sidebar.tsx"),
    "utf8"
  );
  assert.match(sidebarSrc, /\/dashboard\/automation\/content/);
  assert.equal(/\/admin/.test(sidebarSrc), false);

  const layoutSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/dashboard/automation/layout.tsx"),
    "utf8"
  );
  assert.match(layoutSrc, /\/dashboard\/automation\/content/);
});
