import { Suspense } from "react";
import { connection } from "next/server";
import { InstadmAccountsClient } from "@/components/instadm/accounts-client";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import {
  resolveInstadmAccessSnapshot,
  requireInstadmWorkspaceAccess,
} from "@/lib/server/instadm/access";
import {
  listWorkspaceInstagramAccounts,
  type InstagramAccountDto,
} from "@/lib/server/instadm/accounts/service";

export const instant = false;

async function AccountsPageContent({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; oauth_error?: string }>;
}) {
  await connection();
  const [snapshot, params] = await Promise.all([
    resolveInstadmAccessSnapshot(),
    searchParams,
  ]);

  const activeWs = snapshot.activeWorkspace;
  let initialAccounts: InstagramAccountDto[] = [];
  let initialWebhookStatus: { verifiedAt: string | null; lastEventAt: string | null } = {
    verifiedAt: null,
    lastEventAt: null,
  };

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
      initialAccounts = result.accounts;
      initialWebhookStatus = result.webhookStatus;
    } catch {
      initialAccounts = [];
    }
  }

  return (
    <InstadmAccountsClient
      key={activeWs?.id ?? "no-ws"}
      activeWorkspace={activeWs}
      mode={snapshot.mode}
      initialAccounts={initialAccounts}
      initialWebhookStatus={initialWebhookStatus}
      publicOrigin={publicSiteOrigin()}
      connectedParam={params.connected ?? null}
      oauthErrorParam={params.oauth_error ?? null}
    />
  );
}

export default function InstadmAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string; oauth_error?: string }>;
}) {
  return (
    <Suspense
      fallback={
        <div
          aria-busy="true"
          className="space-y-4 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6"
        >
          <div className="h-6 w-56 animate-pulse rounded-lg bg-[#efe7dc]" />
          <div className="grid gap-4 md:grid-cols-2">
            <div className="h-44 animate-pulse rounded-2xl bg-[#f7f0e6]" />
            <div className="h-44 animate-pulse rounded-2xl bg-[#f7f0e6]" />
          </div>
        </div>
      }
    >
      <AccountsPageContent searchParams={searchParams} />
    </Suspense>
  );
}
