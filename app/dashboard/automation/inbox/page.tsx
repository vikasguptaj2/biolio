import { redirect } from "next/navigation";
import { InstadmInboxClient } from "@/components/instadm/inbox-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import {
  listInstagramAccountConversations,
  listWorkspaceInstagramAccounts,
  type InstagramAccountDto,
} from "@/lib/server/instadm/accounts/service";
import type { InstagramConversationSummary } from "@/lib/server/instadm/providers/types";

export const instant = false;

export default async function InstadmInboxPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  let initialAccounts: InstagramAccountDto[] = [];
  let initialAccountId: string | null = null;
  let initialConversations: InstagramConversationSummary[] = [];

  if (
    activeWs &&
    snapshot.mode !== "DISABLED" &&
    !activeWs.instadmPaused &&
    activeWs.permissions.includes("channels.read")
  ) {
    try {
      const ctx = await requireInstadmWorkspaceAccess({
        workspaceId: activeWs.id,
        permission: "channels.read",
      });
      const accountsRes = await listWorkspaceInstagramAccounts(ctx);
      initialAccounts = accountsRes.accounts;

      const defaultAcc =
        initialAccounts.find((a) => a.status === "connected") ??
        initialAccounts[0] ??
        null;
      initialAccountId = defaultAcc?.id ?? null;

      if (
        defaultAcc &&
        defaultAcc.status === "connected" &&
        activeWs.permissions.includes("inbox.read")
      ) {
        const inboxCtx = await requireInstadmWorkspaceAccess({
          workspaceId: activeWs.id,
          permission: "inbox.read",
        });
        initialConversations = await listInstagramAccountConversations(
          inboxCtx,
          defaultAcc.id,
          25
        ).catch(() => []);
      }
    } catch {
      initialAccounts = [];
    }
  }

  return (
    <InstadmInboxClient
      snapshot={snapshot}
      initialAccounts={initialAccounts}
      initialAccountId={initialAccountId}
      initialConversations={initialConversations}
    />
  );
}
