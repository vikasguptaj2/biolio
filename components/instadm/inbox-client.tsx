"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  AtSign,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import {
  filterInboxConversations,
  INBOX_REPLY_TEXT_MAX,
  sortMessagesOldestFirst,
} from "@/lib/server/instadm/inbox/core";
import type {
  InstagramConversationMessage,
  InstagramConversationSummary,
} from "@/lib/server/instadm/providers/types";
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

export function InstadmInboxClient({
  snapshot,
  initialAccounts,
  initialAccountId,
  initialConversations,
}: {
  snapshot: InstadmAccessSnapshot;
  initialAccounts: InstagramAccountDto[];
  initialAccountId: string | null;
  initialConversations: InstagramConversationSummary[];
}) {
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;
  const activeWsId = activeWs?.id ?? null;

  const canReply = Boolean(activeWs?.permissions.includes("inbox.reply"));
  const isSandbox = snapshot.mode === "SANDBOX";

  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    initialAccountId ?? initialAccounts[0]?.id ?? ""
  );
  const selectedAccount = useMemo(
    () => initialAccounts.find((a) => a.id === selectedAccountId) ?? null,
    [initialAccounts, selectedAccountId]
  );

  const [conversations, setConversations] = useState<InstagramConversationSummary[]>(
    initialConversations
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [activeConvId, setActiveConvId] = useState<string | null>(
    initialConversations[0]?.id ?? null
  );
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  const [threadMessages, setThreadMessages] = useState<InstagramConversationMessage[]>([]);
  const [nextConvCursor, setNextConvCursor] = useState<string | null>(null);
  const [hasMoreConvs, setHasMoreConvs] = useState(false);
  const [loadingMoreConvs, setLoadingMoreConvs] = useState(false);
  const [nextMsgCursor, setNextMsgCursor] = useState<string | null>(null);
  const [hasMoreMsgs, setHasMoreMsgs] = useState(false);
  const [loadingOlderMsgs, setLoadingOlderMsgs] = useState(false);
  const [loadingConvs, setLoadingConvs] = useState(false);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [convError, setConvError] = useState<{ code: string | null; text: string } | null>(null);
  const [msgError, setMsgError] = useState<{ code: string | null; text: string } | null>(null);

  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<{ code: string | null; text: string } | null>(null);

  const convAbortRef = useRef<AbortController | null>(null);
  const msgAbortRef = useRef<AbortController | null>(null);
  const msgScrollRef = useRef<HTMLDivElement | null>(null);
  const threadListEndRef = useRef<HTMLDivElement | null>(null);
  const activeAccountIdRef = useRef<string>(initialAccountId ?? initialAccounts[0]?.id ?? "");
  const activeConvIdRef = useRef<string | null>(initialConversations[0]?.id ?? null);
  const sendingRef = useRef(false);
  const draftKeyRef = useRef<{ convId: string; text: string; key: string } | null>(null);

  useEffect(() => {
    activeAccountIdRef.current = selectedAccountId;
  }, [selectedAccountId]);

  useEffect(() => {
    activeConvIdRef.current = activeConvId;
  }, [activeConvId]);

  function getOrCreateDraftKey(convId: string, trimmedText: string): string {
    if (
      draftKeyRef.current &&
      draftKeyRef.current.convId === convId &&
      draftKeyRef.current.text === trimmedText
    ) {
      return draftKeyRef.current.key;
    }
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `dm_${crypto.randomUUID()}`
        : `dm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    draftKeyRef.current = { convId, text: trimmedText, key: generated };
    return generated;
  }

  const visibleConversations = useMemo(
    () => filterInboxConversations(conversations, searchQuery),
    [conversations, searchQuery]
  );

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeConvId) ?? null,
    [conversations, activeConvId]
  );

  const fetchConversations = useCallback(
    async (accountId: string, cursor?: string | null) => {
      if (!activeWsId || !accountId) return;
      const isLoadMore = Boolean(cursor);
      if (!isLoadMore) {
        convAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!isLoadMore) {
        convAbortRef.current = controller;
        setLoadingConvs(true);
      } else {
        setLoadingMoreConvs(true);
      }
      setConvError(null);
      try {
        const qs = new URLSearchParams({ workspaceId: activeWsId, limit: "25" });
        if (cursor) qs.set("cursor", cursor);
        const res = await fetch(
          `/api/instagram/accounts/${encodeURIComponent(accountId)}/conversations?${qs.toString()}`,
          { signal: controller.signal, cache: "no-store" }
        );
        const body = (await res.json().catch(() => ({}))) as {
          conversations?: InstagramConversationSummary[];
          nextCursor?: string | null;
          hasMore?: boolean;
        };
        if (controller.signal.aborted || activeAccountIdRef.current !== accountId) return;
        if (!res.ok) {
          setConvError(extractApiError(body, messages.errors.generic));
          if (!isLoadMore) setConversations([]);
          return;
        }
        const items = Array.isArray(body.conversations) ? body.conversations : [];
        if (isLoadMore) {
          setConversations((prev) => {
            const seen = new Set(prev.map((c) => c.id));
            return [...prev, ...items.filter((c) => !seen.has(c.id))];
          });
        } else {
          setConversations(items);
          setActiveConvId((prev) =>
            prev && items.some((c) => c.id === prev) ? prev : items[0]?.id ?? null
          );
        }
        setNextConvCursor(typeof body.nextCursor === "string" ? body.nextCursor : null);
        setHasMoreConvs(Boolean(body.hasMore && body.nextCursor));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (activeAccountIdRef.current === accountId) {
          setConvError({ code: null, text: messages.errors.network });
        }
      } finally {
        if (!controller.signal.aborted) {
          if (isLoadMore) setLoadingMoreConvs(false);
          else setLoadingConvs(false);
        }
      }
    },
    [activeWsId, messages.errors.generic, messages.errors.network]
  );

  const fetchMessages = useCallback(
    async (accountId: string, conversationId: string, beforeCursor?: string | null) => {
      if (!activeWsId || !accountId || !conversationId) return;
      const isLoadOlder = Boolean(beforeCursor);
      if (!isLoadOlder) {
        msgAbortRef.current?.abort();
      }
      const controller = new AbortController();
      if (!isLoadOlder) {
        msgAbortRef.current = controller;
        setLoadingMsgs(true);
      } else {
        setLoadingOlderMsgs(true);
      }
      setMsgError(null);
      const scrollEl = msgScrollRef.current;
      const prevScrollHeight = isLoadOlder && scrollEl ? scrollEl.scrollHeight : 0;
      const prevScrollTop = isLoadOlder && scrollEl ? scrollEl.scrollTop : 0;
      try {
        const qs = new URLSearchParams({ workspaceId: activeWsId, limit: "50" });
        if (beforeCursor) qs.set("before", beforeCursor);
        const res = await fetch(
          `/api/instagram/accounts/${encodeURIComponent(accountId)}/conversations/${encodeURIComponent(conversationId)}/messages?${qs.toString()}`,
          { signal: controller.signal, cache: "no-store" }
        );
        const body = (await res.json().catch(() => ({}))) as {
          messages?: InstagramConversationMessage[];
          nextCursor?: string | null;
          hasMore?: boolean;
        };
        if (
          controller.signal.aborted ||
          activeAccountIdRef.current !== accountId ||
          activeConvIdRef.current !== conversationId
        ) {
          return;
        }
        if (!res.ok) {
          setMsgError(extractApiError(body, messages.errors.generic));
          if (!isLoadOlder) setThreadMessages([]);
          return;
        }
        const incoming = Array.isArray(body.messages) ? body.messages : [];
        if (isLoadOlder) {
          setThreadMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            return sortMessagesOldestFirst([
              ...incoming.filter((m) => !seen.has(m.id)),
              ...prev,
            ]);
          });
          if (scrollEl) {
            requestAnimationFrame(() => {
              const delta = scrollEl.scrollHeight - prevScrollHeight;
              if (delta > 0) scrollEl.scrollTop = prevScrollTop + delta;
            });
          }
        } else {
          setThreadMessages(sortMessagesOldestFirst(incoming));
        }
        setNextMsgCursor(typeof body.nextCursor === "string" ? body.nextCursor : null);
        setHasMoreMsgs(Boolean(body.hasMore && body.nextCursor));
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (
          activeAccountIdRef.current === accountId &&
          activeConvIdRef.current === conversationId
        ) {
          setMsgError({ code: null, text: messages.errors.network });
        }
      } finally {
        if (!controller.signal.aborted) {
          if (isLoadOlder) setLoadingOlderMsgs(false);
          else setLoadingMsgs(false);
        }
      }
    },
    [activeWsId, messages.errors.generic, messages.errors.network]
  );

  useEffect(() => {
    if (!hydrated || !activeConvId || !selectedAccount || selectedAccount.status !== "connected") {
      return;
    }
    const accountId = selectedAccount.id;
    const convId = activeConvId;
    void Promise.resolve().then(() => fetchMessages(accountId, convId));
    return () => {
      msgAbortRef.current?.abort();
    };
  }, [hydrated, activeConvId, selectedAccount, fetchMessages]);

  useEffect(() => {
    return () => {
      convAbortRef.current?.abort();
      msgAbortRef.current?.abort();
    };
  }, []);

  function handleSelectAccount(nextId: string) {
    setSelectedAccountId(nextId);
    setActiveConvId(null);
    setThreadMessages([]);
    setReplyText("");
    setSendError(null);
    setMobileShowDetail(false);
    const nextAcc = initialAccounts.find((a) => a.id === nextId);
    if (nextAcc && nextAcc.status === "connected") {
      void fetchConversations(nextId);
    } else {
      setConversations([]);
    }
  }

  function handleSelectConversation(convId: string) {
    setActiveConvId(convId);
    setReplyText("");
    setSendError(null);
    setMobileShowDetail(true);
  }

  async function handleRefresh() {
    if (!selectedAccount || selectedAccount.status !== "connected") return;
    await fetchConversations(selectedAccount.id);
    if (activeConvId) {
      await fetchMessages(selectedAccount.id, activeConvId);
    }
  }

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWsId || !selectedAccount || !activeConversation || !canReply) return;
    const trimmed = replyText.trim();
    if (!trimmed || sending || sendingRef.current) return;

    const sentAccountId = selectedAccount.id;
    const sentConvId = activeConversation.id;
    const idempotencyKey = getOrCreateDraftKey(sentConvId, trimmed);

    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    try {
      const res = await fetch(
        `/api/instagram/accounts/${encodeURIComponent(sentAccountId)}/conversations/${encodeURIComponent(sentConvId)}/messages`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            workspaceId: activeWsId,
            text: trimmed,
          }),
        }
      );
      const body = (await res.json().catch(() => ({}))) as {
        message?: InstagramConversationMessage;
      };
      if (!res.ok) {
        if (activeConvIdRef.current === sentConvId) {
          setSendError(extractApiError(body, messages.errors.generic));
        }
        return;
      }

      draftKeyRef.current = null;
      const appended = body.message;
      if (appended) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === sentConvId
              ? { ...c, lastMessage: appended.text, updatedAt: appended.createdAt }
              : c
          )
        );
        if (activeConvIdRef.current === sentConvId) {
          setThreadMessages((prev) => {
            if (prev.some((m) => m.id === appended.id)) return prev;
            return sortMessagesOldestFirst([...prev, appended]);
          });
        }
      }
      if (activeConvIdRef.current === sentConvId) {
        setReplyText("");
        await fetchMessages(sentAccountId, sentConvId);
        if (activeConvIdRef.current === sentConvId) {
          threadListEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }
      }
    } catch {
      if (activeConvIdRef.current === sentConvId) {
        setSendError({ code: null, text: messages.errors.network });
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const needsReauth =
    Boolean(selectedAccount && selectedAccount.status !== "connected") ||
    convError?.code === "CHANNEL_NEEDS_REAUTH" ||
    msgError?.code === "CHANNEL_NEEDS_REAUTH";

  const isWindowClosed =
    sendError?.code === "MESSAGING_WINDOW_CLOSED" ||
    msgError?.code === "MESSAGING_WINDOW_CLOSED";

  const canSendCurrent =
    Boolean(
      canReply &&
        selectedAccount &&
        selectedAccount.status === "connected" &&
        !selectedAccount.isPaused &&
        activeConversation &&
        !snapshot.killswitchActive &&
        !activeWs?.instadmPaused &&
        snapshot.mode !== "DISABLED"
    );

  return (
    <div className="space-y-6">
      <InstadmPageHeader
        title={messages.inbox.pageTitle}
        subtitle={messages.inbox.pageSubtitle}
        actions={
          selectedAccount ? (
            <div className="flex flex-wrap items-center gap-2">
              {initialAccounts.length > 1 && (
                <div className="flex items-center gap-2">
                  <label htmlFor="inbox-account-select" className="sr-only">
                    {messages.inbox.accountSelectLabel}
                  </label>
                  <select
                    id="inbox-account-select"
                    data-testid="inbox-account-select"
                    value={selectedAccount.id}
                    disabled={!hydrated || loadingConvs}
                    onChange={(e) => handleSelectAccount(e.target.value)}
                    className="min-h-10 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3 text-xs font-bold text-[#211b29]"
                  >
                    {initialAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        @{acc.username} ({acc.status})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <button
                type="button"
                data-testid="inbox-refresh-btn"
                disabled={!hydrated || loadingConvs || loadingMsgs || selectedAccount.status !== "connected"}
                onClick={() => void handleRefresh()}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingConvs || loadingMsgs ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                {messages.inbox.refreshButton}
              </button>
            </div>
          ) : null
        }
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      {selectedAccount?.isPaused && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-2xl border border-[#e3c78d] bg-[#f8efd9] p-4 text-xs text-[#573e09]"
        >
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#8a5d0a]" aria-hidden="true" />
            <span>
              {t(messages.inbox.pausedNotice, { username: selectedAccount.username })}
            </span>
          </div>
          <Link
            href="/dashboard/automation/accounts"
            className="shrink-0 font-bold underline"
          >
            {messages.inbox.reconnectAction}
          </Link>
        </div>
      )}

      {initialAccounts.length === 0 ? (
        <InstadmEmptyState
          icon={<AtSign className="h-5 w-5 text-[#d44d22]" aria-hidden="true" />}
          title={messages.inbox.noAccountsTitle}
          description={messages.inbox.noAccountsBody}
          action={
            <Link
              href="/dashboard/automation/accounts"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
            >
              {messages.inbox.goToAccounts}
            </Link>
          }
        />
      ) : needsReauth && selectedAccount ? (
        <InstadmEmptyState
          icon={<ShieldAlert className="h-5 w-5 text-[#98251a]" aria-hidden="true" />}
          title={messages.inbox.reauthTitle}
          description={t(messages.inbox.reauthBody, {
            username: selectedAccount.username,
          })}
          action={
            <Link
              href="/dashboard/automation/accounts"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040]"
            >
              {messages.inbox.reconnectAction}
            </Link>
          }
        />
      ) : (
        <>
          {isSandbox && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e5dcd1] bg-[#fffdf8] px-4 py-2.5 text-xs text-[#4f445c]">
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
                {messages.inbox.sandboxHint}
              </span>
              <Link
                href="/dashboard/automation/accounts"
                className="font-bold text-[#d44d22] hover:underline shrink-0"
              >
                {messages.inbox.openSandboxSimulator} &rarr;
              </Link>
            </div>
          )}

          {convError && convError.code !== "CHANNEL_NEEDS_REAUTH" && (
            <div
              role="alert"
              className="rounded-xl border border-[#efb4ae] bg-[#fce8df] p-3 text-xs font-semibold text-[#98251a]"
            >
              {convError.text}
            </div>
          )}

          <div
            data-testid="inbox-workspace"
            className="grid overflow-hidden rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] lg:grid-cols-[320px_minmax(0,1fr)] min-h-[540px]"
          >
            {/* Conversation List Pane */}
            <aside
              aria-label="Conversations"
              className={`border-b lg:border-b-0 lg:border-r border-[#e5dcd1] flex flex-col bg-[#fff9f2] ${
                mobileShowDetail ? "hidden lg:flex" : "flex"
              }`}
            >
              <div className="border-b border-[#eee6dc] p-3 space-y-2">
                {selectedAccount && (
                  <div className="flex items-center justify-between text-[11px] font-bold text-[#4f445c]">
                    <span className="font-mono">@{selectedAccount.username}</span>
                    <InstadmStatusPill
                      tone={selectedAccount.providerMode === "sandbox" ? "warn" : "success"}
                    >
                      {selectedAccount.providerMode}
                    </InstadmStatusPill>
                  </div>
                )}
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6b606e]"
                    aria-hidden="true"
                  />
                  <label htmlFor="inbox-thread-search" className="sr-only">
                    {messages.inbox.searchPlaceholder}
                  </label>
                  <input
                    id="inbox-thread-search"
                    data-testid="inbox-search-input"
                    type="search"
                    maxLength={60}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={messages.inbox.searchPlaceholder}
                    className="min-h-9 w-full rounded-lg border border-[#d6ccbe] bg-white pl-8 pr-2.5 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex-1 overflow-y-auto divide-y divide-[#eee6dc]">
                {loadingConvs ? (
                  <div className="p-4 space-y-2.5" aria-busy="true">
                    <p className="text-xs text-[#615767]">
                      {messages.inbox.loadingConversations}
                    </p>
                    <div className="h-12 rounded-xl bg-[#efe7dc] animate-pulse" />
                    <div className="h-12 rounded-xl bg-[#efe7dc] animate-pulse" />
                  </div>
                ) : conversations.length === 0 ? (
                  <div className="p-6 text-center space-y-2">
                    <MessageSquare
                      className="mx-auto h-5 w-5 text-[#615767]"
                      aria-hidden="true"
                    />
                    <p className="text-xs font-bold text-[#211b29]">
                      {messages.inbox.conversationsEmptyTitle}
                    </p>
                    <p className="text-[11px] text-[#615767]">
                      {messages.inbox.conversationsEmptyBody}
                    </p>
                  </div>
                ) : visibleConversations.length === 0 ? (
                  <p className="p-5 text-xs text-[#615767]">
                    {messages.inbox.conversationsNoMatch}
                  </p>
                ) : (
                  <>
                    {visibleConversations.map((conv) => {
                      const selected = conv.id === activeConvId;
                      const displayHandle = conv.participant.username
                        ? `@${conv.participant.username}`
                        : `${messages.inbox.unknownContactPrefix} (${conv.participant.id.slice(0, 12)})`;
                      return (
                        <button
                          key={conv.id}
                          type="button"
                          data-testid="inbox-conversation-item"
                          data-conversation-id={conv.id}
                          aria-current={selected ? "true" : undefined}
                          onClick={() => handleSelectConversation(conv.id)}
                          className={`w-full p-3.5 text-left transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#211b29] cursor-pointer ${
                            selected
                              ? "bg-[#fffdf8] border-l-2 border-l-[#f36b3f]"
                              : "hover:bg-[#f5ede2]"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-bold text-[#211b29]">
                              {displayHandle}
                            </span>
                            <span className="shrink-0 text-[10px] tabular-nums text-[#615767]">
                              {formatUtcDateTime(conv.updatedAt, locale)}
                            </span>
                          </div>
                          <p className="mt-1 truncate text-[11px] text-[#615767]">
                            {conv.lastMessage || messages.inbox.noTextFallback}
                          </p>
                        </button>
                      );
                    })}
                    {hasMoreConvs && nextConvCursor && selectedAccount && (
                      <div className="p-3 text-center">
                        <button
                          type="button"
                          data-testid="inbox-load-more-convs"
                          disabled={loadingMoreConvs}
                          onClick={() => void fetchConversations(selectedAccount.id, nextConvCursor)}
                          className="min-h-9 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50 cursor-pointer"
                        >
                          {loadingMoreConvs ? messages.common.loading : messages.common.loadMore}
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </aside>

            {/* Conversation Thread & Composer Pane */}
            <section
              aria-label="Conversation thread"
              className={`flex flex-col min-w-0 bg-[#fffdf8] ${
                mobileShowDetail ? "flex" : "hidden lg:flex"
              }`}
            >
              {!activeConversation ? (
                <div className="flex flex-1 flex-col items-center justify-center p-8 text-center space-y-2">
                  <MessageSquare className="h-7 w-7 text-[#7c727e]" aria-hidden="true" />
                  <h2 className="font-editorial text-xl font-bold text-[#211b29]">
                    {messages.inbox.selectThreadTitle}
                  </h2>
                  <p className="max-w-sm text-xs text-[#615767]">
                    {messages.inbox.selectThreadBody}
                  </p>
                </div>
              ) : (
                <>
                  <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#eee6dc] px-5 py-3.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <button
                        type="button"
                        onClick={() => setMobileShowDetail(false)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-2.5 text-xs font-bold text-[#211b29] lg:hidden cursor-pointer"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        {messages.inbox.backToThreads}
                      </button>
                      <div className="min-w-0">
                        <h2 className="font-editorial text-lg font-bold text-[#211b29] truncate">
                          {activeConversation.participant.username
                            ? `@${activeConversation.participant.username}`
                            : `${messages.inbox.unknownContactPrefix} (${activeConversation.participant.id})`}
                        </h2>
                        <p className="text-[11px] font-mono text-[#615767] truncate">
                          {activeConversation.participant.id}
                        </p>
                      </div>
                    </div>
                    <span className="text-[11px] tabular-nums text-[#615767]">
                      {formatUtcDateTime(activeConversation.updatedAt, locale)}
                    </span>
                  </header>

                  <div
                    ref={msgScrollRef}
                    className="flex-1 overflow-y-auto p-5 space-y-3 max-h-[420px]"
                  >
                    {hasMoreMsgs && nextMsgCursor && selectedAccount && activeConversation && (
                      <div className="pb-2 text-center">
                        <button
                          type="button"
                          data-testid="inbox-load-older-msgs"
                          disabled={loadingOlderMsgs}
                          onClick={() =>
                            void fetchMessages(
                              selectedAccount.id,
                              activeConversation.id,
                              nextMsgCursor
                            )
                          }
                          className="min-h-8 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50 cursor-pointer"
                        >
                          {loadingOlderMsgs ? messages.common.loading : messages.common.loadMore}
                        </button>
                      </div>
                    )}
                    {loadingMsgs ? (
                      <p className="text-xs text-[#615767]">
                        {messages.inbox.loadingMessages}
                      </p>
                    ) : msgError ? (
                      <div
                        role="alert"
                        className="rounded-xl border border-[#efb4ae] bg-[#fce8df] p-3 text-xs font-semibold text-[#98251a]"
                      >
                        {msgError.text}
                      </div>
                    ) : threadMessages.length === 0 ? (
                      <p className="text-xs text-[#615767]">
                        {messages.inbox.emptyMessages}
                      </p>
                    ) : (
                      threadMessages.map((msg) => (
                        <div
                          key={msg.id}
                          data-testid="inbox-message-item"
                          className={`flex flex-col ${
                            msg.fromSelf ? "items-end" : "items-start"
                          }`}
                        >
                          <div
                            className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                              msg.fromSelf
                                ? "rounded-tr-sm bg-[#211b29] text-white"
                                : "rounded-tl-sm border border-[#e5dcd1] bg-[#fff9f2] text-[#211b29]"
                            }`}
                          >
                            <p className="whitespace-pre-wrap break-words">
                              {msg.text || messages.inbox.noTextFallback}
                            </p>
                            <span
                              className={`mt-1 block text-[10px] tabular-nums ${
                                msg.fromSelf ? "text-white/75" : "text-[#615767]"
                              }`}
                            >
                              {msg.fromSelf
                                ? messages.inbox.youLabel
                                : messages.inbox.contactLabel}{" "}
                              · {formatUtcDateTime(msg.createdAt, locale)}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                    <div ref={threadListEndRef} />
                  </div>

                  {/* Composer & Policy Warnings */}
                  <div className="border-t border-[#eee6dc] p-4 space-y-2.5 bg-[#fff9f2]">
                    {isWindowClosed && (
                      <div
                        role="alert"
                        data-testid="inbox-window-closed-alert"
                        className="rounded-xl border border-[#e3c78d] bg-[#f8efd9] p-3 text-xs text-[#573e09]"
                      >
                        <p className="font-bold">
                          {messages.inbox.windowClosedAlertTitle}
                        </p>
                        <p className="mt-0.5 text-[11px]">
                          {messages.inbox.windowClosedAlertBody}
                        </p>
                      </div>
                    )}

                    {sendError && sendError.code !== "MESSAGING_WINDOW_CLOSED" && (
                      <div
                        role="alert"
                        data-testid="inbox-error-banner"
                        className="rounded-xl border border-[#efb4ae] bg-[#fce8df] p-3 text-xs font-semibold text-[#98251a]"
                      >
                        {sendError.text}
                      </div>
                    )}

                    {!canReply ? (
                      <p className="text-xs text-[#615767]">
                        {messages.inbox.readOnlyNote}
                      </p>
                    ) : (
                      <form
                        key={activeConversation.id}
                        onSubmit={(e) => void handleSendReply(e)}
                        className="space-y-2"
                      >
                        <div className="flex flex-col sm:flex-row gap-2">
                          <label htmlFor="inbox-composer-input" className="sr-only">
                            {messages.inbox.replyInputLabel}
                          </label>
                          <input
                            id="inbox-composer-input"
                            data-testid="inbox-reply-input"
                            type="text"
                            maxLength={INBOX_REPLY_TEXT_MAX}
                            disabled={!hydrated || sending || !canSendCurrent}
                            value={replyText}
                            onChange={(e) => setReplyText(e.target.value)}
                            placeholder={messages.inbox.replyPlaceholder}
                            className="min-h-10 flex-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none disabled:opacity-60"
                          />
                          <button
                            type="submit"
                            data-testid="inbox-reply-send"
                            disabled={
                              !hydrated ||
                              sending ||
                              !canSendCurrent ||
                              !replyText.trim()
                            }
                            className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-50 cursor-pointer shrink-0"
                          >
                            {sending ? (
                              <>
                                <Loader2
                                  className="h-3.5 w-3.5 animate-spin"
                                  aria-hidden="true"
                                />
                                {messages.inbox.sendingButton}
                              </>
                            ) : (
                              <>
                                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                                {messages.inbox.sendButton}
                              </>
                            )}
                          </button>
                        </div>
                        <div className="flex justify-end text-[10px] font-mono tabular-nums text-[#615767]">
                          {replyText.length}/{INBOX_REPLY_TEXT_MAX}
                        </div>
                      </form>
                    )}
                  </div>
                </>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
