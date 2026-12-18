import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeRatePercent,
  getAnalyticsChartBuckets,
  normalizeWorkspaceAnalyticsV2,
  parseAnalyticsDaysParam,
  parseOptionalAnalyticsConnectionId,
} from "../lib/server/instadm/analytics/core.ts";
import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 8.7 parseAnalyticsDaysParam and parseOptionalAnalyticsConnectionId clamp & validate strictly", () => {
  assert.equal(parseAnalyticsDaysParam(undefined), 30);
  assert.equal(parseAnalyticsDaysParam("7"), 7);
  assert.equal(parseAnalyticsDaysParam("999"), 90);
  assert.equal(parseAnalyticsDaysParam("-5"), 1);

  assert.deepEqual(parseOptionalAnalyticsConnectionId(null), {
    ok: true,
    value: null,
  });
  assert.equal(parseOptionalAnalyticsConnectionId("not-a-uuid").ok, false);
  const validId = "550e8400-e29b-41d4-a716-446655440000";
  assert.deepEqual(parseOptionalAnalyticsConnectionId(`  ${validId}  `), {
    ok: true,
    value: validId,
  });
});

test("Stage 8.7 normalizeWorkspaceAnalyticsV2, computeRatePercent, and chart slicing work accurately", () => {
  assert.equal(computeRatePercent(0, 0), 0);
  assert.equal(computeRatePercent(3, 4), 75);

  const normalized = normalizeWorkspaceAnalyticsV2(
    {
      range: {
        days: 7,
        fromIso: "2026-12-11T00:00:00.000Z",
        toIso: "2026-12-18T00:00:00.000Z",
        connectionId: "550e8400-e29b-41d4-a716-446655440000",
      },
      totals: {
        triggered: 10,
        sent: 8,
        failed: 1,
        awaitingAction: 1,
        outcomeUnknown: 0,
        pending: 0,
        skipped: 0,
        clicks: 4,
        totalClicks: 6,
        contacts: 5,
        activeAutomations: 2,
        connectedChannels: 1,
      },
      statusBreakdown: {
        sent: 8,
        awaitingAction: 1,
        outcomeUnknown: 0,
        pending: 0,
        failed: 1,
        skipped: 0,
      },
      daily: [
        { date: "2026-12-17", triggered: 4, sent: 3, failed: 0, clicks: 2 },
        { date: "2026-12-18", triggered: 6, sent: 5, failed: 1, clicks: 2 },
      ],
      topAutomations: [
        {
          id: "r1",
          name: "Guide Rule",
          status: "ACTIVE",
          channelId: "c1",
          channelUsername: "creator",
          triggered: 10,
          sent: 8,
          failed: 1,
          clicks: 4,
        },
      ],
      topTrackedLinks: [
        {
          id: "l1",
          slug: "Abc1234",
          label: "Open Guide",
          destinationUrl: "https://biolio.site/guide",
          ruleId: "r1",
          ruleName: "Guide Rule",
          uniqueClicks: 4,
          totalClicks: 6,
        },
      ],
    },
    { mode: "SANDBOX", fallbackDays: 7, connectionId: null }
  );

  assert.equal(normalized.totals.sent, 8);
  assert.equal(normalized.totals.totalClicks, 6);
  assert.equal(normalized.topTrackedLinks[0].slug, "Abc1234");
  assert.equal(getAnalyticsChartBuckets(normalized.daily, 7).length, 2);
});

test("Stage 8.7 Analytics API, page, i18n, and hydration/UTC contracts stay strict", () => {
  assert.deepEqual(
    Object.keys(INSTADM_MESSAGES_EN.analytics).sort(),
    Object.keys(INSTADM_MESSAGES_ES.analytics).sort()
  );

  const routeSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/instadm/analytics/route.ts"),
    "utf8"
  );
  assert.match(routeSrc, /permission:\s*"analytics\.read"/);

  const pageSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/dashboard/automation/analytics/page.tsx"),
    "utf8"
  );
  assert.match(pageSrc, /export const instant = false;/);
  assert.match(pageSrc, /redirect\("\/signin"\)/);
  assert.match(pageSrc, /permission:\s*"analytics\.read"/);

  const clientSrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/instadm/analytics-client.tsx"),
    "utf8"
  );
  assert.match(clientSrc, /useIsHydrated/);
  assert.match(clientSrc, /formatUtcShortDate/);
  assert.match(clientSrc, /isSafeHttpUrl/);
  assert.equal(/\.toLocale\w*\s*\(/.test(clientSrc), false);
});
