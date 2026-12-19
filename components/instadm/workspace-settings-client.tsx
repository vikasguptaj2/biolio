"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Layers,
  LogOut,
  Plug,
  RefreshCw,
  Settings,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import type { BufferStatusDto } from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type {
  AuditLogItemDto,
  AuditLogPageDto,
} from "@/lib/server/instadm/audit/core";
import type { InstadmNotificationPreferencesDto } from "@/lib/server/instadm/notifications/core";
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

interface WorkspaceSettingsClientProps {
  snapshot: InstadmAccessSnapshot;
  bufferStatus: BufferStatusDto;
  canReadAudit: boolean;
  initialAuditPage: AuditLogPageDto;
  initialNotificationPreferences?: InstadmNotificationPreferencesDto | null;
  mailConfigured?: boolean;
}

const AUDIT_PREFIX_OPTIONS = [
  "all",
  "automation",
  "channel",
  "member",
  "workspace",
  "buffer",
  "inbox",
] as const;

export function WorkspaceSettingsClient({
  snapshot,
  bufferStatus,
  canReadAudit,
  initialAuditPage,
  initialNotificationPreferences = null,
  mailConfigured = false,
}: WorkspaceSettingsClientProps) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const { locale, messages } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;
  const activeWsId = activeWs?.id ?? "";

  const canRename = Boolean(activeWs?.permissions.includes("workspace.update"));
  const canDeleteTeam =
    Boolean(activeWs?.permissions.includes("workspace.delete")) &&
    activeWs?.workspaceKind === "team";

  const [wsName, setWsName] = useState(activeWs?.name ?? "");
  const [savingName, setSavingName] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);

  const [notifLocale, setNotifLocale] = useState<"en" | "es">(
    initialNotificationPreferences?.locale ?? (locale === "es" ? "es" : "en")
  );
  const [notifTokenExpiring, setNotifTokenExpiring] = useState<boolean>(
    initialNotificationPreferences?.tokenExpiringEnabled ?? true
  );
  const [notifDisconnected, setNotifDisconnected] = useState<boolean>(
    initialNotificationPreferences?.channelDisconnectedEnabled ?? true
  );
  const [notifCriticalFailure, setNotifCriticalFailure] = useState<boolean>(
    initialNotificationPreferences?.criticalFailureEnabled ?? true
  );
  const [notifWeeklyDigest, setNotifWeeklyDigest] = useState<boolean>(
    initialNotificationPreferences?.weeklyDigestEnabled ?? false
  );
  const [savingNotifications, setSavingNotifications] = useState(false);

  const [auditItems, setAuditItems] = useState<AuditLogItemDto[]>(
    initialAuditPage.items
  );
  const [auditCursor, setAuditCursor] = useState<string | null>(
    initialAuditPage.nextCursor
  );
  const [auditHasMore, setAuditHasMore] = useState<boolean>(
    initialAuditPage.hasMore
  );
  const [auditFilter, setAuditFilter] = useState<string>("all");
  const [loadingAudit, setLoadingAudit] = useState(false);
  const [loadingMoreAudit, setLoadingMoreAudit] = useState(false);
  const [auditError, setAuditError] = useState<string | null>(null);

  const auditAbortRef = useRef<AbortController | null>(null);
  const auditSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      auditAbortRef.current?.abort();
    };
  }, []);

  async function handleSaveName(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || !canRename || !wsName.trim() || savingName) return;
    setSavingName(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instadm/workspaces/${activeWs.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: wsName.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, messages.errors.generic).text,
        });
        return;
      }
      setFeedback({
        type: "success",
        text: messages.settings.nameSavedSuccess,
      });
      if (canReadAudit) {
        void fetchAuditLogs({ prefix: auditFilter, append: false });
      }
      router.refresh();
    } catch {
      setFeedback({ type: "error", text: messages.errors.network });
    } finally {
      setSavingName(false);
    }
  }

  async function fetchAuditLogs(opts: {
    prefix: string;
    cursor?: string | null;
    append: boolean;
  }) {
    if (!activeWsId || !canReadAudit) return;
    auditAbortRef.current?.abort();
    const controller = new AbortController();
    auditAbortRef.current = controller;
    const seq = ++auditSeqRef.current;

    if (opts.append) {
      setLoadingMoreAudit(true);
    } else {
      setLoadingAudit(true);
    }
    setAuditError(null);

    try {
      const qs = new URLSearchParams({ limit: "25" });
      if (opts.prefix && opts.prefix !== "all") {
        qs.set("action", opts.prefix);
      }
      if (opts.cursor) {
        qs.set("cursor", opts.cursor);
      }
      const res = await fetch(
        `/api/instadm/workspaces/${encodeURIComponent(activeWsId)}/audit?${qs.toString()}`,
        { cache: "no-store", signal: controller.signal }
      );
      const body = (await res.json().catch(() => ({}))) as Partial<AuditLogPageDto>;
      if (seq !== auditSeqRef.current || controller.signal.aborted) return;
      if (!res.ok || !Array.isArray(body.items)) {
        setAuditError(extractApiError(body, messages.errors.generic).text);
        return;
      }

      if (opts.append) {
        setAuditItems((prev) => {
          const seen = new Set(prev.map((i) => i.id));
          const merged = [...prev];
          for (const item of body.items!) {
            if (!seen.has(item.id)) merged.push(item);
          }
          return merged;
        });
      } else {
        setAuditItems(body.items);
      }
      setAuditCursor(body.nextCursor ?? null);
      setAuditHasMore(Boolean(body.hasMore));
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (seq === auditSeqRef.current) {
        setAuditError(messages.errors.network);
      }
    } finally {
      if (seq === auditSeqRef.current) {
        setLoadingAudit(false);
        setLoadingMoreAudit(false);
      }
    }
  }

  async function handleSaveNotifications(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWs || savingNotifications) return;
    setSavingNotifications(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/instadm/settings/notifications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: activeWs.id,
          locale: notifLocale,
          tokenExpiringEnabled: notifTokenExpiring,
          channelDisconnectedEnabled: notifDisconnected,
          criticalFailureEnabled: notifCriticalFailure,
          weeklyDigestEnabled: notifWeeklyDigest,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, messages.errors.generic).text,
        });
        return;
      }
      setFeedback({
        type: "success",
        text: messages.settings.notificationsSavedSuccess,
      });
      if (canReadAudit) {
        void fetchAuditLogs({ prefix: auditFilter, append: false });
      }
      router.refresh();
    } catch {
      setFeedback({ type: "error", text: messages.errors.network });
    } finally {
      setSavingNotifications(false);
    }
  }

  async function handleLeaveWorkspace() {
    if (!activeWs || lifecycleBusy) return;
    setLifecycleBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instadm/workspaces/${activeWs.id}/leave`, {
        method: "POST",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, messages.errors.generic).text,
        });
        return;
      }
      setConfirmLeave(false);
      router.push("/dashboard/automation/workspaces");
      router.refresh();
    } catch {
      setFeedback({ type: "error", text: messages.errors.network });
    } finally {
      setLifecycleBusy(false);
    }
  }

  async function handleCloseTeamWorkspace() {
    if (!activeWs || !canDeleteTeam || lifecycleBusy) return;
    setLifecycleBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/instadm/workspaces/${activeWs.id}`, {
        method: "DELETE",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, messages.errors.generic).text,
        });
        return;
      }
      setConfirmClose(false);
      router.push("/dashboard/automation/workspaces");
      router.refresh();
    } catch {
      setFeedback({ type: "error", text: messages.errors.network });
    } finally {
      setLifecycleBusy(false);
    }
  }

  function renderFilterLabel(prefix: string): string {
    switch (prefix) {
      case "automation":
        return messages.settings.auditFilterAutomation;
      case "channel":
        return messages.settings.auditFilterChannel;
      case "member":
        return messages.settings.auditFilterMember;
      case "workspace":
        return messages.settings.auditFilterWorkspace;
      case "buffer":
        return messages.settings.auditFilterBuffer;
      case "inbox":
        return messages.settings.auditFilterInbox;
      default:
        return messages.settings.auditFilterAll;
    }
  }

  if (!activeWs) {
    return (
      <div className="space-y-6">
        <InstadmPageHeader
          title={messages.settings.pageTitle}
          subtitle={messages.settings.pageSubtitle}
        />
        <InstadmEmptyState
          icon={<Settings className="h-6 w-6 text-[#6b606e]" />}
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
        title={messages.settings.pageTitle}
        subtitle={messages.settings.pageSubtitle}
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      {feedback && (
        <div
          role="status"
          data-testid="settings-feedback-banner"
          className={`flex items-start gap-2 rounded-xl border p-3.5 text-xs font-semibold ${
            feedback.type === "error"
              ? "border-[#f5c2c7] bg-[#fce8df] text-[#842029]"
              : feedback.type === "success"
                ? "border-[#b5dfd2] bg-[#e4f1eb] text-[#175948]"
                : "border-[#dcd2c5] bg-[#fffdf8] text-[#211b29]"
          }`}
        >
          {feedback.type === "error" ? (
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* General & Quick Links Grid */}
      <div className="grid gap-5 lg:grid-cols-3">
        <section className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4 lg:col-span-2">
          <div>
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              {messages.settings.generalTitle}
            </h2>
            <p className="mt-1 text-xs text-[#615767]">
              {messages.settings.generalSubtitle}
            </p>
          </div>

          <form onSubmit={(e) => void handleSaveName(e)} className="space-y-3">
            <div>
              <label
                htmlFor="settings-workspace-name"
                className="block text-xs font-bold text-[#211b29] mb-1.5"
              >
                {messages.settings.workspaceNameLabel}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  id="settings-workspace-name"
                  data-testid="settings-workspace-name-input"
                  type="text"
                  maxLength={80}
                  required
                  value={wsName}
                  disabled={!hydrated || !canRename || savingName}
                  onChange={(e) => setWsName(e.target.value)}
                  className="min-h-10 min-w-0 w-full sm:w-auto sm:min-w-60 flex-1 rounded-xl border border-[#d6ccbe] bg-white px-3.5 py-2 text-xs text-[#211b29] disabled:bg-[#f4efe7] disabled:text-[#6b606e]"
                />
                {canRename && (
                  <button
                    type="submit"
                    data-testid="settings-save-name-btn"
                    disabled={
                      !hydrated ||
                      savingName ||
                      !wsName.trim() ||
                      wsName.trim() === activeWs.name
                    }
                    className="inline-flex min-h-10 items-center rounded-xl bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
                  >
                    {savingName
                      ? messages.common.saving
                      : messages.settings.saveNameButton}
                  </button>
                )}
              </div>
              {!canRename && (
                <p className="mt-1.5 text-[11px] text-[#6b606e]">
                  {messages.settings.readOnlyRenameHint}
                </p>
              )}
            </div>
          </form>

          <dl className="grid gap-3 border-t border-[#efe7dc] pt-4 text-xs sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase text-[#6b606e]">
                {messages.settings.workspaceKindLabel}
              </dt>
              <dd className="mt-1 font-bold uppercase text-[#211b29]">
                {activeWs.workspaceKind}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase text-[#6b606e]">
                {messages.settings.roleLabel}
              </dt>
              <dd className="mt-1 font-bold text-[#211b29]">
                {activeWs.displayRole}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] font-bold uppercase text-[#6b606e]">
                {messages.settings.workspaceIdLabel}
              </dt>
              <dd className="mt-1 truncate font-mono text-[11px] text-[#4f445c]">
                {activeWs.id}
              </dd>
            </div>
          </dl>
        </section>

        <div className="min-w-0 space-y-5">
          {/* Quick Links */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              {messages.settings.quickLinksTitle}
            </h2>
            <div className="space-y-2 text-xs">
              <Link
                href="/dashboard/automation/team"
                className="flex items-center justify-between rounded-xl border border-[#e5dcd1] bg-white px-3.5 py-2.5 font-bold text-[#211b29] hover:bg-[#f5ede2]"
              >
                <span className="inline-flex items-center gap-2">
                  <Users className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
                  {messages.settings.manageTeamLink}
                </span>
                <span>&rarr;</span>
              </Link>
              <Link
                href="/dashboard/automation/workspaces"
                className="flex items-center justify-between rounded-xl border border-[#e5dcd1] bg-white px-3.5 py-2.5 font-bold text-[#211b29] hover:bg-[#f5ede2]"
              >
                <span className="inline-flex items-center gap-2">
                  <Layers className="h-3.5 w-3.5 text-[#211b29]" aria-hidden="true" />
                  {messages.settings.switchWorkspaceLink}
                </span>
                <span>&rarr;</span>
              </Link>
              <Link
                href="/dashboard/settings"
                className="flex items-center justify-between rounded-xl border border-[#e5dcd1] bg-white px-3.5 py-2.5 font-bold text-[#211b29] hover:bg-[#f5ede2]"
              >
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#277a67]" aria-hidden="true" />
                  {messages.settings.accountSecurityLink}
                </span>
                <span>&rarr;</span>
              </Link>
            </div>
          </section>

          {/* Buffer Summary */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-editorial text-lg font-bold text-[#211b29]">
                {messages.settings.bufferTitle}
              </h2>
              <InstadmStatusPill
                tone={bufferStatus.connected ? "success" : "neutral"}
              >
                {bufferStatus.connected
                  ? messages.settings.bufferConnectedBadge
                  : messages.settings.bufferNotConnectedBadge}
              </InstadmStatusPill>
            </div>
            {bufferStatus.connected && (
              <dl className="grid grid-cols-2 gap-2 text-[11px]">
                <div>
                  <dt className="font-bold uppercase text-[#6b606e]">
                    {messages.settings.bufferOrgLabel}
                  </dt>
                  <dd className="mt-0.5 font-semibold text-[#211b29]">
                    {bufferStatus.organizationName ||
                      bufferStatus.organizationId ||
                      "—"}
                  </dd>
                </div>
                <div>
                  <dt className="font-bold uppercase text-[#6b606e]">
                    {messages.settings.bufferLastSyncLabel}
                  </dt>
                  <dd className="mt-0.5 text-[#3a3040] tabular-nums">
                    {formatUtcDateTime(bufferStatus.lastSyncedAt, locale)}
                  </dd>
                </div>
              </dl>
            )}
            <Link
              href="/dashboard/automation/integrations"
              className="inline-flex min-h-9 w-full items-center justify-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
            >
              <Plug className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
              {messages.settings.manageBufferLink}
            </Link>
          </section>
        </div>
      </div>

      {/* Operational Email Notifications */}
      <section
        aria-labelledby="settings-notifications-heading"
        className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4"
      >
        <div>
          <h2
            id="settings-notifications-heading"
            className="font-editorial text-xl font-bold text-[#211b29]"
          >
            {messages.settings.notificationsTitle}
          </h2>
          <p className="mt-1 text-xs text-[#615767]">
            {messages.settings.notificationsSubtitle}
          </p>
        </div>

        <p className="rounded-xl border border-[#e5dcd1] bg-[#f7f3ec] px-3.5 py-2.5 text-xs text-[#5e5466]">
          {mailConfigured
            ? messages.settings.notificationsEmailConfiguredNote
            : messages.settings.notificationsEmailUnconfiguredNote}
        </p>

        <form onSubmit={(e) => void handleSaveNotifications(e)} className="space-y-4">
          <div className="max-w-xs">
            <label
              htmlFor="settings-notif-locale"
              className="block text-xs font-bold text-[#211b29] mb-1.5"
            >
              {messages.settings.notificationsLanguageLabel}
            </label>
            <select
              id="settings-notif-locale"
              data-testid="settings-notif-locale-select"
              value={notifLocale}
              disabled={!hydrated || savingNotifications}
              onChange={(e) =>
                setNotifLocale(e.target.value === "es" ? "es" : "en")
              }
              className="min-h-10 w-full rounded-xl border border-[#d6ccbe] bg-white px-3 py-2 text-xs text-[#211b29] cursor-pointer disabled:opacity-60"
            >
              <option value="en">{messages.common.languageEnglish}</option>
              <option value="es">{messages.common.languageSpanish}</option>
            </select>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label
              htmlFor="settings-notif-token-expiring"
              className="flex items-start gap-2.5 rounded-xl border border-[#e5dcd1] bg-white p-3 text-xs cursor-pointer"
            >
              <input
                id="settings-notif-token-expiring"
                data-testid="settings-notif-token-expiring-toggle"
                type="checkbox"
                checked={notifTokenExpiring}
                disabled={!hydrated || savingNotifications}
                onChange={(e) => setNotifTokenExpiring(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#d6ccbe] accent-[#211b29]"
              />
              <span>
                <span className="block font-bold text-[#211b29]">
                  {messages.settings.notificationsTokenExpiringLabel}
                </span>
                <span className="mt-0.5 block text-[#615767]">
                  {messages.settings.notificationsTokenExpiringDesc}
                </span>
              </span>
            </label>

            <label
              htmlFor="settings-notif-disconnected"
              className="flex items-start gap-2.5 rounded-xl border border-[#e5dcd1] bg-white p-3 text-xs cursor-pointer"
            >
              <input
                id="settings-notif-disconnected"
                data-testid="settings-notif-disconnected-toggle"
                type="checkbox"
                checked={notifDisconnected}
                disabled={!hydrated || savingNotifications}
                onChange={(e) => setNotifDisconnected(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#d6ccbe] accent-[#211b29]"
              />
              <span>
                <span className="block font-bold text-[#211b29]">
                  {messages.settings.notificationsChannelDisconnectedLabel}
                </span>
                <span className="mt-0.5 block text-[#615767]">
                  {messages.settings.notificationsChannelDisconnectedDesc}
                </span>
              </span>
            </label>

            <label
              htmlFor="settings-notif-critical"
              className="flex items-start gap-2.5 rounded-xl border border-[#e5dcd1] bg-white p-3 text-xs cursor-pointer"
            >
              <input
                id="settings-notif-critical"
                data-testid="settings-notif-critical-toggle"
                type="checkbox"
                checked={notifCriticalFailure}
                disabled={!hydrated || savingNotifications}
                onChange={(e) => setNotifCriticalFailure(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#d6ccbe] accent-[#211b29]"
              />
              <span>
                <span className="block font-bold text-[#211b29]">
                  {messages.settings.notificationsCriticalFailureLabel}
                </span>
                <span className="mt-0.5 block text-[#615767]">
                  {messages.settings.notificationsCriticalFailureDesc}
                </span>
              </span>
            </label>

            <label
              htmlFor="settings-notif-digest"
              className="flex items-start gap-2.5 rounded-xl border border-[#e5dcd1] bg-white p-3 text-xs cursor-pointer"
            >
              <input
                id="settings-notif-digest"
                data-testid="settings-notif-digest-toggle"
                type="checkbox"
                checked={notifWeeklyDigest}
                disabled={!hydrated || savingNotifications}
                onChange={(e) => setNotifWeeklyDigest(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#d6ccbe] accent-[#211b29]"
              />
              <span>
                <span className="block font-bold text-[#211b29]">
                  {messages.settings.notificationsWeeklyDigestLabel}
                </span>
                <span className="mt-0.5 block text-[#615767]">
                  {messages.settings.notificationsWeeklyDigestDesc}
                </span>
              </span>
            </label>
          </div>

          <div>
            <button
              type="submit"
              data-testid="settings-notif-save-btn"
              disabled={!hydrated || savingNotifications}
              className="inline-flex min-h-10 items-center rounded-xl bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
            >
              {savingNotifications
                ? messages.common.saving
                : messages.settings.notificationsSaveButton}
            </button>
          </div>
        </form>
      </section>

      {/* RBAC-Gated Workspace Audit Log */}
      <section
        aria-labelledby="settings-audit-heading"
        className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2
              id="settings-audit-heading"
              className="font-editorial text-xl font-bold text-[#211b29]"
            >
              {messages.settings.auditTitle}
            </h2>
            <p className="mt-1 text-xs text-[#615767]">
              {messages.settings.auditSubtitle}
            </p>
          </div>
          {canReadAudit && (
            <button
              type="button"
              data-testid="settings-audit-refresh-btn"
              disabled={!hydrated || loadingAudit}
              onClick={() =>
                void fetchAuditLogs({ prefix: auditFilter, append: false })
              }
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingAudit ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              {messages.common.refresh}
            </button>
          )}
        </div>

        {!canReadAudit ? (
          <div
            data-testid="settings-audit-restricted"
            className="flex items-center gap-2 rounded-xl border border-[#e3c78d] bg-[#f8efd9] p-4 text-xs font-semibold text-[#573e09]"
          >
            <Shield className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{messages.settings.auditRestrictedNote}</span>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5" role="group">
              {AUDIT_PREFIX_OPTIONS.map((prefix) => (
                <button
                  key={prefix}
                  type="button"
                  data-testid={`settings-audit-filter-${prefix}`}
                  disabled={!hydrated || loadingAudit}
                  aria-pressed={auditFilter === prefix}
                  onClick={() => {
                    setAuditFilter(prefix);
                    void fetchAuditLogs({ prefix, append: false });
                  }}
                  className={`min-h-8 rounded-lg px-3 py-1 text-xs font-bold cursor-pointer ${
                    auditFilter === prefix
                      ? "bg-[#211b29] text-white"
                      : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                  }`}
                >
                  {renderFilterLabel(prefix)}
                </button>
              ))}
            </div>

            {auditError && (
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-900"
              >
                {auditError}
              </div>
            )}

            {auditItems.length === 0 ? (
              <p className="rounded-xl border border-[#efe7dc] bg-white p-6 text-center text-xs text-[#615767]">
                {loadingAudit
                  ? messages.common.loading
                  : messages.settings.auditEmpty}
              </p>
            ) : (
              <div className="space-y-3">
                <div className="overflow-x-auto rounded-xl border border-[#e5dcd1] bg-white">
                  <table
                    data-testid="settings-audit-table"
                    className="min-w-full divide-y divide-[#efe7dc] text-left text-xs"
                  >
                    <thead className="bg-[#f7f1e8] text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                      <tr>
                        <th className="px-4 py-2.5">
                          {messages.settings.auditColTime}
                        </th>
                        <th className="px-4 py-2.5">
                          {messages.settings.auditColActor}
                        </th>
                        <th className="px-4 py-2.5">
                          {messages.settings.auditColEvent}
                        </th>
                        <th className="px-4 py-2.5">
                          {messages.settings.auditColDetails}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#efe7dc]">
                      {auditItems.map((entry) => {
                        const summary =
                          messages.settings.auditSummaries[entry.summaryKey] ??
                          messages.settings.auditSummaries.generic;
                        const actorDisplay =
                          entry.actor.fullName ||
                          entry.actor.email ||
                          messages.settings.auditSystemActor;
                        const metaEntries = Object.entries(entry.metadata).slice(
                          0,
                          4
                        );
                        return (
                          <tr key={entry.id} data-testid="settings-audit-row">
                            <td className="whitespace-nowrap px-4 py-2.5 text-[11px] text-[#5a5064] tabular-nums">
                              {formatUtcDateTime(entry.createdAt, locale)}
                            </td>
                            <td className="px-4 py-2.5 font-semibold text-[#211b29]">
                              {actorDisplay}
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="font-bold text-[#211b29]">
                                {summary}
                              </div>
                              <code className="font-mono text-[10px] text-[#7c727e]">
                                {entry.action}
                              </code>
                            </td>
                            <td className="px-4 py-2.5">
                              <div className="flex flex-wrap gap-1.5">
                                {entry.targetType && (
                                  <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-semibold text-[#4f445c]">
                                    {entry.targetType}
                                  </span>
                                )}
                                {metaEntries.map(([k, v]) => (
                                  <span
                                    key={k}
                                    className="rounded border border-[#e5dcd1] bg-[#fffdf8] px-1.5 py-0.5 text-[10px] text-[#4f445c]"
                                  >
                                    {k}: {String(v)}
                                  </span>
                                ))}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {auditHasMore && auditCursor && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      data-testid="settings-audit-load-more"
                      disabled={!hydrated || loadingMoreAudit}
                      onClick={() =>
                        void fetchAuditLogs({
                          prefix: auditFilter,
                          cursor: auditCursor,
                          append: true,
                        })
                      }
                      className="inline-flex min-h-9 items-center rounded-xl border border-[#dfd5c7] bg-white px-4 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60 cursor-pointer"
                    >
                      {loadingMoreAudit
                        ? messages.common.loading
                        : messages.settings.auditLoadMore}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* Danger / Lifecycle Section */}
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
        <h2 className="font-editorial text-lg font-bold text-[#211b29]">
          {messages.settings.dangerTitle}
        </h2>
        <p className="text-xs text-[#615767]">
          {activeWs.workspaceKind === "team"
            ? messages.settings.dangerBodyTeam
            : messages.settings.dangerBodyPersonal}
        </p>

        {activeWs.workspaceKind === "team" && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {confirmLeave ? (
              <>
                <button
                  type="button"
                  disabled={!hydrated || lifecycleBusy}
                  onClick={() => void handleLeaveWorkspace()}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#211b29] px-3.5 py-1.5 text-xs font-bold text-white cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  {messages.settings.leaveButton}
                </button>
                <button
                  type="button"
                  disabled={!hydrated}
                  onClick={() => setConfirmLeave(false)}
                  className="min-h-9 rounded-xl border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] cursor-pointer"
                >
                  {messages.common.cancel}
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={!hydrated}
                onClick={() => setConfirmLeave(true)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-white px-3.5 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                {messages.settings.leaveButton}
              </button>
            )}

            {canDeleteTeam &&
              (confirmClose ? (
                <>
                  <button
                    type="button"
                    disabled={!hydrated || lifecycleBusy}
                    onClick={() => void handleCloseTeamWorkspace()}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-rose-700 px-3.5 py-1.5 text-xs font-bold text-white cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {messages.settings.confirmCloseButton}
                  </button>
                  <button
                    type="button"
                    disabled={!hydrated}
                    onClick={() => setConfirmClose(false)}
                    className="min-h-9 rounded-xl border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] cursor-pointer"
                  >
                    {messages.common.cancel}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={!hydrated}
                  onClick={() => setConfirmClose(true)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-1.5 text-xs font-bold text-rose-800 hover:bg-rose-100 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {messages.settings.closeWorkspaceButton}
                </button>
              ))}
          </div>
        )}
      </section>
    </div>
  );
}
