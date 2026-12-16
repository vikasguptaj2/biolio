import { InstadmOverviewClient } from "@/components/instadm/overview-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";

export const instant = false;

export default async function InstadmOverviewPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  const activeWs = snapshot.activeWorkspace;
  let connectedAccountCount = 0;

  if (
    activeWs &&
    snapshot.mode !== "DISABLED" &&
    activeWs.permissions.includes("channels.read")
  ) {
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

  return (
    <InstadmOverviewClient
      snapshot={snapshot}
      connectedAccountCount={connectedAccountCount}
    />
  );
}
