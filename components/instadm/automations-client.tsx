"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  Copy,
  Pause,
  Pencil,
  Play,
  Plus,
  Search,
  Trash2,
  Zap,
} from "lucide-react";
import type {
  AutomationDto,
  AutomationStatusDto,
} from "@/lib/instadm/automation-schemas";
import {
  filterAndSortAutomations,
  type AutomationSortKey,
} from "@/lib/instadm/builder-preview-core";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import {
  InstadmEmptyState,
  InstadmOperatingModeBanner,
  InstadmPageHeader,
  InstadmStatusPill,
  type InstadmStatusTone,
} from "@/components/instadm/primitives";
import {
  extractApiError,
  formatUtcDateTime,
} from "@/components/instadm/ui-helpers";

const STATUS_FILTERS: Array<"ALL" | AutomationStatusDto> = [
  "ALL",
  "ACTIVE",
  "PAUSED",
  "DRAFT",
];

function statusTone(status: AutomationStatusDto): InstadmStatusTone {
  if (status === "ACTIVE") return "success";
  if (status === "PAUSED") return "warn";
  return "neutral";
}

function summarizeTrigger(rule: AutomationDto): string {
  const base =
    rule.triggerType === "COMMENT" ? "Comments" : "DMs & Story Replies";
  const match =
    rule.matchMode === "KEYWORDS"
      ? `${rule.keywords.length} keyword(s)`
      : "Any text";
  if (rule.triggerType === "COMMENT") {
    const scopeLabel =
      rule.postScope === "ANY"
        ? "All posts"
        : rule.postScope === "SPECIFIC"
          ? `${rule.mediaIds.length} post(s)`
          : rule.postScope === "NEXT_POST"
            ? rule.scopeResolvedAt
              ? "Next post (bound)"
              : "Next post (armed)"
            : "Buffer post";
    return `${base} · ${scopeLabel} · ${match}`;
  }
  return `${base} · ${match}`;
}

export function AutomationsListClient({
  snapshot,
  initialAutomations,
  accounts,
}: {
  snapshot: InstadmAccessSnapshot;
  initialAutomations: AutomationDto[];
  accounts: InstagramAccountDto[];
}) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;
  const canWrite = Boolean(activeWs?.permissions.includes("automations.write"));

  const [automations, setAutomations] = useState<AutomationDto[]>(
    initialAutomations
  );
  const [statusFilter, setStatusFilter] = useState<"ALL" | AutomationStatusDto>(
    "ALL"
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState<AutomationSortKey>("updated_desc");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const accountsById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a])),
    [accounts]
  );

  const channelNamesById = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.username])),
    [accounts]
  );

  const visibleRules = useMemo(
    () =>
      filterAndSortAutomations(automations, {
        status: statusFilter,
        query: searchQuery,
        sort: sortBy,
        channelNamesById,
      }),
    [automations, statusFilter, searchQuery, sortBy, channelNamesById]
  );

  async function handleToggleStatus(rule: AutomationDto) {
    if (!activeWs || !canWrite) return;
    const nextStatus = rule.status === "ACTIVE" ? "PAUSED" : "ACTIVE";
    setPendingId(`status:${rule.id}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/automations/${rule.id}/status?workspaceId=${encodeURIComponent(activeWs.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWs.id,
            status: nextStatus,
          }),
        }
      );
      const body = (await res.json()) as { automation?: AutomationDto };
      if (!res.ok || !body.automation) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not update automation status.").text,
        });
        return;
      }
      setAutomations((prev) =>
        prev.map((item) => (item.id === rule.id ? body.automation! : item))
      );
      setFeedback({
        type: "success",
        text:
          nextStatus === "ACTIVE"
            ? `Activated "${rule.name}".`
            : `Paused "${rule.name}".`,
      });
      router.refresh();
    } finally {
      setPendingId(null);
    }
  }

  async function handleDuplicate(rule: AutomationDto) {
    if (!activeWs || !canWrite) return;
    setPendingId(`dup:${rule.id}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/automations/${rule.id}/duplicate?workspaceId=${encodeURIComponent(activeWs.id)}`,
        { method: "POST" }
      );
      const body = (await res.json()) as { automation?: AutomationDto };
      if (!res.ok || !body.automation) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not duplicate automation.").text,
        });
        return;
      }
      setAutomations((prev) => [body.automation!, ...prev]);
      setFeedback({
        type: "success",
        text: `Created draft copy "${body.automation.name}".`,
      });
    } finally {
      setPendingId(null);
    }
  }

  async function handleDelete(rule: AutomationDto) {
    if (!activeWs || !canWrite) return;
    setPendingId(`del:${rule.id}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/automations/${rule.id}?workspaceId=${encodeURIComponent(activeWs.id)}`,
        { method: "DELETE" }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not delete automation.").text,
        });
        return;
      }
      setConfirmDeleteId(null);
      setAutomations((prev) => prev.filter((item) => item.id !== rule.id));
      setFeedback({ type: "info", text: `Deleted "${rule.name}".` });
      router.refresh();
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <InstadmPageHeader
        title={t(messages.automations.pageTitle, { mode: snapshot.mode })}
        subtitle={messages.automations.pageSubtitle}
        actions={
          canWrite && accounts.length > 0 ? (
            <Link
              href="/dashboard/automation/automations/new"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.automations.createButton}
            </Link>
          ) : null
        }
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      {feedback && (
        <div
          role={feedback.type === "error" ? "alert" : "status"}
          className={`rounded-xl border p-3 text-xs font-semibold ${
            feedback.type === "error"
              ? "border-[#efb4ae] bg-[#fce8df] text-[#98251a]"
              : feedback.type === "success"
                ? "border-[#b5dfd2] bg-[#e4f1eb] text-[#175948]"
                : "border-[#dcd2c5] bg-[#fffdf8] text-[#211b29]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {accounts.length === 0 ? (
        <InstadmEmptyState
          icon={<Zap className="h-5 w-5 text-[#d44d22]" aria-hidden="true" />}
          title={messages.automations.noAccountTitle}
          description={messages.automations.noAccountBody}
          action={
            <Link
              href="/dashboard/automation/accounts"
              className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
            >
              {messages.automations.goToAccounts}
            </Link>
          }
        />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
            <div
              className="flex flex-wrap gap-1.5"
              role="group"
              aria-label="Filter automations by status"
            >
              {STATUS_FILTERS.map((st) => (
                <button
                  key={st}
                  type="button"
                  aria-pressed={statusFilter === st}
                  disabled={!hydrated}
                  onClick={() => setStatusFilter(st)}
                  className={`min-h-9 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer ${
                    statusFilter === st
                      ? "bg-[#211b29] text-white"
                      : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-64">
                <Search
                  className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6b606e]"
                  aria-hidden="true"
                />
                <label htmlFor="automations-search" className="sr-only">
                  {messages.automations.searchPlaceholder}
                </label>
                <input
                  id="automations-search"
                  data-testid="automations-search-input"
                  type="search"
                  value={searchQuery}
                  maxLength={60}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={messages.automations.searchPlaceholder}
                  className="min-h-9 w-full rounded-lg border border-[#d6ccbe] bg-white pl-8 pr-3 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none"
                />
              </div>

              <label htmlFor="automations-sort" className="sr-only">
                {messages.automations.sortLabel}
              </label>
              <select
                id="automations-sort"
                data-testid="automations-sort-select"
                value={sortBy}
                disabled={!hydrated}
                onChange={(e) => setSortBy(e.target.value as AutomationSortKey)}
                className="min-h-9 rounded-lg border border-[#d6ccbe] bg-white px-2.5 text-xs font-semibold text-[#211b29] focus:border-[#211b29] focus:outline-none"
              >
                <option value="updated_desc">{messages.automations.sortUpdatedDesc}</option>
                <option value="name_asc">{messages.automations.sortNameAsc}</option>
                <option value="sent_desc">{messages.automations.sortSentDesc}</option>
                <option value="clicks_desc">{messages.automations.sortClicksDesc}</option>
              </select>

              <span className="text-xs text-[#615767] tabular-nums shrink-0">
                {t(messages.automations.showingCount, {
                  visible: visibleRules.length,
                  total: automations.length,
                })}
              </span>
            </div>
          </div>

          {visibleRules.length === 0 ? (
            <InstadmEmptyState
              icon={<Zap className="h-5 w-5 text-[#d44d22]" aria-hidden="true" />}
              title={messages.automations.noResultsTitle}
              description={messages.automations.noResultsBody}
              action={
                <div className="flex flex-wrap gap-2">
                  {(statusFilter !== "ALL" || searchQuery.trim() !== "") && (
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter("ALL");
                        setSearchQuery("");
                      }}
                      className="inline-flex min-h-10 items-center rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                    >
                      {messages.common.clearFilters}
                    </button>
                  )}
                  {canWrite && (
                    <Link
                      href="/dashboard/automation/automations/new"
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      {messages.automations.createButton}
                    </Link>
                  )}
                </div>
              }
            />
          ) : (
            <div className="space-y-3">
              {visibleRules.map((rule) => {
                const channel = accountsById.get(rule.channelId);
                const busy = pendingId !== null && pendingId.endsWith(`:${rule.id}`);
                const isConfirmingDelete = confirmDeleteId === rule.id;

                return (
                  <article
                    key={rule.id}
                    data-testid="automation-rule-row"
                    className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3 transition-colors duration-150 hover:border-[#d6ccbe]"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/dashboard/automation/automations/${rule.id}`}
                            className="font-editorial text-lg font-bold text-[#211b29] hover:text-[#d44d22]"
                          >
                            {rule.name}
                          </Link>
                          <InstadmStatusPill tone={statusTone(rule.status)}>
                            {rule.status}
                          </InstadmStatusPill>
                          {channel && (
                            <span className="rounded-md border border-[#e5dcd1] bg-[#f4efe7] px-2 py-0.5 text-[11px] font-mono text-[#4f445c]">
                              @{channel.username}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[#615767]">
                          {summarizeTrigger(rule)} · Updated{" "}
                          {formatUtcDateTime(rule.updatedAt, locale)}
                        </p>
                      </div>

                      {canWrite && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!hydrated || busy}
                            onClick={() => void handleToggleStatus(rule)}
                            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50 cursor-pointer"
                          >
                            {rule.status === "ACTIVE" ? (
                              <>
                                <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                                Pause
                              </>
                            ) : (
                              <>
                                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                Activate
                              </>
                            )}
                          </button>

                          <Link
                            href={`/dashboard/automation/automations/${rule.id}`}
                            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                            Edit
                          </Link>

                          <button
                            type="button"
                            disabled={!hydrated || busy}
                            onClick={() => void handleDuplicate(rule)}
                            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50 cursor-pointer"
                          >
                            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                            Duplicate
                          </button>

                          {!isConfirmingDelete ? (
                            <button
                              type="button"
                              disabled={!hydrated || busy}
                              onClick={() => setConfirmDeleteId(rule.id)}
                              aria-label={`Delete ${rule.name}`}
                              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          ) : (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={!hydrated || busy}
                                onClick={() => void handleDelete(rule)}
                                className="min-h-9 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700 cursor-pointer"
                              >
                                Confirm delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="min-h-9 rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1.5 text-xs font-bold text-[#211b29] cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-4 border-t border-[#eee6dc] pt-2.5 text-xs tabular-nums">
                      <span className="text-[#4f445c]">
                        {messages.automations.statTriggered}:{" "}
                        <strong className="text-[#211b29]">{rule.stats.triggered}</strong>
                      </span>
                      <span className="text-[#277a67]">
                        {messages.automations.statSent}:{" "}
                        <strong>{rule.stats.sent}</strong>
                      </span>
                      <span className="text-[#b42318]">
                        {messages.automations.statFailed}:{" "}
                        <strong>{rule.stats.failed}</strong>
                      </span>
                      <span className="text-[#d44d22]">
                        {messages.automations.statClicks}:{" "}
                        <strong>{rule.stats.clicks}</strong>
                      </span>
                      {rule.response.opening.enabled && (
                        <span className="rounded-full border border-[#e5dcd1] bg-[#f4efe7] px-2 py-0.5 text-[11px] font-semibold text-[#4f445c]">
                          Opening gate
                        </span>
                      )}
                      {rule.response.followGate.enabled && (
                        <span className="rounded-full border border-[#e5dcd1] bg-[#f4efe7] px-2 py-0.5 text-[11px] font-semibold text-[#4f445c]">
                          Follow gate
                        </span>
                      )}
                      {rule.response.publicReply.enabled && (
                        <span className="rounded-full border border-[#e5dcd1] bg-[#f4efe7] px-2 py-0.5 text-[11px] font-semibold text-[#4f445c]">
                          Public reply
                        </span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
