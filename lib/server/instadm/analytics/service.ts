import "server-only";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import {
  clampAnalyticsDays,
  type DashboardAnalyticsDto,
  type ProviderModeFilter,
} from "@/lib/instadm/automation-schemas";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import { assertConnectionMatchesOperatingMode } from "@/lib/server/instadm/providers/registry";
import { createAdminClient } from "@/lib/supabase/admin";

export async function getWorkspaceDashboardAnalytics(
  ctx: InstadmAuthorizedContext,
  options?: {
    days?: string | number | null;
    providerMode?: ProviderModeFilter | null;
  }
): Promise<DashboardAnalyticsDto> {
  const targetMode =
    options?.providerMode ?? operatingModeToProviderModeStrict(ctx.mode);
  if (options?.providerMode) {
    assertConnectionMatchesOperatingMode(ctx.mode, options.providerMode);
  }

  const days = clampAnalyticsDays(options?.days, 30, 90);
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_workspace_analytics", {
    p_workspace_id: ctx.workspaceId,
    p_provider_mode: targetMode,
    p_days: days,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new RouteAccessError(
      500,
      "ANALYTICS_QUERY_FAILED",
      "Could not load workspace analytics."
    );
  }

  const obj = data as Record<string, unknown>;
  const rangeObj =
    obj.range && typeof obj.range === "object" && !Array.isArray(obj.range)
      ? (obj.range as Record<string, unknown>)
      : {};
  const totalsObj =
    obj.totals && typeof obj.totals === "object" && !Array.isArray(obj.totals)
      ? (obj.totals as Record<string, unknown>)
      : {};

  const daily = Array.isArray(obj.daily)
    ? obj.daily.map((d) => {
        const rec = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
        return {
          date: String(rec.date || ""),
          sent: Number(rec.sent || 0),
          failed: Number(rec.failed || 0),
          clicks: Number(rec.clicks || 0),
        };
      })
    : [];

  const topAutomations = Array.isArray(obj.topAutomations)
    ? obj.topAutomations.map((a) => {
        const rec = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
        return {
          id: String(rec.id || ""),
          name: String(rec.name || ""),
          sent: Number(rec.sent || 0),
          clicks: Number(rec.clicks || 0),
        };
      })
    : [];

  const nowIso = new Date().toISOString();
  return {
    providerMode: targetMode,
    range: {
      from: typeof rangeObj.from === "string" ? rangeObj.from : nowIso,
      to: typeof rangeObj.to === "string" ? rangeObj.to : nowIso,
      days,
    },
    totals: {
      triggered: Number(totalsObj.triggered || 0),
      sent: Number(totalsObj.sent || 0),
      failed: Number(totalsObj.failed || 0),
      clicks: Number(totalsObj.clicks || 0),
      contacts: Number(totalsObj.contacts || 0),
    },
    activeAutomations: Number(obj.activeAutomations || 0),
    channels: Number(obj.channels || 0),
    daily,
    topAutomations,
  };
}
