import "server-only";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  createEmptyDetailedAnalytics,
  normalizeWorkspaceAnalyticsV2,
  parseAnalyticsDaysParam,
  parseOptionalAnalyticsConnectionId,
  type DetailedWorkspaceAnalyticsDto,
} from "@/lib/server/instadm/analytics/core";
import { createAdminClient } from "@/lib/supabase/admin";

export async function getDetailedWorkspaceAnalytics(
  ctx: InstadmAuthorizedContext,
  options?: {
    days?: string | number | null;
    channelId?: string | null;
  }
): Promise<DetailedWorkspaceAnalyticsDto> {
  const days = parseAnalyticsDaysParam(options?.days);
  const channelCheck = parseOptionalAnalyticsConnectionId(options?.channelId);
  if (!channelCheck.ok) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", channelCheck.message);
  }

  const targetMode = operatingModeToProviderModeStrict(ctx.mode);
  if (!targetMode) {
    return createEmptyDetailedAnalytics(ctx.mode, days, channelCheck.value);
  }

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_workspace_analytics_v2", {
    p_workspace_id: ctx.workspaceId,
    p_provider_mode: targetMode,
    p_days: days,
    p_connection_id: channelCheck.value ?? undefined,
  });

  if (error) {
    throw new RouteAccessError(
      500,
      "ANALYTICS_QUERY_FAILED",
      "Could not load detailed workspace analytics."
    );
  }

  return normalizeWorkspaceAnalyticsV2(data, {
    mode: ctx.mode,
    fallbackDays: days,
    connectionId: channelCheck.value,
  });
}
