import { redirect } from "next/navigation";
import { ContentClient } from "@/components/instadm/content-client";
import type {
  BufferChannelDto,
  BufferPostDto,
  BufferStatusDto,
} from "@/lib/instadm/automation-schemas";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import {
  listInstagramAccountMedia,
  listWorkspaceInstagramAccounts,
} from "@/lib/server/instadm/accounts/service";
import { listAutomations } from "@/lib/server/instadm/automations/service";
import {
  getBufferStatus,
  listBufferChannels,
  listBufferPosts,
} from "@/lib/server/instadm/buffer/service";
import {
  isInstagramAccountNeedsReauth,
  pickDefaultInstagramAccountId,
} from "@/lib/server/instadm/content/core";
import type { InstagramMediaItem } from "@/lib/server/instadm/providers/types";

export const instant = false;

const EMPTY_BUFFER_STATUS: BufferStatusDto = {
  connected: false,
  organizationId: null,
  organizationName: null,
  lastSyncedAt: null,
  lastError: null,
};

export default async function InstadmContentPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (
    !activeWs ||
    snapshot.mode === "DISABLED" ||
    activeWs.instadmPaused ||
    !activeWs.permissions.includes("automations.read")
  ) {
    return (
      <ContentClient
        snapshot={snapshot}
        accounts={[]}
        automations={[]}
        initialAccountId=""
        initialMedia={[]}
        initialMediaError={null}
        initialBufferStatus={EMPTY_BUFFER_STATUS}
        initialBufferChannels={[]}
        initialBufferPosts={[]}
        initialBufferError={null}
      />
    );
  }

  let accounts: Awaited<ReturnType<typeof listWorkspaceInstagramAccounts>>["accounts"] = [];
  let automations: Awaited<ReturnType<typeof listAutomations>> = [];
  let bufferStatus: BufferStatusDto = EMPTY_BUFFER_STATUS;
  let initialAccountId = "";
  let initialMedia: InstagramMediaItem[] = [];
  let initialMediaError: string | null = null;
  let initialBufferChannels: BufferChannelDto[] = [];
  let initialBufferPosts: BufferPostDto[] = [];
  let initialBufferError: string | null = null;

  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: activeWs.id,
      permission: "automations.read",
    });

    const [accountsRes, loadedAutomations, loadedBufferStatus] = await Promise.all([
      listWorkspaceInstagramAccounts(ctx),
      listAutomations(ctx),
      getBufferStatus(ctx),
    ]);
    accounts = accountsRes.accounts;
    automations = loadedAutomations;
    bufferStatus = loadedBufferStatus;

    initialAccountId = pickDefaultInstagramAccountId(accounts);
    const selectedAcc = accounts.find((a) => a.id === initialAccountId);

    if (selectedAcc && !isInstagramAccountNeedsReauth(selectedAcc)) {
      try {
        initialMedia = await listInstagramAccountMedia(ctx, selectedAcc.id, 24);
      } catch (err) {
        initialMediaError =
          err instanceof Error && err.message
            ? err.message
            : "Could not load Instagram posts.";
      }
    }

    if (bufferStatus.connected && bufferStatus.organizationId) {
      try {
        const [channels, posts] = await Promise.all([
          listBufferChannels(ctx),
          listBufferPosts(ctx, "scheduled"),
        ]);
        initialBufferChannels = channels;
        initialBufferPosts = posts;
      } catch (err) {
        initialBufferError =
          err instanceof Error && err.message
            ? err.message
            : "Could not load Buffer scheduled posts.";
      }
    }
  } catch {
    accounts = [];
    automations = [];
    bufferStatus = EMPTY_BUFFER_STATUS;
  }

  return (
    <ContentClient
      key={activeWs.id}
      snapshot={snapshot}
      accounts={accounts}
      automations={automations}
      initialAccountId={initialAccountId}
      initialMedia={initialMedia}
      initialMediaError={initialMediaError}
      initialBufferStatus={bufferStatus}
      initialBufferChannels={initialBufferChannels}
      initialBufferPosts={initialBufferPosts}
      initialBufferError={initialBufferError}
    />
  );
}
