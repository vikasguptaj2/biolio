import { notFound, redirect } from "next/navigation";
import { AutomationBuilderClient } from "@/components/instadm/automation-builder-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { getAutomation } from "@/lib/server/instadm/automations/service";

export const instant = false;

export default async function EditInstadmAutomationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/login");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs) {
    redirect("/dashboard/automation/workspaces");
  }

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId: activeWs.id,
    permission: "automations.read",
  });

  let detail;
  try {
    detail = await getAutomation(ctx, id, {
      includeTrackedLinks: true,
      includeVersions: true,
    });
  } catch {
    notFound();
  }

  const accountsRes = await listWorkspaceInstagramAccounts(ctx);

  return (
    <AutomationBuilderClient
      mode="edit"
      workspaceId={ctx.workspaceId}
      canWrite={ctx.permissions.includes("automations.write")}
      accounts={accountsRes.accounts}
      initialAutomation={detail.automation}
      initialTrackedLinks={detail.trackedLinks}
      initialVersions={detail.versions ?? []}
    />
  );
}
