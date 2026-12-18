/**
 * Pure validation, parsing, normalization, and derived rate-math helpers
 * for detailed InstaDM Analytics (Stage 8.7).
 *
 * Uses `import type` ONLY so `node --test` and Next.js share exact behavior.
 */

import type { InstadmOperatingMode } from "../../../instadm/policy-core";

export const ANALYTICS_RANGE_OPTIONS = [7, 30, 90] as const;

export interface DetailedAnalyticsTotalsDto {
  triggered: number;
  sent: number;
  failed: number;
  awaitingAction: number;
  outcomeUnknown: number;
  pending: number;
  skipped: number;
  clicks: number;
  totalClicks: number;
  contacts: number;
  activeAutomations: number;
  connectedChannels: number;
}

export interface DetailedAnalyticsStatusBreakdownDto {
  sent: number;
  awaitingAction: number;
  outcomeUnknown: number;
  pending: number;
  failed: number;
  skipped: number;
}

export interface DetailedAnalyticsDailyBucketDto {
  date: string;
  triggered: number;
  sent: number;
  failed: number;
  clicks: number;
}

export interface DetailedAnalyticsAutomationRowDto {
  id: string;
  name: string;
  status: string;
  channelId: string;
  channelUsername: string | null;
  triggered: number;
  sent: number;
  failed: number;
  clicks: number;
}

export interface DetailedAnalyticsTrackedLinkRowDto {
  id: string;
  slug: string;
  label: string;
  destinationUrl: string;
  ruleId: string;
  ruleName: string;
  uniqueClicks: number;
  totalClicks: number;
}

export interface DetailedWorkspaceAnalyticsDto {
  providerMode: InstadmOperatingMode;
  range: {
    days: number;
    fromIso: string;
    toIso: string;
    connectionId: string | null;
  };
  totals: DetailedAnalyticsTotalsDto;
  statusBreakdown: DetailedAnalyticsStatusBreakdownDto;
  daily: DetailedAnalyticsDailyBucketDto[];
  topAutomations: DetailedAnalyticsAutomationRowDto[];
  topTrackedLinks: DetailedAnalyticsTrackedLinkRowDto[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseAnalyticsDaysParam(raw: unknown): number {
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim()
        ? Number(raw.trim())
        : 30;
  if (!Number.isFinite(num)) return 30;
  return Math.min(Math.max(Math.trunc(num), 1), 90);
}

export function parseOptionalAnalyticsConnectionId(
  raw: unknown
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  const trimmed = String(raw).trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (!UUID_RE.test(trimmed)) {
    return { ok: false, message: "Invalid channelId filter." };
  }
  return { ok: true, value: trimmed };
}

function asInt(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
}

function asObject(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

export function createEmptyDetailedAnalytics(
  mode: InstadmOperatingMode,
  days = 30,
  connectionId: string | null = null
): DetailedWorkspaceAnalyticsDto {
  const nowIso = new Date().toISOString();
  return {
    providerMode: mode,
    range: { days, fromIso: nowIso, toIso: nowIso, connectionId },
    totals: {
      triggered: 0,
      sent: 0,
      failed: 0,
      awaitingAction: 0,
      outcomeUnknown: 0,
      pending: 0,
      skipped: 0,
      clicks: 0,
      totalClicks: 0,
      contacts: 0,
      activeAutomations: 0,
      connectedChannels: 0,
    },
    statusBreakdown: {
      sent: 0,
      awaitingAction: 0,
      outcomeUnknown: 0,
      pending: 0,
      failed: 0,
      skipped: 0,
    },
    daily: [],
    topAutomations: [],
    topTrackedLinks: [],
  };
}

export function normalizeWorkspaceAnalyticsV2(
  raw: unknown,
  options: {
    mode: InstadmOperatingMode;
    fallbackDays: number;
    connectionId: string | null;
  }
): DetailedWorkspaceAnalyticsDto {
  const empty = createEmptyDetailedAnalytics(
    options.mode,
    options.fallbackDays,
    options.connectionId
  );
  const root = asObject(raw);
  const range = asObject(root.range);
  const totals = asObject(root.totals);
  const breakdown = asObject(root.statusBreakdown);

  const dailyRaw = Array.isArray(root.daily) ? root.daily : [];
  const topAutoRaw = Array.isArray(root.topAutomations) ? root.topAutomations : [];
  const topLinksRaw = Array.isArray(root.topTrackedLinks)
    ? root.topTrackedLinks
    : [];

  return {
    providerMode: options.mode,
    range: {
      days: asInt(range.days) || options.fallbackDays,
      fromIso: typeof range.fromIso === "string" ? range.fromIso : empty.range.fromIso,
      toIso: typeof range.toIso === "string" ? range.toIso : empty.range.toIso,
      connectionId:
        typeof range.connectionId === "string" && UUID_RE.test(range.connectionId)
          ? range.connectionId
          : options.connectionId,
    },
    totals: {
      triggered: asInt(totals.triggered),
      sent: asInt(totals.sent),
      failed: asInt(totals.failed),
      awaitingAction: asInt(totals.awaitingAction),
      outcomeUnknown: asInt(totals.outcomeUnknown),
      pending: asInt(totals.pending),
      skipped: asInt(totals.skipped),
      clicks: asInt(totals.clicks),
      totalClicks: asInt(totals.totalClicks),
      contacts: asInt(totals.contacts),
      activeAutomations: asInt(totals.activeAutomations),
      connectedChannels: asInt(totals.connectedChannels),
    },
    statusBreakdown: {
      sent: asInt(breakdown.sent),
      awaitingAction: asInt(breakdown.awaitingAction),
      outcomeUnknown: asInt(breakdown.outcomeUnknown),
      pending: asInt(breakdown.pending),
      failed: asInt(breakdown.failed),
      skipped: asInt(breakdown.skipped),
    },
    daily: dailyRaw
      .map((entry) => {
        const obj = asObject(entry);
        return {
          date: typeof obj.date === "string" ? obj.date : "",
          triggered: asInt(obj.triggered),
          sent: asInt(obj.sent),
          failed: asInt(obj.failed),
          clicks: asInt(obj.clicks),
        };
      })
      .filter((b) => Boolean(b.date)),
    topAutomations: topAutoRaw.map((entry) => {
      const obj = asObject(entry);
      return {
        id: String(obj.id || ""),
        name: String(obj.name || ""),
        status: String(obj.status || "DRAFT"),
        channelId: String(obj.channelId || ""),
        channelUsername:
          typeof obj.channelUsername === "string" ? obj.channelUsername : null,
        triggered: asInt(obj.triggered),
        sent: asInt(obj.sent),
        failed: asInt(obj.failed),
        clicks: asInt(obj.clicks),
      };
    }),
    topTrackedLinks: topLinksRaw.map((entry) => {
      const obj = asObject(entry);
      return {
        id: String(obj.id || ""),
        slug: String(obj.slug || ""),
        label: String(obj.label || ""),
        destinationUrl: String(obj.destinationUrl || ""),
        ruleId: String(obj.ruleId || ""),
        ruleName: String(obj.ruleName || ""),
        uniqueClicks: asInt(obj.uniqueClicks),
        totalClicks: asInt(obj.totalClicks),
      };
    }),
  };
}

export function computeRatePercent(numerator: number, denominator: number): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  return Math.round((Math.max(0, numerator) / denominator) * 100);
}

export function getAnalyticsChartBuckets(
  daily: readonly DetailedAnalyticsDailyBucketDto[],
  days: number
): DetailedAnalyticsDailyBucketDto[] {
  if (daily.length === 0) return [];
  const cap = days <= 7 ? 7 : 30;
  return daily.slice(-cap);
}
