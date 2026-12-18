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
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (
    !activeWs ||
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("automations.read")
  ) {
    return (
      <AutomationsListClient
        snapshot={snapshot}
        initialAutomations={[]}
        accounts={[]}
      />
    );
  }

  let automations: Awaited<ReturnType<typeof listAutomations>> = [];
  let accounts: Awaited<ReturnType<typeof listWorkspaceInstagramAccounts>>["accounts"] = [];
  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "automations.read",
    });

    const [loadedAutomations, accountsRes] = await Promise.all([
      listAutomations(ctx),
      listWorkspaceInstagramAccounts(ctx),
    ]);
    automations = loadedAutomations;
    accounts = accountsRes.accounts;
  } catch {
    automations = [];
    accounts = [];
  }

  return (
    <AutomationsListClient
      snapshot={snapshot}
      initialAutomations={automations}
      accounts={accounts}
    />
  );
}
