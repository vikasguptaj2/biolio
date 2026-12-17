import { redirect } from "next/navigation";
import { AutomationsListClient } from "@/components/instadm/automations-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { listAutomations } from "@/lib/server/instadm/automations/service";

export const instant = false;

export default async function InstadmAutomationsPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/login");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs || snapshot.mode === "DISABLED") {
    return (
      <AutomationsListClient
        snapshot={snapshot}
        initialAutomations={[]}
        accounts={[]}
      />
    );
  }

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId: activeWs.id,
    permission: "automations.read",
  });

  const [automations, accountsRes] = await Promise.all([
    listAutomations(ctx),
    listWorkspaceInstagramAccounts(ctx),
  ]);

  return (
    <AutomationsListClient
      snapshot={snapshot}
      initialAutomations={automations}
      accounts={accountsRes.accounts}
    />
  );
}
