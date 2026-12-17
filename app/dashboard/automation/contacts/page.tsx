import { redirect } from "next/navigation";
import { ContactsClient } from "@/components/instadm/contacts-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { listWorkspaceContacts } from "@/lib/server/instadm/contacts/service";

export const instant = false;

export default async function InstadmContactsPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/login");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs || snapshot.mode === "DISABLED") {
    return (
      <ContactsClient
        snapshot={snapshot}
        initialPage={{ items: [], nextCursor: null, hasMore: false }}
        accounts={[]}
      />
    );
  }

  const ctx = await requireInstadmWorkspaceAccess({
    workspaceId: activeWs.id,
    permission: "contacts.read",
  });

  const [initialPage, accountsRes] = await Promise.all([
    listWorkspaceContacts(ctx, { limit: 25 }),
    listWorkspaceInstagramAccounts(ctx),
  ]);

  return (
    <ContactsClient
      snapshot={snapshot}
      initialPage={initialPage}
      accounts={accountsRes.accounts}
    />
  );
}
