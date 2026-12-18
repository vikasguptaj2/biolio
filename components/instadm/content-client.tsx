"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  ExternalLink,
  Film,
  Image as ImageIcon,
  LayoutGrid,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Zap,
} from "lucide-react";
import type {
  AutomationDto,
  BufferChannelDto,
  BufferPostDto,
  BufferStatusDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import type { InstagramMediaItem } from "@/lib/server/instadm/providers/types";
import {
  buildAutomationFromBufferPostHref,
  buildAutomationFromMediaHref,
  filterBufferContentPosts,
  filterContentMedia,
  findLinkedAutomationsForMedia,
  isInstagramAccountNeedsReauth,
  isSafeHttpUrl,
  isSafeMediaThumbnailUrl,
  pickDefaultInstagramAccountId,
} from "@/lib/server/instadm/content/core";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import {
  InstadmEmptyState,
  InstadmOperatingModeBanner,
  InstadmPageHeader,
  InstadmStatusPill,
} from "@/components/instadm/primitives";
import {
  extractApiError,
  formatUtcDateTime,
  formatUtcShortDate,
} from "@/components/instadm/ui-helpers";

interface ContentClientProps {
  snapshot: InstadmAccessSnapshot;
  accounts: InstagramAccountDto[];
  automations: AutomationDto[];
  initialAccountId: string;
  initialMedia: InstagramMediaItem[];
  initialMediaError: string | null;
  initialBufferStatus: BufferStatusDto;
  initialBufferChannels: BufferChannelDto[];
  initialBufferPosts: BufferPostDto[];
  initialBufferError: string | null;
}

type ContentSourceTab = "instagram" | "buffer";
type BufferViewTab = "scheduled" | "sent";

function automationStatusTone(status: AutomationDto["status"]) {
  if (status === "ACTIVE") return "success" as const;
  if (status === "PAUSED") return "warn" as const;
  return "neutral" as const;
}

export function ContentClient({
  snapshot,
  accounts,
  automations,
  initialAccountId,
  initialMedia,
  initialMediaError,
  initialBufferStatus,
  initialBufferChannels,
  initialBufferPosts,
  initialBufferError,
}: ContentClientProps) {
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();

  const activeWs = snapshot.activeWorkspace;
  const activeWsId = activeWs?.id ?? "";
  const canWriteAutomations = Boolean(
    activeWs?.permissions.includes("automations.write")
  );
  const effectiveDefaultAccount =
    initialAccountId || pickDefaultInstagramAccountId(accounts);

  const [activeTab, setActiveTab] = useState<ContentSourceTab>("instagram");
  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    effectiveDefaultAccount
  );
  const [media, setMedia] = useState<InstagramMediaItem[]>(initialMedia);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(initialMediaError);

  const [bufferView, setBufferView] = useState<BufferViewTab>("scheduled");
  const [bufferChannels, setBufferChannels] = useState<BufferChannelDto[]>(
    initialBufferChannels
  );
  const [bufferPosts, setBufferPosts] = useState<BufferPostDto[]>(initialBufferPosts);
  const [loadingBuffer, setLoadingBuffer] = useState(false);
  const [bufferError, setBufferError] = useState<string | null>(initialBufferError);

  const [search, setSearch] = useState("");

  const mediaAbortRef = useRef<AbortController | null>(null);
  const bufferAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      mediaAbortRef.current?.abort();
      bufferAbortRef.current?.abort();
    };
  }, []);

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) ?? null,
    [accounts, selectedAccountId]
  );

  const filteredMedia = useMemo(
    () => filterContentMedia(media, search),
    [media, search]
  );

  const channelNamesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of bufferChannels) {
      map.set(ch.id, ch.name);
    }
    return map;
  }, [bufferChannels]);

  const channelsByBufferId = useMemo(() => {
    const map = new Map<string, BufferChannelDto>();
    for (const ch of bufferChannels) {
      map.set(ch.id, ch);
    }
    return map;
  }, [bufferChannels]);

  const filteredBufferPosts = useMemo(
    () => filterBufferContentPosts(bufferPosts, search, channelNamesById),
    [bufferPosts, search, channelNamesById]
  );

  async function loadAccountMedia(accountId: string) {
    if (!activeWsId || !accountId) return;
    mediaAbortRef.current?.abort();
    const controller = new AbortController();
    mediaAbortRef.current = controller;
    setLoadingMedia(true);
    setMediaError(null);

    try {
      const res = await fetch(
        `/api/instagram/accounts/${encodeURIComponent(accountId)}/media?workspaceId=${encodeURIComponent(activeWsId)}&limit=24`,
        { cache: "no-store", signal: controller.signal }
      );
      const body = (await res.json().catch(() => ({}))) as {
        media?: InstagramMediaItem[];
      };
      if (controller.signal.aborted) return;
      if (!res.ok || !Array.isArray(body.media)) {
        const parsed = extractApiError(body, messages.errors.generic);
        setMediaError(
          (parsed.code && messages.errors.codes[parsed.code]) || parsed.text
        );
        return;
      }
      setMedia(body.media);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setMediaError(messages.errors.network);
    } finally {
      if (!controller.signal.aborted) {
        setLoadingMedia(false);
      }
    }
  }

  async function loadBufferPosts(view: BufferViewTab) {
    if (
      !activeWsId ||
      !initialBufferStatus.connected ||
      !initialBufferStatus.organizationId
    ) {
      return;
    }
    bufferAbortRef.current?.abort();
    const controller = new AbortController();
    bufferAbortRef.current = controller;
    setLoadingBuffer(true);
    setBufferError(null);

    try {
      const [chRes, postsRes] = await Promise.all([
        fetch(
          `/api/instadm/integrations/buffer/channels?workspaceId=${encodeURIComponent(activeWsId)}`,
          { cache: "no-store", signal: controller.signal }
        ),
        fetch(
          `/api/instadm/integrations/buffer/posts?workspaceId=${encodeURIComponent(activeWsId)}&view=${view}`,
          { cache: "no-store", signal: controller.signal }
        ),
      ]);

      if (controller.signal.aborted) return;

      const chBody = (await chRes.json().catch(() => ({}))) as {
        channels?: BufferChannelDto[];
      };
      const postBody = (await postsRes.json().catch(() => ({}))) as {
        posts?: BufferPostDto[];
      };

      if (chRes.ok && Array.isArray(chBody.channels)) {
        setBufferChannels(chBody.channels);
      }
      if (!postsRes.ok || !Array.isArray(postBody.posts)) {
        const parsed = extractApiError(postBody, messages.errors.generic);
        setBufferError(
          (parsed.code && messages.errors.codes[parsed.code]) || parsed.text
        );
        return;
      }
      setBufferPosts(postBody.posts);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setBufferError(messages.errors.network);
    } finally {
      if (!controller.signal.aborted) {
        setLoadingBuffer(false);
      }
    }
  }

  if (!activeWs) {
    return (
      <div className="space-y-6">
        <InstadmPageHeader
          title={messages.content.pageTitle}
          subtitle={messages.content.pageSubtitle}
        />
        <InstadmEmptyState
          icon={<LayoutGrid className="h-6 w-6 text-[#6b606e]" />}
          title={messages.shell.workspaceSelectionRequiredTitle}
          description={messages.shell.workspaceSelectionRequiredBody}
          action={
            <Link
              href="/dashboard/automation/workspaces"
              className="inline-flex min-h-9 items-center rounded-xl bg-[#211b29] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
            >
              {messages.shell.goToWorkspaces}
            </Link>
          }
        />
      </div>
    );
  }

  return (
    <div className="space-y-6" data-hydrated={hydrated ? "true" : "false"}>
      <InstadmPageHeader
        title={messages.content.pageTitle}
        subtitle={messages.content.pageSubtitle}
        actions={
          canWriteAutomations ? (
            <Link
              href="/dashboard/automation/automations/new"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e1592d] transition-colors"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {messages.overview.newAutomation}
            </Link>
          ) : null
        }
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      {/* Source Tabs + Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-3">
        <div
          role="tablist"
          aria-label={messages.content.pageTitle}
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            role="tab"
            id="content-tab-instagram"
            aria-selected={activeTab === "instagram"}
            data-testid="content-tab-instagram"
            onClick={() => setActiveTab("instagram")}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              activeTab === "instagram"
                ? "bg-[#211b29] text-white"
                : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
            }`}
          >
            <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {messages.content.tabIgMedia}
          </button>

          <button
            type="button"
            role="tab"
            id="content-tab-buffer"
            aria-selected={activeTab === "buffer"}
            data-testid="content-tab-buffer"
            onClick={() => setActiveTab("buffer")}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
              activeTab === "buffer"
                ? "bg-[#211b29] text-white"
                : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
            {messages.content.tabBufferPosts}
          </button>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5e5466]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            data-testid="content-search-input"
            aria-label={
              activeTab === "instagram"
                ? messages.content.searchMediaPlaceholder
                : messages.content.searchBufferPlaceholder
            }
            placeholder={
              activeTab === "instagram"
                ? messages.content.searchMediaPlaceholder
                : messages.content.searchBufferPlaceholder
            }
            className="min-h-9 w-full rounded-xl border border-[#d6ccbe] bg-white pl-9 pr-3 text-xs text-[#211b29] placeholder:text-[#5e5466] focus:border-[#211b29] focus:outline-none"
          />
        </div>
      </div>

      {/* Tab 1: Instagram Posts & Reels */}
      {activeTab === "instagram" && (
        <section
          role="tabpanel"
          aria-labelledby="content-tab-instagram"
          className="space-y-4"
        >
          {accounts.length === 0 ? (
            <InstadmEmptyState
              icon={<ImageIcon className="h-6 w-6 text-[#6b606e]" />}
              title={messages.content.noAccountsTitle}
              description={messages.content.noAccountsBody}
              action={
                <Link
                  href="/dashboard/automation/accounts"
                  className="inline-flex min-h-9 items-center rounded-xl bg-[#211b29] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
                >
                  {messages.content.goToAccounts}
                </Link>
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="content-account-select"
                    className="text-xs font-bold text-[#4f445c]"
                  >
                    {messages.content.accountSelectLabel}
                  </label>
                  <select
                    id="content-account-select"
                    disabled={!hydrated || loadingMedia}
                    value={selectedAccountId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedAccountId(nextId);
                      setMedia([]);
                      void loadAccountMedia(nextId);
                    }}
                    className="min-h-9 rounded-xl border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-semibold text-[#211b29] focus:border-[#211b29] focus:outline-none disabled:opacity-60"
                  >
                    {accounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        @{acc.username} ({acc.providerMode})
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  disabled={!hydrated || loadingMedia || !selectedAccountId}
                  onClick={() => void loadAccountMedia(selectedAccountId)}
                  data-testid="content-refresh-media-btn"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loadingMedia ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  {messages.content.refreshMedia}
                </button>
              </div>

              {selectedAccount && isInstagramAccountNeedsReauth(selectedAccount) && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#efb4ae] bg-[#fce8df] p-4 text-xs text-[#7f1d1d]"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <p className="font-semibold">
                      {t(messages.content.reauthBody, {
                        username: selectedAccount.username,
                      })}
                    </p>
                  </div>
                  <Link
                    href="/dashboard/automation/accounts"
                    className="inline-flex min-h-8 items-center rounded-lg border border-[#d6958e] bg-white px-3 py-1 text-xs font-bold text-[#7f1d1d] hover:bg-[#fff8f5]"
                  >
                    {messages.content.manageAccount}
                  </Link>
                </div>
              )}

              {mediaError && (
                <div
                  role="alert"
                  className="rounded-2xl border border-[#efb4ae] bg-[#fce8df] p-4 text-xs font-semibold text-[#7f1d1d]"
                >
                  {mediaError}
                </div>
              )}

              {loadingMedia && media.length === 0 ? (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {[0, 1, 2].map((idx) => (
                    <div
                      key={idx}
                      aria-hidden="true"
                      className="h-64 animate-pulse rounded-2xl border border-[#e5dcd1] bg-[#f7f0e6]"
                    />
                  ))}
                </div>
              ) : media.length === 0 ? (
                <InstadmEmptyState
                  icon={<Film className="h-6 w-6 text-[#6b606e]" />}
                  title={t(messages.content.mediaEmptyTitle, {
                    username: selectedAccount?.username || "account",
                  })}
                  description={messages.content.mediaEmptyBody}
                  action={
                    <Link
                      href="/dashboard/automation/accounts"
                      className="inline-flex min-h-9 items-center rounded-xl bg-[#211b29] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
                    >
                      {messages.content.goToAccounts}
                    </Link>
                  }
                />
              ) : filteredMedia.length === 0 ? (
                <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center text-xs text-[#615767]">
                  {messages.content.mediaNoMatch}
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredMedia.map((item) => {
                    const thumb = isSafeMediaThumbnailUrl(item.thumbnailUrl)
                      ? item.thumbnailUrl
                      : isSafeMediaThumbnailUrl(item.mediaUrl)
                        ? item.mediaUrl
                        : null;
                    const permalink = isSafeHttpUrl(item.permalink)
                      ? item.permalink
                      : null;
                    const matchSummary = findLinkedAutomationsForMedia(
                      item.id,
                      selectedAccountId,
                      automations
                    );
                    const totalSpecific = matchSummary.specific.length;
                    const visibleSpecific = matchSummary.specific.slice(0, 3);
                    const overflowSpecific = Math.max(0, totalSpecific - 3);
                    const createHref = buildAutomationFromMediaHref(
                      selectedAccountId,
                      item.id
                    );

                    return (
                      <article
                        key={item.id}
                        data-testid="content-media-card"
                        data-media-id={item.id}
                        className="flex flex-col justify-between overflow-hidden rounded-2xl border border-[#e5dcd1] bg-[#fffdf8]"
                      >
                        <div>
                          <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-[#efe7dc] bg-gradient-to-br from-[#211b29] via-[#3a2d49] to-[#563e37]">
                            {thumb ? (
                              <Image
                                src={thumb}
                                alt={item.caption || item.mediaType}
                                fill
                                unoptimized
                                sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                                className="object-cover"
                              />
                            ) : (
                              <div className="flex h-full items-center justify-center text-white/75">
                                {item.mediaType === "REEL" ||
                                item.mediaType === "VIDEO" ? (
                                  <Film className="h-8 w-8" aria-hidden="true" />
                                ) : (
                                  <ImageIcon className="h-8 w-8" aria-hidden="true" />
                                )}
                              </div>
                            )}
                            <div className="absolute left-3 top-3">
                              <InstadmStatusPill tone="neutral">
                                {item.mediaType}
                              </InstadmStatusPill>
                            </div>
                          </div>

                          <div className="space-y-2.5 p-4">
                            <div className="flex items-center justify-between gap-2 text-[11px] text-[#6b606e]">
                              <span className="tabular-nums">
                                {formatUtcShortDate(item.publishedAt, locale)}
                              </span>
                              {permalink && (
                                <a
                                  href={permalink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-bold text-[#211b29] hover:text-[#d44d22] hover:underline"
                                >
                                  {messages.content.viewOnInstagram}
                                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                                </a>
                              )}
                            </div>

                            <p className="line-clamp-3 text-xs leading-relaxed text-[#211b29]">
                              {item.caption || messages.content.noCaption}
                            </p>

                            <div className="space-y-1.5 border-t border-[#f0e9df] pt-2.5">
                              <p className="text-[10px] font-bold uppercase tracking-wide text-[#6b606e]">
                                {messages.content.linkedRulesLabel}
                              </p>

                              {totalSpecific === 0 && matchSummary.catchAll.length === 0 ? (
                                <p className="text-[11px] text-[#5e5466]">
                                  {messages.content.noLinkedRules}
                                </p>
                              ) : (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {visibleSpecific.map((rule) => (
                                    <Link
                                      key={rule.id}
                                      href={`/dashboard/automation/automations/${encodeURIComponent(rule.id)}`}
                                      className="inline-flex items-center gap-1 rounded-full border border-[#dcd2c5] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#211b29] hover:border-[#211b29]"
                                    >
                                      <InstadmStatusPill
                                        tone={automationStatusTone(rule.status)}
                                      >
                                        {rule.status}
                                      </InstadmStatusPill>
                                      <span className="max-w-28 truncate">
                                        {rule.name}
                                      </span>
                                    </Link>
                                  ))}
                                  {overflowSpecific > 0 && (
                                    <span className="text-[11px] font-semibold text-[#6b606e]">
                                      +{overflowSpecific}
                                    </span>
                                  )}
                                  {matchSummary.catchAll.length > 0 && (
                                    <InstadmStatusPill tone="info">
                                      {t(messages.content.anyPostRuleTag, {
                                        count: matchSummary.catchAll.length,
                                      })}
                                    </InstadmStatusPill>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>

                        {canWriteAutomations && (
                          <div className="border-t border-[#f0e9df] bg-[#faf4ec] px-4 py-3">
                            <Link
                              href={createHref}
                              data-testid="content-create-automation-btn"
                              className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-xl bg-[#211b29] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040] transition-colors"
                            >
                              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                              {messages.content.createAutomation}
                            </Link>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Tab 2: Buffer Scheduled & Sent */}
      {activeTab === "buffer" && (
        <section
          role="tabpanel"
          aria-labelledby="content-tab-buffer"
          className="space-y-4"
        >
          {!initialBufferStatus.connected ? (
            <InstadmEmptyState
              icon={<Plug className="h-6 w-6 text-[#6b606e]" />}
              title={messages.content.bufferNotConnectedTitle}
              description={messages.content.bufferNotConnectedBody}
              action={
                <Link
                  href="/dashboard/automation/integrations"
                  className="inline-flex min-h-9 items-center rounded-xl bg-[#211b29] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
                >
                  {messages.content.connectBufferAction}
                </Link>
              }
            />
          ) : !initialBufferStatus.organizationId ? (
            <InstadmEmptyState
              icon={<Plug className="h-6 w-6 text-[#6b606e]" />}
              title={messages.content.bufferOrgRequiredTitle}
              description={messages.content.bufferOrgRequiredBody}
              action={
                <Link
                  href="/dashboard/automation/integrations"
                  className="inline-flex min-h-9 items-center rounded-xl bg-[#211b29] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
                >
                  {messages.content.selectOrgAction}
                </Link>
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!hydrated || loadingBuffer}
                    onClick={() => {
                      setBufferView("scheduled");
                      void loadBufferPosts("scheduled");
                    }}
                    data-testid="content-buffer-scheduled-btn"
                    className={`min-h-9 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                      bufferView === "scheduled"
                        ? "bg-[#211b29] text-white"
                        : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                    }`}
                  >
                    {messages.content.bufferViewScheduled}
                  </button>
                  <button
                    type="button"
                    disabled={!hydrated || loadingBuffer}
                    onClick={() => {
                      setBufferView("sent");
                      void loadBufferPosts("sent");
                    }}
                    data-testid="content-buffer-sent-btn"
                    className={`min-h-9 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                      bufferView === "sent"
                        ? "bg-[#211b29] text-white"
                        : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                    }`}
                  >
                    {messages.content.bufferViewSent}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!hydrated || loadingBuffer}
                  onClick={() => void loadBufferPosts(bufferView)}
                  data-testid="content-buffer-sync-btn"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loadingBuffer ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                  {messages.content.bufferSyncButton}
                </button>
              </div>

              {bufferChannels.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {bufferChannels.map((ch) => (
                    <div
                      key={ch.id}
                      className="inline-flex items-center gap-2 rounded-xl border border-[#e5dcd1] bg-[#fffdf8] px-3 py-1.5 text-xs"
                    >
                      <span className="font-bold text-[#211b29]">{ch.name}</span>
                      {ch.linkedChannelId ? (
                        <InstadmStatusPill tone="success">
                          {messages.content.bufferLinkedChannel}
                        </InstadmStatusPill>
                      ) : (
                        <Link
                          href="/dashboard/automation/accounts"
                          className="text-[11px] font-bold text-[#d44d22] hover:underline"
                        >
                          {messages.content.bufferConnectChannel}
                        </Link>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {bufferError && (
                <div
                  role="alert"
                  className="rounded-2xl border border-[#efb4ae] bg-[#fce8df] p-4 text-xs font-semibold text-[#7f1d1d]"
                >
                  {bufferError}
                </div>
              )}

              {loadingBuffer && bufferPosts.length === 0 ? (
                <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center text-xs text-[#615767]">
                  {messages.content.loadingBuffer}
                </div>
              ) : bufferPosts.length === 0 ? (
                <InstadmEmptyState
                  icon={<CalendarClock className="h-6 w-6 text-[#6b606e]" />}
                  title={
                    bufferView === "scheduled"
                      ? messages.content.bufferEmptyScheduled
                      : messages.content.bufferEmptySent
                  }
                  description={messages.content.bufferEmptyBody}
                />
              ) : filteredBufferPosts.length === 0 ? (
                <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center text-xs text-[#615767]">
                  {messages.content.bufferNoMatch}
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredBufferPosts.map((post) => {
                    const matchedChannel = channelsByBufferId.get(post.channelId);
                    const armHref = buildAutomationFromBufferPostHref(
                      post.id,
                      matchedChannel?.linkedChannelId
                    );
                    const externalHref = isSafeHttpUrl(post.externalLink)
                      ? post.externalLink
                      : null;

                    return (
                      <article
                        key={post.id}
                        data-testid="content-buffer-post-row"
                        className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <InstadmStatusPill
                              tone={
                                post.status === "sent" ? "success" : "info"
                              }
                            >
                              {post.status}
                            </InstadmStatusPill>
                            {matchedChannel && (
                              <span className="font-bold text-[#211b29]">
                                {matchedChannel.name}
                              </span>
                            )}
                            <span className="text-[11px] text-[#6b606e] tabular-nums">
                              {post.sentAt
                                ? t(messages.content.bufferSentAt, {
                                    date: formatUtcDateTime(post.sentAt, locale),
                                  })
                                : post.dueAt
                                  ? t(messages.content.bufferScheduledAt, {
                                      date: formatUtcDateTime(post.dueAt, locale),
                                    })
                                  : messages.content.bufferUnscheduled}
                            </span>
                            {post.automationIds.length > 0 && (
                              <InstadmStatusPill tone="success">
                                {t(messages.content.bufferArmedCount, {
                                  count: post.automationIds.length,
                                })}
                              </InstadmStatusPill>
                            )}
                            {externalHref && (
                              <a
                                href={externalHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-bold text-[#211b29] hover:text-[#d44d22] hover:underline"
                              >
                                {messages.content.viewOnInstagram}
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            )}
                          </div>
                          <p className="text-[#211b29] leading-relaxed">
                            {post.text || messages.content.noCaption}
                          </p>
                        </div>

                        {canWriteAutomations && (
                          <Link
                            href={armHref}
                            data-testid="content-buffer-arm-btn"
                            className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#211b29] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040]"
                          >
                            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
                            {messages.content.bufferArmAction}
                          </Link>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
