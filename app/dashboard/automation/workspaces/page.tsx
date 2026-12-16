import { InstadmWorkspacesClient } from "@/components/instadm/workspaces-client";
import { resolveInstadmAccessSnapshot } from "@/lib/server/instadm/access";

export const instant = false;

export default async function InstadmWorkspacesPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  return (
    <InstadmWorkspacesClient
      initialWorkspaces={snapshot.workspaces}
      initialActiveId={snapshot.activeWorkspace?.id ?? null}
    />
  );
}
