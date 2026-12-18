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
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  const fallbackStatus = {
    connected: false,
    organizationId: null,
    organizationName: null,
    lastSyncedAt: null,
    lastError: null,
  };
  if (
    !activeWs ||
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("automations.read")
  ) {
    return <IntegrationsClient snapshot={snapshot} initialStatus={fallbackStatus} />;
  }

  let initialStatus: Awaited<ReturnType<typeof getBufferStatus>> = fallbackStatus;
  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "automations.read",
    });

    initialStatus = await getBufferStatus(ctx);
  } catch {
    initialStatus = fallbackStatus;
  }

  return <IntegrationsClient snapshot={snapshot} initialStatus={initialStatus} />;
}
