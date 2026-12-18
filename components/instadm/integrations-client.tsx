"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  CalendarClock,
  CheckCircle2,
  Link2,
  Loader2,
  Plug,
  RefreshCw,
  Trash2,
} from "lucide-react";
import type {
  BufferChannelDto,
  BufferOrganizationDto,
  BufferPostDto,
  BufferStatusDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import {
  InstadmEmptyState,
  InstadmOperatingModeBanner,
  InstadmPageHeader,
} from "@/components/instadm/primitives";
import {
  extractApiError,
  formatUtcDateTime,
} from "@/components/instadm/ui-helpers";

export function IntegrationsClient({
  snapshot,
  initialStatus,
}: {
  snapshot: InstadmAccessSnapshot;
  initialStatus: BufferStatusDto;
}) {
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;
  const activeWsId = activeWs?.id ?? null;
  const canManageBuffer = Boolean(activeWs?.permissions.includes("buffer.manage"));
  const canWriteAutomations = Boolean(
    activeWs?.permissions.includes("automations.write")
  );

  const [status, setStatus] = useState<BufferStatusDto>(initialStatus);
  const [apiKeyInput, setApiKeyInput] = useState<string>("");
  const [orgs, setOrgs] = useState<BufferOrganizationDto[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>(
    initialStatus.organizationId ?? ""
  );
  const [channels, setChannels] = useState<BufferChannelDto[]>([]);
  const [posts, setPosts] = useState<BufferPostDto[]>([]);
  const [postView, setPostView] = useState<"scheduled" | "sent">("scheduled");

  const [loadingOrgs, setLoadingOrgs] = useState<boolean>(false);
  const [loadingPosts, setLoadingPosts] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!hydrated || !activeWsId || !status.connected) {
      return;
    }
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      setLoadingOrgs(true);
      try {
        const res = await fetch(
          `/api/instadm/integrations/buffer/organizations?workspaceId=${encodeURIComponent(activeWsId)}`,
          { signal: controller.signal }
        );
        const body = (await res.json()) as {
          organizations?: BufferOrganizationDto[];
        };
        if (res.ok && Array.isArray(body.organizations)) {
          setOrgs(body.organizations);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
      } finally {
        setLoadingOrgs(false);
      }
    });

    return () => controller.abort();
  }, [hydrated, activeWsId, status.connected]);

  useEffect(() => {
    if (
      !hydrated ||
      !activeWsId ||
      !status.connected ||
      !status.organizationId
    ) {
      return;
    }
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      setLoadingPosts(true);
      try {
        const [chRes, postRes] = await Promise.all([
          fetch(
            `/api/instadm/integrations/buffer/channels?workspaceId=${encodeURIComponent(activeWsId)}`,
            { signal: controller.signal }
          ),
          fetch(
            `/api/instadm/integrations/buffer/posts?workspaceId=${encodeURIComponent(activeWsId)}&view=${postView}`,
            { signal: controller.signal }
          ),
        ]);
        const chBody = (await chRes.json()) as { channels?: BufferChannelDto[] };
        const postBody = (await postRes.json()) as { posts?: BufferPostDto[] };
        if (chRes.ok && Array.isArray(chBody.channels)) {
          setChannels(chBody.channels);
        }
        if (postRes.ok && Array.isArray(postBody.posts)) {
          setPosts(postBody.posts);
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
      } finally {
        setLoadingPosts(false);
      }
    });

    return () => controller.abort();
  }, [hydrated, activeWsId, status.connected, status.organizationId, postView]);

  async function handleConnectBuffer(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWsId || !canManageBuffer) return;
    setPendingAction("connect");
    setFeedback(null);
    try {
      const res = await fetch("/api/instadm/integrations/buffer", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: activeWsId,
          apiKey: apiKeyInput.trim(),
        }),
      });
      const body = (await res.json()) as { status?: BufferStatusDto };
      if (!res.ok || !body.status) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not connect Buffer API key.").text,
        });
        return;
      }
      setApiKeyInput("");
      setStatus(body.status);
      setSelectedOrgId(body.status.organizationId ?? "");
      setFeedback({
        type: "success",
        text: "Connected Buffer account securely.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleSelectOrg(nextOrgId: string) {
    if (!activeWsId || !canManageBuffer || !nextOrgId) return;
    setSelectedOrgId(nextOrgId);
    setPendingAction("select_org");
    setFeedback(null);
    try {
      const res = await fetch(
        "/api/instadm/integrations/buffer/organizations",
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWsId,
            organizationId: nextOrgId,
          }),
        }
      );
      const body = (await res.json()) as { status?: BufferStatusDto };
      if (!res.ok || !body.status) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not select Buffer organization.").text,
        });
        return;
      }
      setStatus(body.status);
      setFeedback({
        type: "success",
        text: `Selected organization "${body.status.organizationName || nextOrgId}".`,
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleDisconnectBuffer() {
    if (!activeWsId || !canManageBuffer) return;
    setPendingAction("disconnect");
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/integrations/buffer?workspaceId=${encodeURIComponent(activeWsId)}`,
        { method: "DELETE" }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not disconnect Buffer.").text,
        });
        return;
      }
      setConfirmDisconnect(false);
      setStatus({
        connected: false,
        organizationId: null,
        organizationName: null,
        lastSyncedAt: null,
        lastError: null,
      });
      setOrgs([]);
      setChannels([]);
      setPosts([]);
      setSelectedOrgId("");
      setFeedback({ type: "info", text: "Disconnected Buffer integration." });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleRefreshPosts() {
    if (!activeWsId || !status.connected || !status.organizationId) return;
    setLoadingPosts(true);
    try {
      const res = await fetch(
        `/api/instadm/integrations/buffer/posts?workspaceId=${encodeURIComponent(activeWsId)}&view=${postView}`
      );
      const body = (await res.json()) as { posts?: BufferPostDto[] };
      if (res.ok && Array.isArray(body.posts)) {
        setPosts(body.posts);
      } else {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not refresh Buffer posts.").text,
        });
      }
    } finally {
      setLoadingPosts(false);
    }
  }

  if (!activeWs) {
    return (
      <div className="space-y-6">
        <InstadmPageHeader
          title={messages.integrations.pageTitle}
          subtitle={messages.integrations.pageSubtitle}
        />
        <InstadmEmptyState
          icon={<Plug className="h-6 w-6 text-[#6b606e]" />}
          title={messages.shell.workspaceSelectionRequiredTitle}
          description={messages.shell.workspaceSelectionRequiredBody}
          action={
            <Link
              href="/dashboard/automation/workspaces"
              className="inline-flex min-h-10 items-center rounded-xl bg-[#211b29] px-4 py-2 text-xs font-bold text-white"
            >
              {messages.shell.goToWorkspaces}
            </Link>
          }
        />
      </div>
    );
  }

  const channelsByBufferId = new Map(channels.map((ch) => [ch.id, ch]));

  return (
    <div className="space-y-6" data-hydrated={hydrated ? "true" : "false"}>
      <InstadmPageHeader
        title={`${messages.integrations.pageTitle} (${snapshot.mode})`}
        subtitle={messages.integrations.pageSubtitle}
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border p-3 text-xs font-semibold ${
            feedback.type === "error"
              ? "border-red-200 bg-red-50 text-red-900"
              : feedback.type === "success"
                ? "border-[#b5dfd2] bg-[#e9f7f2] text-[#175948]"
                : "border-[#dcd2c5] bg-[#fffdf8] text-[#211b29]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <Plug className="mt-0.5 h-5 w-5 text-[#f36b3f]" aria-hidden="true" />
            <div>
              <h2 className="text-base font-extrabold text-[#211b29]">
                {messages.integrations.bufferCardTitle}
              </h2>
              <p className="mt-0.5 text-xs text-[#6b606e]">
                {messages.integrations.bufferCardSubtitle}
              </p>
            </div>
          </div>

          <span
            data-testid="buffer-status-badge"
            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-[11px] font-bold uppercase ${
              status.connected
                ? "border-[#b5dfd2] bg-[#e9f7f2] text-[#175948]"
                : "border-[#dcd2c5] bg-[#f4efe7] text-[#5b506b]"
            }`}
          >
            {status.connected && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
            {status.connected
              ? messages.integrations.connectedBadge
              : messages.integrations.notConnectedBadge}
          </span>
        </div>

        {status.lastError && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
            {messages.integrations.lastSyncErrorPrefix} <strong>{status.lastError}</strong>
          </div>
        )}

        {status.connected ? (
          <div className="space-y-4 border-t border-[#efe7dc] pt-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="buffer-org-select"
                  className="block text-[11px] font-bold uppercase text-[#5a5064]"
                >
                  {messages.integrations.orgLabel}
                </label>
                {orgs.length > 0 ? (
                  <select
                    id="buffer-org-select"
                    data-testid="buffer-org-select"
                    value={selectedOrgId}
                    disabled={
                      !hydrated || !canManageBuffer || pendingAction === "select_org"
                    }
                    onChange={(e) => void handleSelectOrg(e.target.value)}
                    className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
                  >
                    <option value="">{messages.integrations.selectOrgPlaceholder}</option>
                    {orgs.map((org) => (
                      <option key={org.id} value={org.id}>
                        {org.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="mt-1.5 text-xs font-semibold text-[#211b29]">
                    {loadingOrgs
                      ? messages.integrations.loadingOrgs
                      : status.organizationName ||
                        status.organizationId ||
                        messages.integrations.noOrgSelected}
                  </p>
                )}
              </div>

              <div className="text-xs text-[#5a5064]">
                <span className="block text-[11px] font-bold uppercase">
                  {messages.integrations.lastSyncedLabel}
                </span>
                <p className="mt-1.5 font-semibold text-[#211b29] tabular-nums">
                  {formatUtcDateTime(status.lastSyncedAt, locale)}
                </p>
              </div>
            </div>

            {canManageBuffer && (
              <div className="flex flex-wrap items-center gap-2">
                {confirmDisconnect ? (
                  <>
                    <button
                      type="button"
                      disabled={!hydrated || pendingAction === "disconnect"}
                      onClick={() => void handleDisconnectBuffer()}
                      className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
                    >
                      {messages.integrations.confirmDisconnectButton}
                    </button>
                    <button
                      type="button"
                      disabled={!hydrated}
                      onClick={() => setConfirmDisconnect(false)}
                      className="inline-flex min-h-9 items-center rounded-lg border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29]"
                    >
                      {messages.common.cancel}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!hydrated}
                    onClick={() => setConfirmDisconnect(true)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-800 hover:bg-rose-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {messages.integrations.disconnectButton}
                  </button>
                )}
              </div>
            )}
          </div>
        ) : canManageBuffer ? (
          <form
            onSubmit={(e) => void handleConnectBuffer(e)}
            className="space-y-3 border-t border-[#efe7dc] pt-4"
          >
            <div>
              <label
                htmlFor="buffer-api-key-input"
                className="block text-[11px] font-bold uppercase text-[#5a5064]"
              >
                {messages.integrations.apiKeyLabel}
              </label>
              <input
                id="buffer-api-key-input"
                data-testid="buffer-api-key-input"
                type="password"
                required
                minLength={10}
                value={apiKeyInput}
                disabled={!hydrated || pendingAction === "connect"}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={messages.integrations.apiKeyPlaceholder}
                className="mt-1 min-h-10 w-full max-w-lg rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
              />
            </div>
            <button
              type="submit"
              data-testid="buffer-connect-btn"
              disabled={!hydrated || pendingAction === "connect" || apiKeyInput.trim().length < 10}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-60"
            >
              {pendingAction === "connect" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {messages.integrations.connectButton}
            </button>
          </form>
        ) : (
          <p className="border-t border-[#efe7dc] pt-4 text-xs text-[#6b606e]">
            {messages.integrations.adminOnlyNote}
          </p>
        )}
      </section>

      {status.connected && status.organizationId && (
        <section className="space-y-4 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-extrabold text-[#211b29]">
                {messages.integrations.postsSectionTitle}
              </h2>
              <p className="mt-0.5 text-xs text-[#6b606e]">
                {t(messages.integrations.channelsFoundMeta, {
                  count: channels.length,
                })}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex rounded-lg border border-[#dfd5c7] bg-white p-0.5">
                {(["scheduled", "sent"] as const).map((viewOpt) => (
                  <button
                    key={viewOpt}
                    type="button"
                    disabled={!hydrated}
                    onClick={() => setPostView(viewOpt)}
                    className={`rounded-md px-3 py-1 text-xs font-bold capitalize ${
                      postView === viewOpt
                        ? "bg-[#211b29] text-white"
                        : "text-[#5a5064] hover:text-[#211b29]"
                    }`}
                  >
                    {viewOpt === "scheduled"
                      ? messages.integrations.viewScheduled
                      : messages.integrations.viewSent}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={!hydrated || loadingPosts}
                onClick={() => void handleRefreshPosts()}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingPosts ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                {messages.integrations.syncPostsButton}
              </button>
            </div>
          </div>

          {channels.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#e5dcd1] bg-white px-3 py-1.5 text-xs"
                >
                  <span className="font-bold text-[#211b29]">{ch.name}</span>
                  {ch.linkedChannelId ? (
                    <span className="rounded bg-[#e9f7f2] px-1.5 py-0.5 text-[10px] font-bold text-[#175948]">
                      {messages.integrations.channelLinkedBadge}
                    </span>
                  ) : (
                    <Link
                      href="/dashboard/automation/accounts"
                      className="text-[10px] font-bold text-[#d44d22] hover:underline"
                    >
                      {messages.integrations.connectAccountLink}
                    </Link>
                  )}
                </div>
              ))}
            </div>
          )}

          {posts.length === 0 ? (
            <div className="rounded-xl border border-[#efe7dc] bg-white p-6 text-center text-xs text-[#6b606e]">
              <CalendarClock className="mx-auto mb-2 h-6 w-6 text-[#5e5466]" aria-hidden="true" />
              {loadingPosts
                ? t(messages.integrations.loadingPosts, {
                    view:
                      postView === "scheduled"
                        ? messages.integrations.viewScheduled
                        : messages.integrations.viewSent,
                  })
                : t(messages.integrations.noPostsFound, {
                    view:
                      postView === "scheduled"
                        ? messages.integrations.viewScheduled
                        : messages.integrations.viewSent,
                  })}
            </div>
          ) : (
            <div className="space-y-2.5">
              {posts.map((post) => {
                const matchedChannel = channelsByBufferId.get(post.channelId);
                const armHref = matchedChannel?.linkedChannelId
                  ? `/dashboard/automation/automations/new?bufferPostId=${encodeURIComponent(post.id)}&channelId=${encodeURIComponent(matchedChannel.linkedChannelId)}`
                  : `/dashboard/automation/automations/new?bufferPostId=${encodeURIComponent(post.id)}`;

                return (
                  <div
                    key={post.id}
                    data-testid="buffer-post-row"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#e5dcd1] bg-white p-4 text-xs"
                  >
                    <div className="space-y-1 max-w-2xl">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-[#f5ede2] px-2 py-0.5 text-[10px] font-bold uppercase text-[#211b29]">
                          {post.status}
                        </span>
                        {matchedChannel && (
                          <span className="font-bold text-[#211b29]">
                            {matchedChannel.name}
                          </span>
                        )}
                        <span className="text-[11px] text-[#5e5466] tabular-nums">
                          {post.sentAt
                            ? `${messages.integrations.sentAtPrefix} ${formatUtcDateTime(post.sentAt, locale)}`
                            : post.dueAt
                              ? `${messages.integrations.scheduledAtPrefix} ${formatUtcDateTime(post.dueAt, locale)}`
                              : messages.integrations.unscheduledLabel}
                        </span>
                        {post.automationIds.length > 0 && (
                          <span className="rounded border border-[#b5dfd2] bg-[#e9f7f2] px-2 py-0.5 text-[10px] font-bold text-[#175948]">
                            {t(messages.integrations.armedRulesBadge, {
                              count: post.automationIds.length,
                            })}
                          </span>
                        )}
                      </div>
                      <p className="text-[#211b29]">
                        {post.text || messages.integrations.noCaption}
                      </p>
                    </div>

                    {canWriteAutomations && (
                      <Link
                        href={armHref}
                        className="inline-flex min-h-9 items-center rounded-lg bg-[#211b29] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
                      >
                        {messages.integrations.armAutomationButton}
                      </Link>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
