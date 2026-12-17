import { redirect } from "next/navigation";
import { IntegrationsClient } from "@/components/instadm/integrations-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { getBufferStatus } from "@/lib/server/instadm/buffer/service";

export const instant = false;

export default async function InstadmIntegrationsPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/login");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs || snapshot.mode === "DISABLED") {
    return (
      <IntegrationsClient
        snapshot={snapshot}
        initialStatus={{
          connected: false,
          organizationId: null,
          organizationName: null,
          lastSyncedAt: null,
          lastError: null,
        }}
      />
    );
  }

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId: activeWs.id,
    permission: "automations.read",
  });

  const initialStatus = await getBufferStatus(ctx);

  return <IntegrationsClient snapshot={snapshot} initialStatus={initialStatus} />;
}
