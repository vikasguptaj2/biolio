import { InstadmOverviewClient } from "@/components/instadm/overview-client";
import type { DashboardAnalyticsDto, DeliveryDto } from "@/lib/instadm/automation-schemas";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { listWorkspaceActivity } from "@/lib/server/instadm/activity/service";
import { getWorkspaceDashboardAnalytics } from "@/lib/server/instadm/analytics/service";
import { listAutomations } from "@/lib/server/instadm/automations/service";

export const instant = false;

export default async function InstadmOverviewPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  const activeWs = snapshot.activeWorkspace;
  let connectedAccountCount = 0;
  let totalAutomationsCount = 0;
  let initialAnalytics: DashboardAnalyticsDto | null = null;
  let recentDeliveries: DeliveryDto[] = [];

  if (activeWs && snapshot.mode !== "DISABLED") {
    const permissions = new Set(activeWs.permissions);
    const [accountsCountRes, automationsCountRes, analyticsRes, activityRes] =
      await Promise.all([
        permissions.has("channels.read")
          ? requireInstadmWorkspaceAccess({
              workspaceId: activeWs.id,
              permission: "channels.read",
            })
              .then((ctx) => listWorkspaceInstagramAccounts(ctx))
              .then((res) => res.accounts.length)
              .catch(() => 0)
          : Promise.resolve(0),
        permissions.has("automations.read")
          ? requireInstadmWorkspaceAccess({
              workspaceId: activeWs.id,
              permission: "automations.read",
            })
              .then((ctx) => listAutomations(ctx))
              .then((rows) => rows.length)
              .catch(() => 0)
          : Promise.resolve(0),
        permissions.has("analytics.read")
          ? requireInstadmWorkspaceAccess({
              workspaceId: activeWs.id,
              permission: "analytics.read",
            })
              .then((ctx) => getWorkspaceDashboardAnalytics(ctx, { days: 30 }))
              .catch(() => null)
          : Promise.resolve(null),
        permissions.has("activity.read")
          ? requireInstadmWorkspaceAccess({
              workspaceId: activeWs.id,
              permission: "activity.read",
            })
              .then((ctx) => listWorkspaceActivity(ctx, { limit: 5 }))
              .then((page) => page.items)
              .catch(() => [])
          : Promise.resolve([]),
      ]);

    connectedAccountCount = accountsCountRes;
    totalAutomationsCount = automationsCountRes;
    initialAnalytics = analyticsRes;
    recentDeliveries = activityRes;
  }

  return (
    <InstadmOverviewClient
      snapshot={snapshot}
      connectedAccountCount={connectedAccountCount}
      totalAutomationsCount={totalAutomationsCount}
      initialAnalytics={initialAnalytics}
      recentDeliveries={recentDeliveries}
    />
  );
}
