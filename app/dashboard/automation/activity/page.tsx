import { redirect } from "next/navigation";
import { ActivityClient } from "@/components/instadm/activity-client";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import { listWorkspaceInstagramAccounts } from "@/lib/server/instadm/accounts/service";
import { listWorkspaceActivity } from "@/lib/server/instadm/activity/service";
import { listAutomations } from "@/lib/server/instadm/automations/service";

export const instant = false;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function InstadmActivityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (
    !activeWs ||
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("activity.read")
  ) {
    return (
      <ActivityClient
        key="disabled"
        snapshot={snapshot}
        initialPage={{ items: [], nextCursor: null, hasMore: false }}
        automations={[]}
        accounts={[]}
      />
    );
  }

  const sp = await searchParams;
  const rawContactId =
    typeof sp.contactId === "string" ? sp.contactId.trim() : "";
  const initialContactId = UUID_RE.test(rawContactId) ? rawContactId : "";

  let initialPage: Awaited<ReturnType<typeof listWorkspaceActivity>> = {
    items: [],
    nextCursor: null,
    hasMore: false,
  };
  let automations: Awaited<ReturnType<typeof listAutomations>> = [];
  let accounts: Awaited<ReturnType<typeof listWorkspaceInstagramAccounts>>["accounts"] = [];
  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "activity.read",
    });

    const [loadedPage, loadedAutos, accountsRes] = await Promise.all([
      listWorkspaceActivity(ctx, {
        limit: 25,
        contactId: initialContactId || undefined,
      }),
      listAutomations(ctx),
      listWorkspaceInstagramAccounts(ctx),
    ]);
    initialPage = loadedPage;
    automations = loadedAutos;
    accounts = accountsRes.accounts;
  } catch {
    initialPage = { items: [], nextCursor: null, hasMore: false };
    automations = [];
    accounts = [];
  }

  return (
    <ActivityClient
      key={`${activeWs.id}:${initialContactId}`}
      snapshot={snapshot}
      initialPage={initialPage}
      automations={automations}
      accounts={accounts}
      initialContactId={initialContactId}
    />
  );
}
