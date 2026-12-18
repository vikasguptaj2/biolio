"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type {
  ContactDto,
  CursorPageDto,
  DeliveryDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmMessages } from "@/lib/instadm/i18n";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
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
} from "@/components/instadm/ui-helpers";
import { ExternalLink, History, RefreshCw, Search, Users, X } from "lucide-react";

function FollowerBadge({
  isFollower,
  labels,
}: {
  isFollower: boolean | null;
  labels: InstadmMessages["contacts"];
}) {
  if (isFollower === true) {
    return (
      <span className="inline-flex items-center rounded-full border border-[#b5dfd2] bg-[#e9f7f2] px-2.5 py-0.5 text-[11px] font-bold text-[#175948]">
        {labels.followingBadge || "Following"}
      </span>
    );
  }
  if (isFollower === false) {
    return (
      <span className="inline-flex items-center rounded-full border border-[#e3c78d] bg-[#fdf4df] px-2.5 py-0.5 text-[11px] font-bold text-[#7a4b09]">
        {labels.notFollowingBadge || "Not following"}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-[#dcd2c5] bg-[#f4efe7] px-2.5 py-0.5 text-[11px] font-bold text-[#5b506b]">
      {labels.unknownFollowBadge || "Unknown"}
    </span>
  );
}

function deliveryStatusTone(status: DeliveryDto["status"]) {
  if (status === "SENT") return "success" as const;
  if (status === "FAILED") return "danger" as const;
  if (status === "AWAITING_TAP" || status === "AWAITING_FOLLOW") {
    return "warn" as const;
  }
  return "neutral" as const;
}

export function ContactsClient({
  snapshot,
  initialPage,
  accounts,
}: {
  snapshot: InstadmAccessSnapshot;
  initialPage: CursorPageDto<ContactDto>;
  accounts: InstagramAccountDto[];
}) {
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;

  const [items, setItems] = useState<ContactDto[]>(initialPage.items);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialPage.nextCursor
  );
  const [hasMore, setHasMore] = useState<boolean>(initialPage.hasMore);
  const [channelId, setChannelId] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const [selectedContact, setSelectedContact] = useState<ContactDto | null>(null);
  const [historyItems, setHistoryItems] = useState<DeliveryDto[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const timerRef = useRef<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const historyControllerRef = useRef<AbortController | null>(null);
  const closeDrawerRef = useRef<HTMLButtonElement | null>(null);
  const requestSeqRef = useRef<number>(0);
  const activeWsId = activeWs?.id ?? null;

  async function fetchContacts(opts: {
    targetChannelId: string;
    targetSearch: string;
    cursor?: string | null;
    append: boolean;
    signal?: AbortSignal;
  }) {
    if (!activeWsId) return;
    const seq = ++requestSeqRef.current;
    if (opts.append) {
      setLoadingMore(true);
    } else {
      setLoading(true);
    }
    setErrorText(null);

    try {
      const qs = new URLSearchParams({
        workspaceId: activeWsId,
        limit: "25",
      });
      if (opts.targetChannelId) {
        qs.set("channelId", opts.targetChannelId);
      }
      if (opts.targetSearch.trim()) {
        qs.set("search", opts.targetSearch.trim());
      }
      if (opts.cursor) {
        qs.set("cursor", opts.cursor);
      }

      const res = await fetch(`/api/instadm/contacts?${qs.toString()}`, {
        signal: opts.signal,
      });
      const body = (await res.json()) as Partial<CursorPageDto<ContactDto>>;
      if (seq !== requestSeqRef.current) return;

      if (!res.ok || !Array.isArray(body.items)) {
        setErrorText(extractApiError(body, "Failed to load contacts.").text);
        return;
      }

      if (opts.append) {
        setItems((prev) => {
          const seen = new Set(prev.map((c) => c.id));
          const merged = [...prev];
          for (const item of body.items!) {
            if (!seen.has(item.id)) {
              merged.push(item);
            }
          }
          return merged;
        });
      } else {
        setItems(body.items);
      }
      setNextCursor(body.nextCursor ?? null);
      setHasMore(Boolean(body.hasMore));
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return;
      }
      if (seq === requestSeqRef.current) {
        setErrorText("Network error while loading contacts.");
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      controllerRef.current?.abort();
      historyControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!selectedContact) return;
    closeDrawerRef.current?.focus();
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        historyControllerRef.current?.abort();
        setSelectedContact(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedContact]);

  async function openContactHistory(contact: ContactDto) {
    if (!activeWsId) return;
    historyControllerRef.current?.abort();
    const controller = new AbortController();
    historyControllerRef.current = controller;

    setSelectedContact(contact);
    setHistoryItems([]);
    setHistoryError(null);
    setLoadingHistory(true);

    try {
      const qs = new URLSearchParams({
        workspaceId: activeWsId,
        contactId: contact.id,
        limit: "15",
      });
      const res = await fetch(`/api/instadm/activity?${qs.toString()}`, {
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => ({}))) as Partial<
        CursorPageDto<DeliveryDto>
      >;
      if (controller.signal.aborted) return;
      if (!res.ok || !Array.isArray(body.items)) {
        setHistoryError(
          extractApiError(body, messages.contacts.historyErrorFallback).text
        );
        return;
      }
      setHistoryItems(body.items);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      setHistoryError(messages.errors.network);
    } finally {
      if (!controller.signal.aborted) {
        setLoadingHistory(false);
      }
    }
  }

  function scheduleContactsFetch(nextChannelId: string, nextSearch: string, immediate: boolean) {
    if (!activeWsId) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    if (immediate) {
      void fetchContacts({
        targetChannelId: nextChannelId,
        targetSearch: nextSearch,
        append: false,
        signal: controller.signal,
      });
      return;
    }

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void fetchContacts({
        targetChannelId: nextChannelId,
        targetSearch: nextSearch,
        append: false,
        signal: controller.signal,
      });
    }, 220);
  }

  function handleSearchChange(nextSearch: string) {
    setSearchInput(nextSearch);
    scheduleContactsFetch(channelId, nextSearch, false);
  }

  function handleChannelChange(nextChannelId: string) {
    setChannelId(nextChannelId);
    scheduleContactsFetch(nextChannelId, searchInput, true);
  }

  if (!activeWs) {
    return (
      <div className="space-y-6">
        <InstadmPageHeader
          title={messages.contacts.pageTitle}
          subtitle={messages.contacts.pageSubtitle}
        />
        <InstadmEmptyState
          icon={<Users className="h-6 w-6 text-[#6b606e]" />}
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

  return (
    <div className="space-y-6" data-hydrated={hydrated ? "true" : "false"}>
      <InstadmPageHeader
        title={messages.contacts.pageTitle}
        subtitle={messages.contacts.pageSubtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {items.length > 0 && (
              <InstadmStatusPill tone="neutral" testId="contacts-loaded-count">
                {t(messages.contacts.loadedCountLabel, {
                  count: hasMore ? `${items.length}+` : String(items.length),
                })}
              </InstadmStatusPill>
            )}
            <button
              type="button"
              disabled={!hydrated || loading}
              onClick={() =>
                void fetchContacts({
                  targetChannelId: channelId,
                  targetSearch: searchInput,
                  append: false,
                })
              }
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {messages.common.refresh}
            </button>
          </div>
        }
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      <div className="grid gap-3 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label
            htmlFor="contacts-search-input"
            className="block text-[11px] font-bold uppercase text-[#5a5064]"
          >
            {messages.contacts.searchLabel}
          </label>
          <div className="relative mt-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#5e5466]"
              aria-hidden="true"
            />
            <input
              id="contacts-search-input"
              data-testid="contacts-search-input"
              type="text"
              value={searchInput}
              disabled={!hydrated}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder={messages.contacts.searchPlaceholder}
              className="min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white pl-9 pr-3 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="contacts-channel-filter"
            className="block text-[11px] font-bold uppercase text-[#5a5064]"
          >
            {messages.contacts.accountFilterLabel}
          </label>
          <select
            id="contacts-channel-filter"
            data-testid="contacts-channel-filter"
            value={channelId}
            disabled={!hydrated}
            onChange={(e) => handleChannelChange(e.target.value)}
            className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none"
          >
            <option value="">{messages.contacts.allAccountsOption}</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                @{acc.username.replace(/^@+/, "") || acc.id.slice(0, 8)} ({acc.providerMode})
              </option>
            ))}
          </select>
        </div>
      </div>

      {errorText && (
        <div
          role="alert"
          className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-900"
        >
          {errorText}
        </div>
      )}

      {accounts.length === 0 ? (
        <InstadmEmptyState
          icon={<Users className="h-6 w-6 text-[#d44d22]" />}
          title={messages.contacts.connectFirstTitle}
          description={messages.contacts.connectFirstBody}
          action={
            <Link
              href="/dashboard/automation/accounts"
              className="inline-flex min-h-10 items-center rounded-xl bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
            >
              {messages.contacts.goToAccounts}
            </Link>
          }
        />
      ) : items.length === 0 ? (
        <InstadmEmptyState
          icon={<Users className="h-6 w-6 text-[#6b606e]" />}
          title={
            loading
              ? messages.contacts.loadingText
              : messages.contacts.emptyFilteredTitle
          }
          description={messages.contacts.emptyFilteredBody}
        />
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-2xl border border-[#e5dcd1] bg-[#fffdf8]">
            <table className="min-w-full divide-y divide-[#efe7dc] text-left text-xs">
              <thead className="bg-[#f7f1e8] text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                <tr>
                  <th className="px-4 py-3">{messages.contacts.colContact}</th>
                  <th className="px-4 py-3">{messages.contacts.colChannel}</th>
                  <th className="px-4 py-3">{messages.contacts.colFollowState}</th>
                  <th className="px-4 py-3">{messages.contacts.colInteractions}</th>
                  <th className="px-4 py-3">{messages.contacts.colFirstSeen}</th>
                  <th className="px-4 py-3">{messages.contacts.colLastActivity}</th>
                  <th className="px-4 py-3 text-right">{messages.contacts.colHistory}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#efe7dc] bg-[#fffdf8]">
                {items.map((contact) => (
                  <tr
                    key={contact.id}
                    data-testid="contact-row"
                    className="hover:bg-[#fbf6ee]/70 transition-colors"
                  >
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={!hydrated}
                        onClick={() => void openContactHistory(contact)}
                        className="text-left font-bold text-[#211b29] hover:text-[#d44d22] hover:underline cursor-pointer"
                      >
                        {contact.username ? `@${contact.username}` : contact.externalId}
                      </button>
                      {contact.displayName && (
                        <div className="text-[11px] text-[#6b606e]">
                          {contact.displayName}
                        </div>
                      )}
                      <div className="font-mono text-[10px] text-[#5e5466]">
                        ID: {contact.externalId}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#211b29]">
                        {contact.channelUsername
                          ? `@${contact.channelUsername}`
                          : contact.channelId.slice(0, 8)}
                      </div>
                      <span className="mt-0.5 inline-block rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#5a5064]">
                        {contact.providerMode}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <FollowerBadge
                        isFollower={contact.isFollower}
                        labels={messages.contacts}
                      />
                    </td>
                    <td className="px-4 py-3 font-extrabold text-[#211b29] tabular-nums">
                      {contact.interactions}
                    </td>
                    <td className="px-4 py-3 text-[11px] text-[#5a5064] tabular-nums">
                      {formatUtcDateTime(contact.firstSeenAt, locale)}
                    </td>
                    <td className="px-4 py-3 text-[11px] text-[#5a5064] tabular-nums">
                      {formatUtcDateTime(contact.lastInteractionAt, locale)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        disabled={!hydrated}
                        data-testid="contact-history-btn"
                        onClick={() => void openContactHistory(contact)}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#dfd5c7] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                      >
                        <History className="h-3 w-3" aria-hidden="true" />
                        {messages.contacts.viewHistoryButton}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {hasMore && nextCursor && (
            <div className="flex justify-center">
              <button
                type="button"
                data-testid="contacts-load-more"
                disabled={!hydrated || loadingMore}
                onClick={() =>
                  void fetchContacts({
                    targetChannelId: channelId,
                    targetSearch: searchInput,
                    cursor: nextCursor,
                    append: true,
                  })
                }
                className="inline-flex min-h-10 items-center rounded-xl border border-[#dfd5c7] bg-[#fffdf8] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
              >
                {loadingMore
                  ? messages.common.loading
                  : messages.contacts.loadMore}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Slide-over Contact Delivery History Drawer */}
      {selectedContact && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#211b29]/40 backdrop-blur-[1px]"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              historyControllerRef.current?.abort();
              setSelectedContact(null);
            }
          }}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label={messages.contacts.historyDrawerTitle}
            data-testid="contact-history-drawer"
            className="flex h-full w-full max-w-md flex-col border-l border-[#e5dcd1] bg-[#fffdf8] p-6 shadow-xl overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#efe7dc] pb-4">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#6b606e]">
                  {messages.contacts.historyDrawerTitle}
                </p>
                <h2 className="mt-1 font-editorial text-xl font-bold text-[#211b29] truncate">
                  {selectedContact.username
                    ? `@${selectedContact.username}`
                    : selectedContact.externalId}
                </h2>
                {selectedContact.displayName && (
                  <p className="text-xs text-[#615767]">
                    {selectedContact.displayName}
                  </p>
                )}
              </div>
              <button
                ref={closeDrawerRef}
                type="button"
                onClick={() => {
                  historyControllerRef.current?.abort();
                  setSelectedContact(null);
                }}
                aria-label={messages.common.close}
                data-testid="contact-history-close"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-[#efe7dc] bg-[#fbf6ee] p-3.5 text-xs">
              <div>
                <p className="text-[10px] font-bold uppercase text-[#6b606e]">
                  {messages.contacts.historyChannelLabel}
                </p>
                <p className="mt-0.5 font-bold text-[#211b29]">
                  {selectedContact.channelUsername
                    ? `@${selectedContact.channelUsername}`
                    : selectedContact.channelId.slice(0, 8)}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase text-[#6b606e]">
                  {messages.contacts.historyInteractionsLabel}
                </p>
                <p className="mt-0.5 font-extrabold text-[#211b29] tabular-nums">
                  {selectedContact.interactions}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase text-[#6b606e]">
                  {messages.contacts.colFollowState}
                </p>
                <div className="mt-1">
                  <FollowerBadge
                    isFollower={selectedContact.isFollower}
                    labels={messages.contacts}
                  />
                </div>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase text-[#6b606e]">
                  {messages.contacts.colLastActivity}
                </p>
                <p className="mt-1 text-[11px] text-[#3a3040] tabular-nums">
                  {formatUtcDateTime(selectedContact.lastInteractionAt, locale)}
                </p>
              </div>
            </div>

            <div className="mt-5 flex-1 space-y-2.5">
              {loadingHistory ? (
                <p className="py-6 text-center text-xs text-[#615767]">
                  {messages.contacts.historyLoading}
                </p>
              ) : historyError ? (
                <div
                  role="alert"
                  className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-900"
                >
                  {historyError}
                </div>
              ) : historyItems.length === 0 ? (
                <p className="rounded-xl border border-[#efe7dc] bg-white p-6 text-center text-xs text-[#615767]">
                  {messages.contacts.historyEmpty}
                </p>
              ) : (
                historyItems.map((delivery) => (
                  <div
                    key={delivery.id}
                    data-testid="contact-history-item"
                    className="rounded-xl border border-[#e5dcd1] bg-white p-3.5 text-xs space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-[#211b29]">
                        {delivery.automationName}
                      </span>
                      <InstadmStatusPill
                        tone={deliveryStatusTone(delivery.status)}
                      >
                        {delivery.status}
                      </InstadmStatusPill>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#6b606e]">
                      <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#4f445c]">
                        {delivery.triggerKind}
                      </span>
                      {delivery.matchedKeyword && (
                        <span>
                          {messages.activity.keywordPrefix}{" "}
                          <strong>{delivery.matchedKeyword}</strong>
                        </span>
                      )}
                      <span className="ml-auto tabular-nums">
                        {formatUtcDateTime(delivery.createdAt, locale)}
                      </span>
                    </div>
                    {delivery.errorMessage && (
                      <p className="text-[11px] text-rose-800">
                        {delivery.errorMessage}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="mt-5 border-t border-[#efe7dc] pt-4">
              <Link
                href={`/dashboard/automation/activity?contactId=${encodeURIComponent(selectedContact.id)}`}
                data-testid="contact-history-activity-link"
                className="inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040]"
              >
                {messages.contacts.viewAllInActivity}
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
