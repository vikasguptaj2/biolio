import { InstadmOverviewClient } from "@/components/instadm/overview-client";
import type { DashboardAnalyticsDto } from "@/lib/instadm/automation-schemas";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { getWorkspaceDashboardAnalytics } from "@/lib/server/instadm/analytics/service";

export const instant = false;

export default async function InstadmOverviewPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  const activeWs = snapshot.activeWorkspace;
  let connectedAccountCount = 0;
  let initialAnalytics: DashboardAnalyticsDto | null = null;

  if (activeWs && snapshot.mode !== "DISABLED") {
    if (activeWs.permissions.includes("channels.read")) {
      try {
        const ctx = await requireInstadmWorkspaceAccess({
          workspaceId: activeWs.id,
          permission: "channels.read",
        });
        const result = await listWorkspaceInstagramAccounts(ctx);
        connectedAccountCount = result.accounts.length;
      } catch {
        connectedAccountCount = 0;
      }
    }

    if (activeWs.permissions.includes("analytics.read")) {
      try {
        const ctx = await requireInstadmWorkspaceAccess({
          workspaceId: activeWs.id,
          permission: "analytics.read",
        });
        initialAnalytics = await getWorkspaceDashboardAnalytics(ctx, { days: 30 });
      } catch {
        initialAnalytics = null;
      }
    }
  }

  return (
    <InstadmOverviewClient
      snapshot={snapshot}
      connectedAccountCount={connectedAccountCount}
      initialAnalytics={initialAnalytics}
    />
  );
}
