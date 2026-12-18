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
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs) {
    redirect("/dashboard/automation/workspaces");
  }
  if (snapshot.mfaRequired) {
    redirect("/auth/mfa?next=/dashboard/automation/automations/new");
  }
  if (
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("automations.write")
  ) {
    redirect("/dashboard/automation/automations");
  }

  let ctx;
  let accountsRes;
  try {
    ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "automations.write",
    });
    accountsRes = await listWorkspaceInstagramAccounts(ctx);
  } catch {
    redirect("/dashboard/automation/automations");
  }

  const sp = await searchParams;
  const defaultChannelId =
    typeof sp.channelId === "string" ? sp.channelId.trim() : null;
  const defaultBufferPostId =
    typeof sp.bufferPostId === "string" ? sp.bufferPostId.trim() : null;
  const defaultPostId =
    typeof sp.postId === "string" ? sp.postId.trim() : null;

  return (
    <AutomationBuilderClient
      mode="create"
      workspaceId={ctx.workspaceId}
      canWrite={ctx.permissions.includes("automations.write")}
      accounts={accountsRes.accounts}
      defaultChannelId={defaultChannelId}
      defaultBufferPostId={defaultBufferPostId}
      defaultPostId={defaultPostId}
    />
  );
}
