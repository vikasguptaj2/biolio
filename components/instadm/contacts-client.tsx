"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { RefreshCw, Search, Users } from "lucide-react";
import type {
  ContactDto,
  CursorPageDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import {
  extractApiError,
  formatUtcDateTime,
} from "@/components/instadm/ui-helpers";

function FollowerBadge({ isFollower }: { isFollower: boolean | null }) {
  if (isFollower === true) {
    return (
      <span className="inline-flex items-center rounded-full border border-[#b5dfd2] bg-[#e9f7f2] px-2.5 py-0.5 text-[11px] font-bold text-[#175948]">
        Following
      </span>
    );
  }
  if (isFollower === false) {
    return (
      <span className="inline-flex items-center rounded-full border border-[#e3c78d] bg-[#fdf4df] px-2.5 py-0.5 text-[11px] font-bold text-[#7a4b09]">
        Not following
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-[#dcd2c5] bg-[#f4efe7] px-2.5 py-0.5 text-[11px] font-bold text-[#5b506b]">
      Unknown
    </span>
  );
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

  const timerRef = useRef<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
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
    };
  }, []);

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
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6">
        <h1 className="font-editorial text-2xl font-bold text-[#211b29]">
          Select an InstaDM workspace
        </h1>
        <p className="mt-1 text-xs text-[#6b606e]">
          Choose or create an active workspace before viewing captured Instagram contacts.
        </p>
        <Link
          href="/dashboard/automation/workspaces"
          className="mt-4 inline-flex min-h-10 items-center rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white"
        >
          Go to Workspaces
        </Link>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-editorial text-3xl font-bold text-[#211b29]">
            Contacts ({snapshot.mode})
          </h1>
          <p className="mt-1 text-xs text-[#6b606e]">
            Audience members captured from comments, DMs, story replies, and interactive postback taps.
          </p>
        </div>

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
          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#dfd5c7] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            aria-hidden="true"
          />
          Refresh
        </button>
      </header>

      <div className="grid gap-3 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label
            htmlFor="contacts-search-input"
            className="block text-[11px] font-bold uppercase text-[#5a5064]"
          >
            Search by @username, name, or external ID
          </label>
          <div className="relative mt-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#877c8f]"
              aria-hidden="true"
            />
            <input
              id="contacts-search-input"
              data-testid="contacts-search-input"
              type="text"
              value={searchInput}
              disabled={!hydrated}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="@alice, Alice, or user ID..."
              className="min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white pl-9 pr-3 text-xs text-[#211b29]"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="contacts-channel-filter"
            className="block text-[11px] font-bold uppercase text-[#5a5064]"
          >
            Instagram account
          </label>
          <select
            id="contacts-channel-filter"
            data-testid="contacts-channel-filter"
            value={channelId}
            disabled={!hydrated}
            onChange={(e) => handleChannelChange(e.target.value)}
            className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
          >
            <option value="">All connected accounts</option>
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
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center space-y-3">
          <Users className="mx-auto h-7 w-7 text-[#d44d22]" aria-hidden="true" />
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">
            Connect an Instagram account first
          </h2>
          <p className="mx-auto max-w-md text-xs text-[#6b606e]">
            Contacts appear automatically as fans comment or message your workspace channels.
          </p>
          <Link
            href="/dashboard/automation/accounts"
            className="inline-flex min-h-10 items-center rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
          >
            Go to Instagram accounts
          </Link>
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center space-y-2">
          <p className="text-sm font-bold text-[#211b29]">
            {loading ? "Loading contacts..." : "No contacts match the current filters"}
          </p>
          <p className="text-xs text-[#6b606e]">
            In Sandbox mode, simulate a comment or DM under Instagram accounts and run the worker queue to populate contacts.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-2xl border border-[#e5dcd1] bg-[#fffdf8]">
            <table className="min-w-full divide-y divide-[#efe7dc] text-left text-xs">
              <thead className="bg-[#f7f1e8] text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                <tr>
                  <th className="px-4 py-3">Contact</th>
                  <th className="px-4 py-3">Channel</th>
                  <th className="px-4 py-3">Follow state</th>
                  <th className="px-4 py-3">Interactions</th>
                  <th className="px-4 py-3">First seen</th>
                  <th className="px-4 py-3">Last activity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#efe7dc] bg-[#fffdf8]">
                {items.map((contact) => (
                  <tr key={contact.id} data-testid="contact-row">
                    <td className="px-4 py-3">
                      <div className="font-bold text-[#211b29]">
                        {contact.username ? `@${contact.username}` : contact.externalId}
                      </div>
                      {contact.displayName && (
                        <div className="text-[11px] text-[#6b606e]">
                          {contact.displayName}
                        </div>
                      )}
                      <div className="font-mono text-[10px] text-[#877c8f]">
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
                      <FollowerBadge isFollower={contact.isFollower} />
                    </td>
                    <td className="px-4 py-3 font-extrabold text-[#211b29]">
                      {contact.interactions}
                    </td>
                    <td className="px-4 py-3 text-[11px] text-[#5a5064]">
                      {formatUtcDateTime(contact.firstSeenAt)}
                    </td>
                    <td className="px-4 py-3 text-[11px] text-[#5a5064]">
                      {formatUtcDateTime(contact.lastInteractionAt)}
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
                className="inline-flex min-h-10 items-center rounded-lg border border-[#dfd5c7] bg-[#fffdf8] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60"
              >
                {loadingMore ? "Loading..." : "Load more contacts"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
