import { InstadmTeamClient } from "@/components/instadm/team-client";
import { resolveInstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { listPendingWorkspaceInvitations } from "@/lib/server/instadm/invitations";
import { listWorkspaceMembers } from "@/lib/server/instadm/workspaces";

export const instant = false;

export default async function InstadmTeamPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  const activeWs = snapshot.activeWorkspace;

  const [members, invitations] = activeWs
    ? await Promise.all([
        listWorkspaceMembers(activeWs.id),
        activeWs.permissions.includes("members.invite")
          ? listPendingWorkspaceInvitations(activeWs.id)
          : Promise.resolve([]),
      ])
    : [[], []];

  return (
    <InstadmTeamClient
      activeWorkspace={activeWs}
      currentUserId={snapshot.userId || ""}
      initialMembers={members}
      initialInvitations={invitations}
    />
  );
}
