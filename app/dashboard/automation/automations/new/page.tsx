import { redirect } from "next/navigation";
import { AutomationBuilderClient } from "@/components/instadm/automation-builder-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";

export const instant = false;

export default async function NewInstadmAutomationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/login");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs) {
    redirect("/dashboard/automation/workspaces");
  }
  if (!activeWs.permissions.includes("automations.write")) {
    redirect("/dashboard/automation/automations");
  }

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId: activeWs.id,
    permission: "automations.write",
  });

  const sp = await searchParams;
  const defaultChannelId =
    typeof sp.channelId === "string" ? sp.channelId.trim() : null;
  const defaultBufferPostId =
    typeof sp.bufferPostId === "string" ? sp.bufferPostId.trim() : null;

  const accountsRes = await listWorkspaceInstagramAccounts(ctx);

  return (
    <AutomationBuilderClient
      mode="create"
      workspaceId={ctx.workspaceId}
      canWrite={ctx.permissions.includes("automations.write")}
      accounts={accountsRes.accounts}
      defaultChannelId={defaultChannelId}
      defaultBufferPostId={defaultBufferPostId}
    />
  );
}
