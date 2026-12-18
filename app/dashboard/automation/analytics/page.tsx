import { redirect } from "next/navigation";
import { AnalyticsClient } from "@/components/instadm/analytics-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { createEmptyDetailedAnalytics } from "@/lib/server/instadm/analytics/core";
import { getDetailedWorkspaceAnalytics } from "@/lib/server/instadm/analytics/report";

export const instant = false;

export default async function InstadmAnalyticsPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (
    !activeWs ||
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("analytics.read")
  ) {
    return (
      <AnalyticsClient
        key="disabled"
        snapshot={snapshot}
        accounts={[]}
        initialAnalytics={createEmptyDetailedAnalytics(snapshot.mode, 30, null)}
      />
    );
  }

  let initialAnalytics = createEmptyDetailedAnalytics(snapshot.mode, 30, null);
  let accounts: Awaited<ReturnType<typeof listWorkspaceInstagramAccounts>>["accounts"] = [];
  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "analytics.read",
    });

    const [loadedAnalytics, accountsRes] = await Promise.all([
      getDetailedWorkspaceAnalytics(ctx, { days: 30 }),
      listWorkspaceInstagramAccounts(ctx),
    ]);
    initialAnalytics = loadedAnalytics;
    accounts = accountsRes.accounts;
  } catch {
    initialAnalytics = createEmptyDetailedAnalytics(snapshot.mode, 30, null);
    accounts = [];
  }

  return (
    <AnalyticsClient
      key={activeWs.id}
      snapshot={snapshot}
      accounts={accounts}
      initialAnalytics={initialAnalytics}
    />
  );
}
