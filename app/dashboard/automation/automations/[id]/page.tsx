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
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs) {
    redirect("/dashboard/automation/workspaces");
  }
  if (snapshot.mfaRequired) {
    redirect("/auth/mfa?next=/dashboard/automation/automations");
  }
  if (
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("automations.read")
  ) {
    redirect("/dashboard/automation/automations");
  }

  let ctx;
  let detail;
  let accountsRes;
  try {
    ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "automations.read",
    });

    detail = await getAutomation(ctx, id, {
      includeTrackedLinks: true,
      includeVersions: true,
    });
    accountsRes = await listWorkspaceInstagramAccounts(ctx);
  } catch {
    notFound();
  }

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
