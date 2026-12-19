"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Image as ImageIcon,
  LayoutGrid,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  Webhook,
} from "lucide-react";
import type { InstadmOperatingMode } from "@/lib/instadm/policy-core";
import type { InstadmWorkspaceSummary } from "@/lib/server/instadm/access";
import type {
  AccountDiagnosticsReport,
  InstagramAccountDto,
} from "@/lib/server/instadm/accounts/service";
import type {
  InstagramConversationMessage,
  InstagramConversationSummary,
  InstagramMediaItem,
} from "@/lib/server/instadm/providers/types";
import type { WorkspaceQueueSummaryDto } from "@/lib/server/instadm/queue/types";
import type { ConnectionWebhookDiagnosticsDto } from "@/lib/server/instadm/webhooks/diagnostics";
import type { SandboxSimulatedEventKind } from "@/lib/server/instadm/webhooks/sandbox-fixtures";
import type { InstadmMessages } from "@/lib/instadm/i18n";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import { InstadmStatusPill } from "@/components/instadm/primitives";
import { formatUtcDateTime } from "@/components/instadm/ui-helpers";

type ActiveTab = "diagnostics" | "media" | "inbox" | "simulator" | "sandbox_log";

interface SandboxMessageRecord {
  id: string;
  direction: string;
  kind: string;
  recipient_external_id: string;
  recipient_username: string | null;
  message_text: string | null;
  created_at: string;
}

interface AccountsClientProps {
  activeWorkspace: InstadmWorkspaceSummary | null;
  mode: InstadmOperatingMode;
  initialAccounts: InstagramAccountDto[];
  initialWebhookStatus: {
    verifiedAt: string | null;
    lastEventAt: string | null;
  };
  publicOrigin: string;
  connectedParam: string | null;
  oauthErrorParam: string | null;
}

const OAUTH_ERROR_COPY: Record<string, string> = {
  OAUTH_DENIED: "Instagram authorization was canceled before granting access.",
  PERSONAL_ACCOUNT_UNSUPPORTED:
    "Personal Instagram accounts are not supported. Switch the Instagram profile to a Creator or Business account and retry.",
  OAUTH_STATE_INVALID:
    "The OAuth security check expired or was invalid. Please start the connection again.",
  OAUTH_NONCE_REPLAYED:
    "This OAuth authorization link was already used. Start a fresh connection.",
  WORKSPACE_ACCOUNT_MISMATCH:
    "This Instagram account is already connected to a different active workspace.",
  OAUTH_FAILED:
    "Instagram could not complete the connection. Check your Meta tester role and Instagram App credentials.",
};

function formatDateTime(iso: string | null): string {
  return formatUtcDateTime(iso);
}

function extractApiError(body: unknown, fallback: string): { code: string | null; text: string } {
  if (!body || typeof body !== "object") {
    return { code: null, text: fallback };
  }
  const rec = body as { error?: unknown; code?: unknown };
  if (typeof rec.error === "string" && rec.error.trim()) {
    const code = typeof rec.code === "string" && rec.code.trim() ? rec.code.trim() : null;
    return { code, text: code ? `${code}: ${rec.error}` : rec.error };
  }
  if (rec.error && typeof rec.error === "object") {
    const nested = rec.error as { code?: unknown; message?: unknown };
    const code = typeof nested.code === "string" && nested.code.trim() ? nested.code.trim() : null;
    const msg =
      typeof nested.message === "string" && nested.message.trim()
        ? nested.message
        : fallback;
    return { code, text: code ? `${code}: ${msg}` : msg };
  }
  return { code: null, text: fallback };
}

function InstagramGlyph({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

function tokenHealthBadge(
  health: InstagramAccountDto["tokenHealth"],
  copy: InstadmMessages["accounts"]
): {
  label: string;
  tone: string;
} {
  switch (health) {
    case "healthy":
      return {
        label: copy.tokenHealthy,
        tone: "border-emerald-200 bg-emerald-50 text-emerald-800",
      };
    case "expiring_soon":
      return {
        label: copy.tokenExpiringSoon,
        tone: "border-amber-200 bg-amber-50 text-amber-800",
      };
    case "expired":
      return {
        label: copy.tokenExpired,
        tone: "border-rose-200 bg-rose-50 text-rose-800",
      };
    case "revoked":
      return {
        label: copy.tokenRevoked,
        tone: "border-rose-200 bg-rose-50 text-rose-800",
      };
    default:
      return {
        label: copy.tokenNeedsReauth,
        tone: "border-rose-200 bg-rose-50 text-rose-800",
      };
  }
}

export function InstadmAccountsClient({
  activeWorkspace,
  mode,
  initialAccounts,
  initialWebhookStatus,
  publicOrigin,
  connectedParam,
  oauthErrorParam,
}: AccountsClientProps) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const { locale, messages: copy, t } = useInstadmI18n();
  const [accounts, setAccounts] = useState<InstagramAccountDto[]>(initialAccounts);
  const [webhookStatus, setWebhookStatus] = useState(initialWebhookStatus);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialAccounts[0]?.id ?? null
  );
  const [activeTab, setActiveTab] = useState<ActiveTab>("inbox");

  const permissions = useMemo(
    () => new Set(activeWorkspace?.permissions ?? []),
    [activeWorkspace?.permissions]
  );
  const canRead = permissions.has("channels.read");
  const canManage = permissions.has("channels.manage");
  const canConnect = canManage;
  const canDisconnect = canManage;

  const selectedAccount = useMemo(
    () => accounts.find((a) => a.id === selectedId) ?? accounts[0] ?? null,
    [accounts, selectedId]
  );

  const [sandboxUsername, setSandboxUsername] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(() => {
    if (connectedParam) {
      return {
        type: "success",
        text: `Instagram account connected successfully (${connectedParam}).`,
      };
    }
    if (oauthErrorParam) {
      return {
        type: "error",
        text: OAUTH_ERROR_COPY[oauthErrorParam] ?? `Instagram OAuth error: ${oauthErrorParam}`,
      };
    }
    return null;
  });

  // Tab states
  const [diagnostics, setDiagnostics] = useState<AccountDiagnosticsReport | null>(null);
  const [webhookDiag, setWebhookDiag] =
    useState<ConnectionWebhookDiagnosticsDto | null>(null);
  const [queueSummary, setQueueSummary] =
    useState<WorkspaceQueueSummaryDto | null>(null);
  const [webhookDiagError, setWebhookDiagError] = useState<string | null>(null);
  const [mediaItems, setMediaItems] = useState<InstagramMediaItem[]>([]);
  const [conversations, setConversations] = useState<InstagramConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const activeAccountRef = useRef<string | null>(initialAccounts[0]?.id ?? null);
  useEffect(() => {
    activeAccountRef.current = selectedAccount?.id ?? null;
  }, [selectedAccount?.id]);
  const activeConvRef = useRef<string | null>(null);
  useEffect(() => {
    activeConvRef.current = activeConversationId;
  }, [activeConversationId]);
  const sendingReplyRef = useRef(false);
  const draftReplyKeyRef = useRef<{
    accountId: string;
    convId: string;
    text: string;
    key: string;
  } | null>(null);

  function getOrCreateReplyDraftKey(
    accountId: string,
    convId: string,
    trimmedText: string
  ): string {
    if (
      draftReplyKeyRef.current &&
      draftReplyKeyRef.current.accountId === accountId &&
      draftReplyKeyRef.current.convId === convId &&
      draftReplyKeyRef.current.text === trimmedText
    ) {
      return draftReplyKeyRef.current.key;
    }
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `dm_${crypto.randomUUID()}`
        : `dm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    draftReplyKeyRef.current = {
      accountId,
      convId,
      text: trimmedText,
      key: generated,
    };
    return generated;
  }
  const [messages, setMessages] = useState<InstagramConversationMessage[]>([]);
  const [replyText, setReplyText] = useState("");
  const [inboxError, setInboxError] = useState<string | null>(null);
  const [sandboxLog, setSandboxLog] = useState<SandboxMessageRecord[]>([]);

  // Simulator form
  const [simKind, setSimKind] = useState<SandboxSimulatedEventKind>("comment");
  const [simUsername, setSimUsername] = useState("sandbox_fan");
  const [simText, setSimText] = useState("LINK please!");
  const [simMediaId, setSimMediaId] = useState("");
  const [simIsStoryReply, setSimIsStoryReply] = useState(false);
  const [simPostbackPayload, setSimPostbackPayload] = useState("GET_GUIDE");
  const [simDuplicateReplay, setSimDuplicateReplay] = useState(false);
  const [simResult, setSimResult] = useState<{
    inboundEventId: string;
    jobId: string | null;
    correlationId: string | null;
    duplicate: boolean;
    duplicateCount: number;
    enqueued: boolean;
    conversationId: string;
    parsedKind: string;
  } | null>(null);

  const [copiedUrlKey, setCopiedUrlKey] = useState<string | null>(null);

  const reloadAccounts = useCallback(async () => {
    if (!activeWorkspace) return;
    const res = await fetch(
      `/api/instagram/accounts?workspaceId=${encodeURIComponent(activeWorkspace.id)}`,
      { cache: "no-store" }
    );
    const body = (await res.json()) as {
      ok?: boolean;
      accounts?: InstagramAccountDto[];
      webhookStatus?: { verifiedAt: string | null; lastEventAt: string | null };
      error?: string;
    };
    if (res.ok && body.accounts) {
      setAccounts(body.accounts);
      if (body.webhookStatus) setWebhookStatus(body.webhookStatus);
      if (
        body.accounts.length > 0 &&
        (!selectedId || !body.accounts.some((a) => a.id === selectedId))
      ) {
        setSelectedId(body.accounts[0].id);
      }
    }
  }, [activeWorkspace, selectedId]);

  const loadDiagnostics = useCallback(async (connectionId: string) => {
    setPendingAction("diagnostics");
    setWebhookDiagError(null);
    try {
      const wsQuery = activeWorkspace
        ? `?workspaceId=${encodeURIComponent(activeWorkspace.id)}`
        : "";
      const [diagRes, whRes, qRes] = await Promise.all([
        fetch(`/api/instagram/accounts/${connectionId}/diagnostics${wsQuery}`, {
          cache: "no-store",
        }),
        fetch(`/api/instagram/accounts/${connectionId}/webhook-status${wsQuery}`, {
          cache: "no-store",
        }),
        fetch(`/api/instadm/queue/status${wsQuery}`, {
          cache: "no-store",
        }),
      ]);

      const diagBody = (await diagRes.json()) as {
        diagnostics?: AccountDiagnosticsReport;
      };
      if (!diagRes.ok || !diagBody.diagnostics) {
        const err = extractApiError(diagBody, "Failed to load diagnostics.");
        setFeedback({ type: "error", text: err.text });
      } else {
        setDiagnostics(diagBody.diagnostics);
      }

      if (whRes.ok) {
        const whBody = (await whRes.json()) as {
          webhookDiagnostics?: ConnectionWebhookDiagnosticsDto;
        };
        setWebhookDiag(whBody.webhookDiagnostics ?? null);
      } else {
        const whErr = (await whRes.json().catch(() => null)) as unknown;
        setWebhookDiagError(
          extractApiError(whErr, "Failed to load webhook diagnostics.").text
        );
      }

      if (qRes.ok) {
        const qBody = (await qRes.json()) as {
          queueStatus?: WorkspaceQueueSummaryDto;
        };
        setQueueSummary(qBody.queueStatus ?? null);
      }
    } finally {
      setPendingAction(null);
    }
  }, [activeWorkspace]);

  const loadMedia = useCallback(async (connectionId: string) => {
    setPendingAction("media");
    try {
      const res = await fetch(`/api/instagram/accounts/${connectionId}/media`, {
        cache: "no-store",
      });
      const body = (await res.json()) as {
        media?: InstagramMediaItem[];
      };
      if (!res.ok) {
        const err = extractApiError(body, "Failed to load media feed.");
        setFeedback({ type: "error", text: err.text });
        return;
      }
      const next = body.media ?? [];
      setMediaItems(next);
      if (next[0]?.id) {
        setSimMediaId((prev) => prev || next[0].id);
      }
    } finally {
      setPendingAction(null);
    }
  }, []);

  const loadMessages = useCallback(
    async (connectionId: string, conversationId: string) => {
      setInboxError(null);
      const res = await fetch(
        `/api/instagram/accounts/${connectionId}/conversations/${encodeURIComponent(
          conversationId
        )}/messages`,
        { cache: "no-store" }
      );
      const body = (await res.json()) as {
        messages?: InstagramConversationMessage[];
      };
      if (!res.ok) {
        setInboxError(extractApiError(body, "Could not load conversation messages.").text);
        setMessages([]);
        return;
      }
      setMessages(body.messages ?? []);
    },
    []
  );

  const loadConversations = useCallback(
    async (connectionId: string, preferredConversationId?: string) => {
      setPendingAction("inbox");
      setInboxError(null);
      try {
        const res = await fetch(
          `/api/instagram/accounts/${connectionId}/conversations`,
          { cache: "no-store" }
        );
        const body = (await res.json()) as {
          conversations?: InstagramConversationSummary[];
        };
        if (!res.ok) {
          setInboxError(extractApiError(body, "Failed to load conversations.").text);
          setConversations([]);
          setMessages([]);
          return;
        }
        const list = body.conversations ?? [];
        setConversations(list);
        const currentConv = activeConvRef.current;
        const nextConv =
          preferredConversationId && list.some((c) => c.id === preferredConversationId)
            ? preferredConversationId
            : currentConv && list.some((c) => c.id === currentConv)
              ? currentConv
              : list[0]?.id ?? null;
        setActiveConversationId(nextConv);
        if (nextConv) {
          await loadMessages(connectionId, nextConv);
        } else {
          setMessages([]);
        }
      } finally {
        setPendingAction(null);
      }
    },
    [loadMessages]
  );

  const loadSandboxLog = useCallback(async (connectionId: string) => {
    setPendingAction("sandbox_log");
    try {
      const res = await fetch(`/api/instadm/sandbox/accounts/${connectionId}/messages`, {
        cache: "no-store",
      });
      const body = (await res.json()) as {
        messages?: SandboxMessageRecord[];
      };
      if (!res.ok) {
        setFeedback({ type: "error", text: extractApiError(body, "Failed to load sandbox log.").text });
        return;
      }
      setSandboxLog(body.messages ?? []);
    } finally {
      setPendingAction(null);
    }
  }, []);

  const selectedAccountId = selectedAccount?.id ?? null;
  const selectedAccountMode = selectedAccount?.providerMode ?? null;

  const resetInspectorData = useCallback(() => {
    setDiagnostics(null);
    setWebhookDiag(null);
    setQueueSummary(null);
    setWebhookDiagError(null);
    setMediaItems([]);
    setConversations([]);
    setMessages([]);
    setSandboxLog([]);
    setInboxError(null);
    setSimResult(null);
    draftReplyKeyRef.current = null;
  }, []);

  useEffect(() => {
    if (!selectedAccountId || !canRead) return;
    const timer = setTimeout(() => {
      if (activeTab === "diagnostics") {
        void loadDiagnostics(selectedAccountId);
      } else if (activeTab === "media") {
        void loadMedia(selectedAccountId);
      } else if (activeTab === "inbox") {
        void loadConversations(selectedAccountId);
      } else if (activeTab === "sandbox_log" && selectedAccountMode === "sandbox") {
        void loadSandboxLog(selectedAccountId);
      } else if (activeTab === "simulator" && selectedAccountMode === "sandbox") {
        void loadMedia(selectedAccountId);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [
    selectedAccountId,
    selectedAccountMode,
    activeTab,
    canRead,
    loadDiagnostics,
    loadMedia,
    loadConversations,
    loadSandboxLog,
  ]);

  async function handleConnectSandbox() {
    if (!activeWorkspace) return;
    setPendingAction("connect_sandbox");
    setFeedback(null);
    try {
      const res = await fetch("/api/instadm/sandbox/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: activeWorkspace.id,
          username: sandboxUsername.trim() || undefined,
        }),
      });
      const body = (await res.json()) as {
        ok?: boolean;
        account?: InstagramAccountDto;
      };
      if (!res.ok || !body.account) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Failed to connect sandbox account.").text,
        });
        return;
      }
      const created = body.account;
      setAccounts((prev) => [
        created,
        ...prev.filter((item) => item.id !== created.id),
      ]);
      resetInspectorData();
      setSandboxUsername("");
      setSelectedId(created.id);
      setFeedback({
        type: "success",
        text: `Connected practice account @${created.username} with seeded media & inbox.`,
      });
      router.refresh();
    } finally {
      setPendingAction(null);
    }
  }

  async function handleConnectLiveOAuth() {
    if (!activeWorkspace) return;
    setPendingAction("connect_live");
    setFeedback(null);
    try {
      const res = await fetch("/api/instagram/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: activeWorkspace.id,
          redirectTo: "/dashboard/automation/accounts",
        }),
      });
      const body = (await res.json()) as { url?: string };
      if (!res.ok || !body.url) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not start Instagram OAuth flow.").text,
        });
        return;
      }
      window.location.assign(body.url);
    } finally {
      setPendingAction(null);
    }
  }

  async function handleTogglePause(acc: InstagramAccountDto) {
    setPendingAction(`pause:${acc.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instagram/accounts/${acc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isPaused: !acc.isPaused }),
      });
      const body = (await res.json()) as {
        account?: InstagramAccountDto;
      };
      if (!res.ok || !body.account) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not update pause state.").text,
        });
        return;
      }
      const updated = body.account;
      setAccounts((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item))
      );
      setFeedback({
        type: "success",
        text: `@${acc.username} ${updated.isPaused ? "paused" : "resumed"}.`,
      });
      router.refresh();
    } finally {
      setPendingAction(null);
    }
  }

  async function handleRefreshToken(acc: InstagramAccountDto) {
    setPendingAction(`refresh:${acc.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instagram/accounts/${acc.id}/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: acc.workspaceId }),
      });
      const body = (await res.json()) as {
        refreshed?: boolean;
        reencrypted?: boolean;
      };
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Token refresh failed.").text,
        });
        return;
      }
      await reloadAccounts();
      if (selectedAccount?.id === acc.id && activeTab === "diagnostics") {
        await loadDiagnostics(acc.id);
      }
      setFeedback({
        type: "success",
        text: `Token for @${acc.username} ${
          body.refreshed ? "refreshed" : "checked"
        }${body.reencrypted ? " & re-encrypted" : ""}.`,
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleResubscribe(acc: InstagramAccountDto) {
    setPendingAction(`subscribe:${acc.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instagram/accounts/${acc.id}/subscribe`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: acc.workspaceId }),
      });
      const body = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Webhook subscription failed.").text,
        });
        return;
      }
      await reloadAccounts();
      setFeedback({
        type: "success",
        text: `Webhook subscriptions verified for @${acc.username}.`,
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleReconnect(acc: InstagramAccountDto) {
    setPendingAction(`reconnect:${acc.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instagram/accounts/${acc.id}/reconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: acc.workspaceId,
          direct: acc.providerMode === "sandbox",
        }),
      });
      const body = (await res.json()) as { url?: string };
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Reconnect failed.").text,
        });
        return;
      }
      if (body.url) {
        window.location.assign(body.url);
        return;
      }
      await reloadAccounts();
      setFeedback({
        type: "success",
        text: `Reconnected sandbox account @${acc.username}.`,
      });
      router.refresh();
    } finally {
      setPendingAction(null);
    }
  }

  async function handleDisconnect(acc: InstagramAccountDto) {
    setPendingAction(`disconnect:${acc.id}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instagram/accounts/${acc.id}`, {
        method: "DELETE",
      });
      const body = (await res.json()) as {
        pausedRulesCount?: number;
      };
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Failed to disconnect account.").text,
        });
        return;
      }
      setConfirmDisconnectId(null);
      setAccounts((prev) => prev.filter((item) => item.id !== acc.id));
      resetInspectorData();
      setFeedback({
        type: "info",
        text: `Disconnected @${acc.username} (${body.pausedRulesCount ?? 0} linked rule(s) paused).`,
      });
      router.refresh();
    } finally {
      setPendingAction(null);
    }
  }

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = replyText.trim();
    if (!selectedAccount || !activeConversationId || !trimmed || sendingReplyRef.current) {
      return;
    }
    const sentAccountId = selectedAccount.id;
    const sentWorkspaceId = selectedAccount.workspaceId;
    const sentConvId = activeConversationId;
    const conv = conversations.find((c) => c.id === sentConvId);
    if (!conv) {
      setInboxError("Conversation is still loading — please retry.");
      return;
    }

    const idempotencyKey = getOrCreateReplyDraftKey(
      sentAccountId,
      sentConvId,
      trimmed
    );

    sendingReplyRef.current = true;
    setPendingAction("send_reply");
    setInboxError(null);
    try {
      const res = await fetch(
        `/api/instagram/accounts/${encodeURIComponent(sentAccountId)}/conversations/${encodeURIComponent(
          sentConvId
        )}/messages`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKey,
          },
          body: JSON.stringify({
            workspaceId: sentWorkspaceId,
            text: trimmed,
          }),
        }
      );
      const body = (await res.json().catch(() => ({}))) as {
        providerMessageId?: string;
      };
      if (!res.ok) {
        if (
          activeAccountRef.current === sentAccountId &&
          activeConvRef.current === sentConvId
        ) {
          setInboxError(extractApiError(body, "Reply failed.").text);
        }
        return;
      }
      draftReplyKeyRef.current = null;
      if (
        activeAccountRef.current === sentAccountId &&
        activeConvRef.current === sentConvId
      ) {
        setReplyText("");
        await loadMessages(sentAccountId, sentConvId);
        await loadConversations(sentAccountId, sentConvId);
      }
    } finally {
      sendingReplyRef.current = false;
      setPendingAction(null);
    }
  }

  async function handleSimulateEvent(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedAccount) return;
    setPendingAction("simulate");
    setFeedback(null);
    setSimResult(null);
    try {
      const isCommentKind =
        simKind === "comment" ||
        simKind === "reel_comment" ||
        simKind === "ad_comment";
      const isPostbackKind = simKind === "postback" || simKind === "quick_reply";
      const res = await fetch(
        `/api/instadm/sandbox/accounts/${selectedAccount.id}/simulate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            kind: simKind,
            username: simUsername.trim() || "sandbox_fan",
            text: simText,
            mediaId: isCommentKind && simMediaId ? simMediaId : undefined,
            isStoryReply:
              simKind === "story_reply" ||
              (simKind === "message" && simIsStoryReply),
            postbackPayload: isPostbackKind
              ? simPostbackPayload.trim() || "GET_GUIDE"
              : undefined,
            duplicateReplay: simDuplicateReplay,
          }),
        }
      );
      const body = (await res.json()) as {
        inboundEventId?: string;
        jobId?: string | null;
        correlationId?: string | null;
        duplicate?: boolean;
        duplicateCount?: number;
        enqueued?: boolean;
        conversationId?: string;
        parsedKind?: string;
      };
      if (!res.ok || !body.inboundEventId || !body.conversationId) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Simulation failed.").text,
        });
        return;
      }
      setSimResult({
        inboundEventId: body.inboundEventId,
        jobId: body.jobId ?? null,
        correlationId: body.correlationId ?? null,
        duplicate: body.duplicate === true,
        duplicateCount: Number(body.duplicateCount ?? 0),
        enqueued: body.enqueued === true,
        conversationId: body.conversationId,
        parsedKind: body.parsedKind || simKind,
      });
      await reloadAccounts();
      setFeedback({
        type: "success",
        text: `Simulated ${body.parsedKind} from @${simUsername.trim() || "sandbox_fan"} (event ${body.inboundEventId}${body.duplicate ? `, duplicate suppressed x${body.duplicateCount}` : ""}).`,
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleRunSandboxWorkers() {
    if (!activeWorkspace || !permissions.has("automations.write")) return;
    setPendingAction("workers");
    setFeedback(null);
    try {
      const res = await fetch("/api/instadm/sandbox/workers/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: activeWorkspace.id,
          includeScopeSync: true,
          maxRounds: 4,
        }),
      });
      const body = (await res.json()) as {
        summary?: {
          inboundProcessed?: number;
          inbound?: { processed?: number; deliveriesCreated?: number };
          outbound?: { sent?: number; awaitingResponse?: number; outcomeUnknown?: number };
          scopesBound?: number;
          bufferBound?: number;
          scopeSync?: { nextPostBound?: number; bufferBound?: number };
        };
      };
      if (!res.ok || !body.summary) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not process sandbox queues.").text,
        });
        return;
      }
      const processed =
        body.summary.inboundProcessed ?? body.summary.inbound?.processed ?? 0;
      const sent = body.summary.outbound?.sent ?? 0;
      const awaiting = body.summary.outbound?.awaitingResponse ?? 0;
      const bound =
        (body.summary.scopesBound ?? body.summary.scopeSync?.nextPostBound ?? 0) +
        (body.summary.bufferBound ?? body.summary.scopeSync?.bufferBound ?? 0);
      setFeedback({
        type: "success",
        text: `Processed ${processed} inbound job(s), sent ${sent} automated DM(s), ${awaiting} awaiting tap, ${bound} post scope(s) bound.`,
      });
      await Promise.all([
        reloadAccounts(),
        selectedAccount ? loadDiagnostics(selectedAccount.id) : Promise.resolve(),
      ]);
    } finally {
      setPendingAction(null);
    }
  }

  function handleCopyUrl(key: string, value: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(value);
      setCopiedUrlKey(key);
      setTimeout(() => setCopiedUrlKey((curr) => (curr === key ? null : curr)), 2000);
    }
  }

  if (!activeWorkspace) {
    return (
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6">
        <h2 className="text-lg font-extrabold text-[#211b29]">Select an InstaDM workspace</h2>
        <p className="mt-1 text-sm text-[#6b6172]">
          Create or choose an active workspace before connecting Instagram accounts.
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

  const setupEndpoints = [
    {
      key: "oauth_redirect",
      label: "Instagram OAuth Redirect URI",
      value: `${publicOrigin}/api/instagram/callback`,
    },
    {
      key: "webhook_callback",
      label: "Instagram Webhook Callback URL",
      value: `${publicOrigin}/api/webhooks/instagram`,
    },
    {
      key: "deauthorize",
      label: "Deauthorize Callback URL",
      value: `${publicOrigin}/api/webhooks/instagram/deauthorize`,
    },
    {
      key: "data_deletion",
      label: "Data Deletion Request URL",
      value: `${publicOrigin}/api/webhooks/instagram/data-deletion`,
    },
    {
      key: "deletion_status",
      label: "Public Deletion Confirmation Page",
      value: `${publicOrigin}/privacy/data-deletion`,
    },
  ];

  return (
    <div className="space-y-6" data-hydrated={hydrated ? "true" : "false"}>
      {/* Header bar */}
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                data-testid="instadm-operating-mode"
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider ${
                  mode === "SANDBOX"
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : mode === "LIVE"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                      : "border-[#d6ccbe] bg-[#f5ede2] text-[#6b6172]"
                }`}
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                {mode === "SANDBOX"
                  ? copy.accounts.modeSandbox
                  : mode === "LIVE"
                    ? copy.accounts.modeLive
                    : copy.accounts.modeDisabled}
              </span>
              <InstadmStatusPill tone="neutral">
                {t(copy.accounts.workspaceBadge, {
                  name: activeWorkspace.name,
                  role: activeWorkspace.role,
                })}
              </InstadmStatusPill>
            </div>
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold tracking-[-0.02em] text-[#211b29]">
              {copy.accounts.title}
            </h1>
            <p className="max-w-2xl text-sm leading-relaxed text-[#615767]">
              {mode === "SANDBOX"
                ? copy.accounts.subtitleSandbox
                : copy.accounts.subtitleLive}
            </p>
          </div>

          {/* Connect CTA */}
          {mode !== "DISABLED" && canConnect && (
            <div className="flex flex-wrap items-center gap-2">
              {mode === "SANDBOX" ? (
                <>
                  <input
                    type="text"
                    value={sandboxUsername}
                    onChange={(e) => setSandboxUsername(e.target.value)}
                    placeholder={copy.accounts.sandboxPlaceholder}
                    aria-label={copy.accounts.sandboxAriaLabel}
                    data-testid="sandbox-username-input"
                    className="min-h-10 rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs text-[#211b29] placeholder:text-[#9c91a4] focus:border-[#211b29] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleConnectSandbox()}
                    disabled={pendingAction === "connect_sandbox"}
                    data-testid="connect-sandbox-btn"
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer"
                  >
                    {pendingAction === "connect_sandbox" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {copy.accounts.connectSandbox}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleConnectLiveOAuth()}
                  disabled={pendingAction === "connect_live"}
                  data-testid="connect-live-oauth-btn"
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer"
                >
                  {pendingAction === "connect_live" ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <InstagramGlyph className="h-3.5 w-3.5" />
                  )}
                  {copy.accounts.connectLive}
                </button>
              )}
            </div>
          )}
        </div>

        {!canConnect && canRead && (
          <div
            data-testid="member-readonly-notice"
            className="mt-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900"
          >
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            {copy.accounts.memberReadOnlyNotice}
          </div>
        )}

        {feedback && (
          <div
            role="status"
            data-testid="accounts-feedback-banner"
            className={`mt-4 flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs font-semibold ${
              feedback.type === "error"
                ? "border-rose-200 bg-rose-50 text-rose-800"
                : feedback.type === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-[#d6ccbe] bg-[#f5ede2] text-[#211b29]"
            }`}
          >
            {feedback.type === "error" ? (
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}
      </section>

      {/* Connected accounts grid */}
      {!canRead ? (
        <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 text-sm text-[#6b6172]">
          {copy.accounts.noPermission}
        </section>
      ) : accounts.length === 0 ? (
        <section
          data-testid="accounts-empty-state"
          className="rounded-2xl border border-dashed border-[#d6ccbe] bg-[#fffdf8] p-8 text-center"
        >
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-[#f5ede2] text-[#211b29]">
            <InstagramGlyph className="h-5 w-5" />
          </div>
          <h3 className="mt-3 font-editorial text-lg font-bold text-[#211b29]">
            {copy.accounts.emptyTitle}
          </h3>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#6b6172]">
            {mode === "SANDBOX"
              ? copy.accounts.emptyBodySandbox
              : copy.accounts.emptyBodyLive}
          </p>
        </section>
      ) : (
        <section className="grid gap-4 md:grid-cols-2">
          {accounts.map((acc) => {
            const isSelected = selectedAccount?.id === acc.id;
            const health = tokenHealthBadge(acc.tokenHealth, copy.accounts);
            const monogram = (acc.username || "IG").slice(0, 2).toUpperCase();
            return (
              <article
                key={acc.id}
                data-testid="ig-account-card"
                data-account-id={acc.id}
                data-username={acc.username}
                className={`rounded-2xl border bg-[#fffdf8] p-5 transition ${
                  isSelected
                    ? "border-[#f36b3f] ring-1 ring-[#f36b3f]/25"
                    : "border-[#e5dcd1]"
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      aria-hidden="true"
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#211b29] via-[#513757] to-[#f36b3f] text-sm font-black text-white"
                    >
                      {monogram}
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h3 className="text-sm font-extrabold text-[#211b29]">
                          @{acc.username}
                        </h3>
                        <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#5a5064]">
                          {acc.accountType}
                        </span>
                        <span className="rounded border border-[#e5dcd1] bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#6b6172]">
                          {acc.providerMode}
                        </span>
                      </div>
                      <p className="text-xs text-[#6b6172]">{acc.displayName}</p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      resetInspectorData();
                      setSelectedId(acc.id);
                    }}
                    data-testid="select-account-btn"
                    className={`min-h-8 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                      isSelected
                        ? "bg-[#f36b3f] text-white"
                        : "border border-[#d6ccbe] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                    }`}
                  >
                    {isSelected
                      ? copy.accounts.selectedBadge
                      : copy.accounts.inspectButton}
                  </button>
                </div>

                {/* Health & Webhook Badges */}
                <div className="mt-4 flex flex-wrap gap-1.5">
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${
                      acc.isPaused
                        ? "border-amber-200 bg-amber-50 text-amber-800"
                        : acc.status === "connected"
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : "border-rose-200 bg-rose-50 text-rose-800"
                    }`}
                  >
                    {acc.isPaused
                      ? copy.accounts.statusPaused
                      : t(copy.accounts.statusLabel, { status: acc.status })}
                  </span>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${health.tone}`}>
                    {health.label}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                      acc.webhookSubscribed
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-amber-200 bg-amber-50 text-amber-800"
                    }`}
                  >
                    {acc.webhookSubscribed
                      ? copy.accounts.webhookActive
                      : copy.accounts.webhookUnsubscribed}
                  </span>
                  {acc.waitingForEvents && (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                      {copy.accounts.waitingForEvents}
                    </span>
                  )}
                </div>

                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-[#6b6172]">
                  <div>
                    <dt className="font-semibold text-[#5e5466]">
                      {copy.accounts.expiresLabel}
                    </dt>
                    <dd className="text-[#211b29] tabular-nums">
                      {formatUtcDateTime(acc.tokenExpiresAt, locale)}
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold text-[#5e5466]">
                      {copy.accounts.lastWebhookLabel}
                    </dt>
                    <dd className="text-[#211b29] tabular-nums">
                      {formatUtcDateTime(acc.lastWebhookReceivedAt, locale)}
                    </dd>
                  </div>
                </dl>

                {acc.cooldownUntil && (
                  <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950 tabular-nums">
                    {t(copy.accounts.cooldownNotice, {
                      date: formatUtcDateTime(acc.cooldownUntil, locale),
                    })}
                    {acc.cooldownReason ? ` (${acc.cooldownReason})` : ""}
                  </p>
                )}

                {acc.lastErrorMessage && (
                  <p className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">
                    {acc.lastErrorCode ? `${acc.lastErrorCode}: ` : ""}
                    {acc.lastErrorMessage}
                  </p>
                )}

                {/* Per-account actions */}
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#efe7dc] pt-3">
                  {canManage && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleTogglePause(acc)}
                        disabled={pendingAction === `pause:${acc.id}`}
                        data-testid="toggle-pause-btn"
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                      >
                        {acc.isPaused ? (
                          <>
                            <Play className="h-3 w-3" aria-hidden="true" />{" "}
                            {copy.accounts.resumeAction}
                          </>
                        ) : (
                          <>
                            <Pause className="h-3 w-3" aria-hidden="true" />{" "}
                            {copy.accounts.pauseAction}
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleRefreshToken(acc)}
                        disabled={pendingAction === `refresh:${acc.id}`}
                        data-testid="refresh-token-btn"
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />{" "}
                        {copy.accounts.refreshAction}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleResubscribe(acc)}
                        disabled={pendingAction === `subscribe:${acc.id}`}
                        data-testid="resubscribe-webhook-btn"
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                      >
                        <Webhook className="h-3 w-3" aria-hidden="true" />{" "}
                        {copy.accounts.webhookAction}
                      </button>
                    </>
                  )}

                  {canConnect && (
                    <button
                      type="button"
                      onClick={() => void handleReconnect(acc)}
                      disabled={pendingAction === `reconnect:${acc.id}`}
                      data-testid="reconnect-btn"
                      className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                    >
                      {copy.accounts.reconnectAction}
                    </button>
                  )}

                  {canDisconnect && (
                    confirmDisconnectId === acc.id ? (
                      <div className="ml-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDisconnect(acc)}
                          disabled={pendingAction === `disconnect:${acc.id}`}
                          data-testid="confirm-disconnect-btn"
                          className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
                        >
                          {copy.accounts.confirmDisconnectAction}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnectId(null)}
                          className="inline-flex min-h-8 items-center rounded-lg border border-[#d6ccbe] bg-white px-2 py-1 text-[11px] font-semibold text-[#6b6172] cursor-pointer"
                        >
                          {copy.accounts.cancelAction}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnectId(acc.id)}
                        data-testid="disconnect-btn"
                        className="ml-auto inline-flex min-h-8 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden="true" />{" "}
                        {copy.accounts.disconnectAction}
                      </button>
                    )
                  )}
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Interactive account inspector tabs */}
      {selectedAccount && canRead && (
        <section
          data-testid="selected-account-inspector"
          className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e5dcd1] pb-4">
            <div className="space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#5e5466]">
                {t(copy.accounts.inspectorEyebrow, {
                  username: selectedAccount.username,
                })}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-editorial text-lg font-bold text-[#211b29]">
                  {copy.accounts.inspectorTitle}
                </h2>
                <Link
                  href="/dashboard/automation/inbox"
                  data-testid="accounts-open-inbox-link"
                  className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-[#dfd5c7] bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2]"
                >
                  <MessageSquare className="h-3 w-3" aria-hidden="true" />
                  {copy.accounts.openStandaloneInbox}
                </Link>
                <Link
                  href="/dashboard/automation/content"
                  data-testid="accounts-open-content-link"
                  className="inline-flex min-h-7 items-center gap-1 rounded-lg border border-[#dfd5c7] bg-white px-2.5 py-0.5 text-[11px] font-bold text-[#211b29] hover:bg-[#f5ede2]"
                >
                  <LayoutGrid className="h-3 w-3" aria-hidden="true" />
                  {copy.accounts.browseContent}
                </Link>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "inbox", label: copy.accounts.tabInbox, icon: MessageSquare },
                  { id: "media", label: copy.accounts.tabMedia, icon: ImageIcon },
                  {
                    id: "diagnostics",
                    label: copy.accounts.tabDiagnostics,
                    icon: Activity,
                  },
                  ...(selectedAccount.providerMode === "sandbox"
                    ? [
                        {
                          id: "simulator",
                          label: copy.accounts.tabSimulator,
                          icon: Sparkles,
                        },
                        {
                          id: "sandbox_log",
                          label: copy.accounts.tabSandboxLog,
                          icon: ShieldCheck,
                        },
                      ]
                    : []),
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`tab-${tab.id}`}
                    onClick={() => {
                      resetInspectorData();
                      setActiveTab(tab.id as ActiveTab);
                    }}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                      active
                        ? "bg-[#211b29] text-white"
                        : "border border-[#d6ccbe] bg-white text-[#5a5064] hover:bg-[#f5ede2]"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* INBOX TAB */}
          {activeTab === "inbox" && (
            <div className="mt-5 grid gap-4 md:grid-cols-[260px_1fr]">
              <div className="space-y-2 rounded-xl border border-[#e5dcd1] bg-white p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-extrabold text-[#211b29]">Conversations</span>
                  <button
                    type="button"
                    onClick={() => void loadConversations(selectedAccount.id)}
                    className="text-[11px] font-semibold text-[#5a5064] hover:text-[#211b29]"
                  >
                    Reload
                  </button>
                </div>
                {conversations.length === 0 ? (
                  <p className="py-4 text-xs text-[#5e5466]">
                    {pendingAction === "inbox"
                      ? "Loading threads..."
                      : "No conversations available yet."}
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {conversations.map((conv) => (
                      <button
                        key={conv.id}
                        type="button"
                        data-testid="inbox-conversation-item"
                        onClick={() => {
                          activeConvRef.current = conv.id;
                          setActiveConversationId(conv.id);
                          void loadMessages(selectedAccount.id, conv.id);
                        }}
                        className={`w-full rounded-lg border px-2.5 py-2 text-left transition ${
                          activeConversationId === conv.id
                            ? "border-[#f36b3f] bg-[#fdf5ef]"
                            : "border-[#efe7dc] bg-white hover:bg-[#f5ede2]"
                        }`}
                      >
                        <div className="text-xs font-bold text-[#211b29]">
                          @{conv.participant.username || conv.participant.id}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-[#6b6172]">
                          {conv.lastMessage || "Open thread"}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex flex-col justify-between rounded-xl border border-[#e5dcd1] bg-white p-4">
                <div className="space-y-2.5">
                  {inboxError && (
                    <div
                      data-testid="inbox-error-banner"
                      className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800"
                    >
                      {inboxError}
                    </div>
                  )}

                  {messages.length === 0 ? (
                    <p className="py-6 text-center text-xs text-[#5e5466]">
                      Select a conversation to view messages.
                    </p>
                  ) : (
                    <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                      {messages.map((msg) => (
                        <div
                          key={msg.id}
                          data-testid="inbox-message-item"
                          className={`rounded-xl px-3 py-2 text-xs ${
                            msg.fromSelf
                              ? "ml-8 bg-[#211b29] text-white"
                              : "mr-8 border border-[#e5dcd1] bg-[#f8f3ec] text-[#211b29]"
                          }`}
                        >
                          <p>{msg.text}</p>
                          <span
                            className={`mt-1 block text-[10px] ${
                              msg.fromSelf ? "text-white/70" : "text-[#5e5466]"
                            }`}
                          >
                            {msg.fromSelf ? "You" : "Contact"} · {formatDateTime(msg.createdAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {activeConversationId &&
                  canManage &&
                  conversations.some((c) => c.id === activeConversationId) && (
                  <form onSubmit={(e) => void handleSendReply(e)} className="mt-4 flex gap-2 border-t border-[#efe7dc] pt-3">
                    <input
                      type="text"
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      placeholder="Write a direct reply..."
                      aria-label="Direct reply text"
                      data-testid="inbox-reply-input"
                      className="min-h-10 flex-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={pendingAction === "send_reply" || !replyText.trim()}
                      data-testid="inbox-reply-send"
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-60"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      Send
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}

          {/* MEDIA FEED TAB */}
          {activeTab === "media" && (
            <div className="mt-5">
              {mediaItems.length === 0 ? (
                <p className="text-xs text-[#6b6172]">
                  {pendingAction === "media"
                    ? "Loading Instagram media..."
                    : "No posts returned for this account."}
                </p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {mediaItems.map((item) => (
                    <div
                      key={item.id}
                      data-testid="media-feed-item"
                      className="flex flex-col justify-between rounded-xl border border-[#e5dcd1] bg-white p-3.5"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#5a5064]">
                            {item.mediaType}
                          </span>
                          <span className="font-mono text-[10px] text-[#5e5466]">
                            {item.id}
                          </span>
                        </div>
                        <p className="mt-2 line-clamp-3 text-xs font-medium text-[#211b29]">
                          {item.caption || "(No caption)"}
                        </p>
                      </div>
                      <p className="mt-3 text-[11px] text-[#5e5466]">
                        {formatDateTime(item.publishedAt)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* DIAGNOSTICS TAB */}
          {activeTab === "diagnostics" && (
            <div className="mt-5 space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-[#6b6172]">
                  Verifies stored AEAD encryption, app credential configuration, provider connectivity,
                  and global webhook timing.
                </p>
                <button
                  type="button"
                  onClick={() => void loadDiagnostics(selectedAccount.id)}
                  disabled={pendingAction === "diagnostics"}
                  data-testid="run-diagnostics-btn"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Run diagnostics
                </button>
              </div>

              {diagnostics && (
                <div data-testid="diagnostics-report" className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <div className="rounded-xl border border-[#e5dcd1] bg-white p-3">
                      <div className="text-[11px] font-semibold text-[#5e5466]">App credentials</div>
                      <div className="mt-1 text-sm font-extrabold text-[#211b29]">
                        {diagnostics.appCredentials}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e5dcd1] bg-white p-3">
                      <div className="text-[11px] font-semibold text-[#5e5466]">Token decryption</div>
                      <div className="mt-1 text-sm font-extrabold text-[#211b29]">
                        {diagnostics.credentialDecryptionOk ? "OK (AEAD)" : "Failed"}
                        {diagnostics.needsKeyRotation ? " · Rotation pending" : ""}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e5dcd1] bg-white p-3">
                      <div className="text-[11px] font-semibold text-[#5e5466]">Provider probe</div>
                      <div className="mt-1 text-sm font-extrabold text-[#211b29]">
                        {diagnostics.apiReachable ? "Reachable" : diagnostics.apiErrorCode || "Unreachable"}
                      </div>
                    </div>
                    <div className="rounded-xl border border-[#e5dcd1] bg-white p-3">
                      <div className="text-[11px] font-semibold text-[#5e5466]">Webhook verified</div>
                      <div className="mt-1 text-sm font-extrabold text-[#211b29]">
                        {formatDateTime(
                          diagnostics.webhookGlobalStatus.verifiedAt ?? webhookStatus.verifiedAt
                        )}
                      </div>
                    </div>
                  </div>

                  {diagnostics.auditTrail.length > 0 && (
                    <div className="rounded-xl border border-[#e5dcd1] bg-white p-4">
                      <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#5a5064]">
                        Recent audit trail
                      </h4>
                      <ul className="mt-2 space-y-1.5 text-xs">
                        {diagnostics.auditTrail.slice(0, 8).map((entry) => (
                          <li
                            key={entry.id}
                            className="flex items-center justify-between border-b border-[#f3ece2] pb-1 last:border-b-0"
                          >
                            <span className="font-mono text-[11px] text-[#211b29]">
                              {entry.action}
                            </span>
                            <span className="text-[11px] text-[#5e5466]">
                              {formatDateTime(entry.createdAt)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              {webhookDiagError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-800">
                  {webhookDiagError}
                </div>
              )}

              {webhookDiag && (
                <div
                  data-testid="webhook-diagnostics-panel"
                  className="space-y-4 rounded-xl border border-[#e5dcd1] bg-white p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-xs font-extrabold uppercase tracking-wider text-[#5a5064]">
                        Webhook &amp; Queue Diagnostics ({webhookDiag.providerMode})
                      </h4>
                      <p className="mt-0.5 text-[11px] text-[#6b6172]">
                        Last webhook receipt: {formatDateTime(webhookDiag.lastWebhookReceivedAt)} ·
                        Channel verified: {formatDateTime(webhookDiag.channelWebhook.verifiedAt)}
                      </p>
                    </div>
                    {queueSummary && (
                      <span className="rounded-full border border-[#e5dcd1] bg-[#f8f3ec] px-2.5 py-0.5 text-[11px] font-semibold text-[#5a5064]">
                        Workers active: {queueSummary.workers.activeInboundWorkers}
                      </span>
                    )}
                  </div>

                  {webhookDiag.warnings.length > 0 && (
                    <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                      {webhookDiag.warnings.map((w) => (
                        <li key={w}>• {w}</li>
                      ))}
                    </ul>
                  )}

                  <div className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                    <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2.5">
                      <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Received</div>
                      <div data-testid="webhook-counter-received" className="mt-0.5 text-sm font-extrabold text-[#211b29]">
                        {webhookDiag.counters.received}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2.5">
                      <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Enqueued</div>
                      <div data-testid="webhook-counter-enqueued" className="mt-0.5 text-sm font-extrabold text-emerald-700">
                        {webhookDiag.counters.enqueued}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2.5">
                      <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Duplicates</div>
                      <div data-testid="webhook-counter-duplicates" className="mt-0.5 text-sm font-extrabold text-[#211b29]">
                        {webhookDiag.counters.duplicates}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2.5">
                      <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Ignored</div>
                      <div className="mt-0.5 text-sm font-extrabold text-[#6b6172]">
                        {webhookDiag.counters.ignored}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2.5">
                      <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Pending jobs</div>
                      <div data-testid="webhook-counter-pending" className="mt-0.5 text-sm font-extrabold text-[#211b29]">
                        {queueSummary?.inboundQueue.pendingTotal ?? webhookDiag.counters.pendingJobs}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2.5">
                      <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Failed / DLQ</div>
                      <div className="mt-0.5 text-sm font-extrabold text-rose-700">
                        {webhookDiag.counters.failedEvents} / {queueSummary?.inboundQueue.deadLetter ?? webhookDiag.counters.deadLetterJobs}
                      </div>
                    </div>
                  </div>

                  {queueSummary && (
                    <div className="grid gap-2 sm:grid-cols-5">
                      <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2">
                        <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Outbound ready</div>
                        <div className="mt-0.5 text-xs font-extrabold text-[#211b29]">
                          {queueSummary.outboundQueue.ready}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2">
                        <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Delayed</div>
                        <div className="mt-0.5 text-xs font-extrabold text-[#211b29]">
                          {queueSummary.outboundQueue.delayed}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2">
                        <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Sent</div>
                        <div className="mt-0.5 text-xs font-extrabold text-emerald-700">
                          {queueSummary.outboundQueue.sent}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2">
                        <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Outbound DLQ</div>
                        <div className="mt-0.5 text-xs font-extrabold text-rose-700">
                          {queueSummary.outboundQueue.deadLetter}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#efe7dc] bg-[#fffdf8] p-2">
                        <div className="text-[10px] font-semibold uppercase text-[#5e5466]">Unconfirmed</div>
                        <div className="mt-0.5 text-xs font-extrabold text-amber-800">
                          {queueSummary.outboundQueue.outcomeUnknown}
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <h5 className="text-[11px] font-extrabold uppercase tracking-wider text-[#5a5064]">
                      Recent sanitized inbound events
                    </h5>
                    {webhookDiag.recentEvents.length === 0 ? (
                      <p className="mt-2 text-xs text-[#5e5466]">
                        No inbound events recorded for this account yet.
                      </p>
                    ) : (
                      <div className="mt-2 space-y-1.5">
                        {webhookDiag.recentEvents.slice(0, 8).map((ev) => {
                          const summaryObj =
                            ev.payloadSummary &&
                            typeof ev.payloadSummary === "object" &&
                            !Array.isArray(ev.payloadSummary)
                              ? (ev.payloadSummary as Record<string, unknown>)
                              : {};
                          const preview =
                            typeof summaryObj.preview === "string"
                              ? summaryObj.preview
                              : null;
                          return (
                            <div
                              key={ev.id}
                              data-testid="webhook-recent-event-row"
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#efe7dc] bg-[#fffdf8] px-3 py-2 text-xs"
                            >
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#211b29]">
                                    {ev.eventKind}
                                  </span>
                                  <span className="font-semibold text-[#211b29]">
                                    {ev.status}
                                  </span>
                                  {ev.ignoreReason && (
                                    <span className="text-[11px] text-amber-800">
                                      ({ev.ignoreReason})
                                    </span>
                                  )}
                                  {ev.duplicateCount > 0 && (
                                    <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                                      +{ev.duplicateCount} dup
                                    </span>
                                  )}
                                </div>
                                {preview && (
                                  <p className="text-[11px] text-[#5a5064]">{preview}</p>
                                )}
                              </div>
                              <div className="text-right text-[10px] text-[#5e5466]">
                                <div className="font-mono">corr:{ev.correlationId.slice(0, 10)}</div>
                                <div>{formatDateTime(ev.receivedAt)}</div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SANDBOX SIMULATOR TAB */}
          {activeTab === "simulator" && selectedAccount.providerMode === "sandbox" && (
            <div className="mt-5 space-y-4">
              <form
                onSubmit={(e) => void handleSimulateEvent(e)}
                className="grid gap-3 rounded-xl border border-[#e5dcd1] bg-white p-4 sm:grid-cols-2"
              >
                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#5a5064]">
                    Event type
                  </label>
                  <select
                    value={simKind}
                    onChange={(e) =>
                      setSimKind(e.target.value as SandboxSimulatedEventKind)
                    }
                    data-testid="sim-kind-select"
                    className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
                  >
                    <option value="comment">Post Comment</option>
                    <option value="reel_comment">Reel Comment</option>
                    <option value="ad_comment">Ad Comment</option>
                    <option value="message">Direct Message</option>
                    <option value="story_reply">Story Reply</option>
                    <option value="postback">Button Postback</option>
                    <option value="quick_reply">Quick Reply Tap</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold uppercase text-[#5a5064]">
                    Fan @username
                  </label>
                  <input
                    type="text"
                    value={simUsername}
                    onChange={(e) => setSimUsername(e.target.value)}
                    placeholder="sandbox_fan (add 'nofollow' or 'windowclosed' to test gates)"
                    data-testid="sim-username-input"
                    className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold uppercase text-[#5a5064]">
                    Message / Comment text
                  </label>
                  <input
                    type="text"
                    value={simText}
                    onChange={(e) => setSimText(e.target.value)}
                    data-testid="sim-text-input"
                    className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
                  />
                </div>

                {(simKind === "postback" || simKind === "quick_reply") && (
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold uppercase text-[#5a5064]">
                      Postback payload token
                    </label>
                    <input
                      type="text"
                      value={simPostbackPayload}
                      onChange={(e) => setSimPostbackPayload(e.target.value)}
                      data-testid="sim-postback-input"
                      placeholder="FOLLOW_CHECK:rule_1"
                      className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
                    />
                  </div>
                )}

                {(simKind === "comment" ||
                  simKind === "reel_comment" ||
                  simKind === "ad_comment") &&
                  mediaItems.length > 0 && (
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold uppercase text-[#5a5064]">
                      Target media post
                    </label>
                    <select
                      value={simMediaId}
                      onChange={(e) => setSimMediaId(e.target.value)}
                      className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
                    >
                      {mediaItems.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.mediaType} · {m.caption || m.id}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {simKind === "message" && (
                  <label className="flex items-center gap-2 text-xs text-[#211b29] sm:col-span-2">
                    <input
                      type="checkbox"
                      checked={simIsStoryReply}
                      onChange={(e) => setSimIsStoryReply(e.target.checked)}
                    />
                    Simulate as Instagram Story reply
                  </label>
                )}

                <label className="flex items-center gap-2 text-xs text-[#211b29] sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={simDuplicateReplay}
                    onChange={(e) => setSimDuplicateReplay(e.target.checked)}
                    data-testid="sim-duplicate-checkbox"
                  />
                  Test duplicate redelivery (submit exact same webhook event twice)
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2">
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setSimKind("message");
                        setSimUsername("windowclosed_user");
                        setSimText("Can I still get the PDF?");
                      }}
                      className="rounded border border-[#d6ccbe] bg-[#f5ede2] px-2 py-1 font-semibold text-[#211b29]"
                    >
                      Preset: 24h window closed
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSimKind("comment");
                        setSimUsername("nofollow_visitor");
                        setSimText("GUIDE");
                      }}
                      className="rounded border border-[#d6ccbe] bg-[#f5ede2] px-2 py-1 font-semibold text-[#211b29]"
                    >
                      Preset: Non-follower comment
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {permissions.has("automations.write") && (
                      <button
                        type="button"
                        onClick={() => void handleRunSandboxWorkers()}
                        disabled={pendingAction === "workers"}
                        data-testid="sim-run-workers-btn"
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60"
                      >
                        {pendingAction === "workers" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Process Sandbox Queues
                      </button>
                    )}

                    {canManage && (
                      <button
                        type="submit"
                        disabled={pendingAction === "simulate" || !simText.trim()}
                        data-testid="sim-submit-btn"
                        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-60"
                      >
                        {pendingAction === "simulate" ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        Simulate inbound event
                      </button>
                    )}
                  </div>
                </div>
              </form>

              {simResult && (
                <div
                  data-testid="sim-result-banner"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
                >
                  <span>
                    Recorded sandbox {simResult.parsedKind} event ({simResult.inboundEventId})
                    {simResult.jobId ? ` · queue job ${simResult.jobId}` : ""}
                    {simResult.duplicate
                      ? ` · duplicate suppressed (${simResult.duplicateCount}x)`
                      : ""}
                    .
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href="/dashboard/automation/activity"
                      className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-bold text-emerald-900 hover:bg-emerald-100"
                    >
                      View Activity
                    </Link>
                    <Link
                      href="/dashboard/automation/contacts"
                      className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-bold text-emerald-900 hover:bg-emerald-100"
                    >
                      View Contacts
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        const targetConvId = simResult.conversationId;
                        resetInspectorData();
                        activeConvRef.current = targetConvId;
                        setActiveConversationId(targetConvId);
                        setActiveTab("inbox");
                      }}
                      className="rounded-lg bg-emerald-700 px-3 py-1.5 font-bold text-white"
                    >
                      Open Inbox thread
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SANDBOX ACTIVITY LOG TAB */}
          {activeTab === "sandbox_log" && selectedAccount.providerMode === "sandbox" && (
            <div className="mt-5">
              {sandboxLog.length === 0 ? (
                <p className="text-xs text-[#6b6172]">
                  {pendingAction === "sandbox_log"
                    ? "Loading sandbox activity log..."
                    : "No sandbox message events recorded yet."}
                </p>
              ) : (
                <div className="space-y-2">
                  {sandboxLog.map((entry) => (
                    <div
                      key={entry.id}
                      data-testid="sandbox-log-row"
                      className="rounded-xl border border-[#e5dcd1] bg-white p-3 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold uppercase text-[#211b29]">
                          {entry.direction} · {entry.kind}
                          {entry.recipient_username
                            ? ` (@${entry.recipient_username})`
                            : entry.recipient_external_id
                              ? ` (${entry.recipient_external_id})`
                              : ""}
                        </span>
                        <span className="text-[11px] text-[#5e5466]">
                          {formatDateTime(entry.created_at)}
                        </span>
                      </div>
                      <p className="mt-1 text-[#211b29]">
                        {entry.message_text || "(Structured payload)"}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Collapsible Meta Developer Setup Checklist */}
      <details
        data-testid="meta-setup-checklist"
        className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5"
      >
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-extrabold text-[#211b29]">
          <span>Meta Developer Configuration Checklist (Instagram Login)</span>
          <ChevronDown className="h-4 w-4 text-[#6b6172]" aria-hidden="true" />
        </summary>
        <div className="mt-4 space-y-3 border-t border-[#efe7dc] pt-4 text-xs text-[#5a5064]">
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-medium text-amber-900">
            Important: Under Meta App Dashboard → Instagram → API setup with Instagram login,
            always copy the <strong>Instagram App ID</strong> and{" "}
            <strong>Instagram App Secret</strong> into <code>INSTAGRAM_APP_ID</code> and{" "}
            <code>INSTAGRAM_APP_SECRET</code> — do not confuse them with the parent Facebook App
            ID.
          </p>
          <div className="space-y-2">
            {setupEndpoints.map((item) => (
              <div
                key={item.key}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#e5dcd1] bg-white px-3 py-2"
              >
                <div>
                  <div className="text-[11px] font-bold text-[#211b29]">{item.label}</div>
                  <code className="text-[11px] text-[#6b6172]">{item.value}</code>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyUrl(item.key, item.value)}
                  className="inline-flex min-h-8 items-center gap-1 rounded border border-[#d6ccbe] bg-[#f5ede2] px-2.5 py-1 text-[11px] font-bold text-[#211b29]"
                >
                  {copiedUrlKey === item.key ? (
                    <>
                      <Check className="h-3 w-3" aria-hidden="true" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" /> Copy
                    </>
                  )}
                </button>
              </div>
            ))}
          </div>
          <p className="text-[11px] text-[#5e5466]">
            Required Instagram Login scopes:{" "}
            <code>
              instagram_business_basic, instagram_business_manage_comments,
              instagram_business_manage_messages
            </code>
            .
          </p>
        </div>
      </details>
    </div>
  );
}
