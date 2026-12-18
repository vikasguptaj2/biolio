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
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (
    !activeWs ||
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("contacts.read")
  ) {
    return (
      <ContactsClient
        snapshot={snapshot}
        initialPage={{ items: [], nextCursor: null, hasMore: false }}
        accounts={[]}
      />
    );
  }

  let initialPage: Awaited<ReturnType<typeof listWorkspaceContacts>> = {
    items: [],
    nextCursor: null,
    hasMore: false,
  };
  let accounts: Awaited<ReturnType<typeof listWorkspaceInstagramAccounts>>["accounts"] = [];
  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "contacts.read",
    });

    const [loadedPage, accountsRes] = await Promise.all([
      listWorkspaceContacts(ctx, { limit: 25 }),
      listWorkspaceInstagramAccounts(ctx),
    ]);
    initialPage = loadedPage;
    accounts = accountsRes.accounts;
  } catch {
    initialPage = { items: [], nextCursor: null, hasMore: false };
    accounts = [];
  }

  return (
    <ContactsClient
      key={activeWs.id}
      snapshot={snapshot}
      initialPage={initialPage}
      accounts={accounts}
    />
  );
}
