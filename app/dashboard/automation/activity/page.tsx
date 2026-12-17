import { redirect } from "next/navigation";
import { ActivityClient } from "@/components/instadm/activity-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { listWorkspaceActivity } from "@/lib/server/instadm/activity/service";
import { listAutomations } from "@/lib/server/instadm/automations/service";

export const instant = false;

export default async function InstadmActivityPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/login");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs || snapshot.mode === "DISABLED") {
    return (
      <ActivityClient
        snapshot={snapshot}
        initialPage={{ items: [], nextCursor: null, hasMore: false }}
        automations={[]}
        accounts={[]}
      />
    );
  }

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId: activeWs.id,
    permission: "activity.read",
  });

  const [initialPage, automations, accountsRes] = await Promise.all([
    listWorkspaceActivity(ctx, { limit: 25 }),
    listAutomations(ctx),
    listWorkspaceInstagramAccounts(ctx),
  ]);

  return (
    <ActivityClient
      snapshot={snapshot}
      initialPage={initialPage}
      automations={automations}
      accounts={accountsRes.accounts}
    />
  );
}
