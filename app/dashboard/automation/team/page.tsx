import { InstadmTeamClient } from "@/components/instadm/team-client";
import { resolveInstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { listPendingWorkspaceInvitations } from "@/lib/server/instadm/invitations";
import { listWorkspaceMembers } from "@/lib/server/instadm/workspaces";

export const instant = false;

export default async function InstadmTeamPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  const activeWs = snapshot.activeWorkspace;

  let members: Awaited<ReturnType<typeof listWorkspaceMembers>> = [];
  let invitations: Awaited<ReturnType<typeof listPendingWorkspaceInvitations>> = [];
  if (activeWs && !snapshot.mfaRequired && !snapshot.killswitchActive) {
    try {
      const [loadedMembers, loadedInvitations] = await Promise.all([
        listWorkspaceMembers(activeWs.id),
        activeWs.permissions.includes("members.invite")
          ? listPendingWorkspaceInvitations(activeWs.id)
          : Promise.resolve([]),
      ]);
      members = loadedMembers;
      invitations = loadedInvitations;
    } catch {
      members = [];
      invitations = [];
    }
  }

  return (
    <InstadmTeamClient
      activeWorkspace={activeWs}
      currentUserId={snapshot.userId || ""}
      initialMembers={members}
      initialInvitations={invitations}
    />
  );
}
