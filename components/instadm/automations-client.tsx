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
  Trash2,
  Zap,
} from "lucide-react";
import type {
  AutomationDto,
  AutomationStatusDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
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

function StatusBadge({ status }: { status: AutomationStatusDto }) {
  const styles =
    status === "ACTIVE"
      ? "border-[#b5dfd2] bg-[#e9f7f2] text-[#175948]"
      : status === "PAUSED"
        ? "border-[#e3c78d] bg-[#fdf4df] text-[#7a4b09]"
        : "border-[#dcd2c5] bg-[#f4efe7] text-[#5b506b]";
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${styles}`}
    >
      {status}
    </span>
  );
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
  const activeWs = snapshot.activeWorkspace;
  const canWrite = Boolean(activeWs?.permissions.includes("automations.write"));

  const [automations, setAutomations] = useState<AutomationDto[]>(
    initialAutomations
  );
  const [statusFilter, setStatusFilter] = useState<"ALL" | AutomationStatusDto>(
    "ALL"
  );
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

  const visibleRules = useMemo(() => {
    if (statusFilter === "ALL") return automations;
    return automations.filter((r) => r.status === statusFilter);
  }, [automations, statusFilter]);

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
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-editorial text-3xl font-bold text-[#211b29]">
            Automations ({snapshot.mode})
          </h1>
          <p className="mt-1 text-xs text-[#6b606e]">
            Trigger private DM flows from comments, reels, ads, direct messages, and story replies.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <Link
              href="/dashboard/automation/automations/new"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Create automation
            </Link>
          )}
        </div>
      </header>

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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter automations by status">
          {STATUS_FILTERS.map((st) => (
            <button
              key={st}
              type="button"
              disabled={!hydrated}
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                statusFilter === st
                  ? "bg-[#211b29] text-white"
                  : "border border-[#dfd5c7] bg-[#fffdf8] text-[#211b29] hover:bg-[#f5ede2]"
              }`}
            >
              {st}
            </button>
          ))}
        </div>
        <span className="text-xs text-[#6b606e]">
          Showing {visibleRules.length} of {automations.length} rule(s)
        </span>
      </div>

      {accounts.length === 0 ? (
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center space-y-3">
          <Zap className="mx-auto h-7 w-7 text-[#d44d22]" aria-hidden="true" />
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">
            Connect an Instagram account first
          </h2>
          <p className="mx-auto max-w-md text-xs text-[#6b606e]">
            Automations listen to a specific Instagram account in this workspace. Add a Sandbox practice account or manage channels before creating your first rule.
          </p>
          <Link
            href="/dashboard/automation/accounts"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
          >
            Go to Instagram accounts
          </Link>
        </div>
      ) : visibleRules.length === 0 ? (
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center space-y-3">
          <p className="font-bold text-sm text-[#211b29]">
            No automations match the current filter
          </p>
          {canWrite && (
            <Link
              href="/dashboard/automation/automations/new"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Create automation
            </Link>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleRules.map((rule) => {
            const channel = accountsById.get(rule.channelId);
            const busy = pendingId !== null && pendingId.endsWith(`:${rule.id}`);
            const isConfirmingDelete = confirmDeleteId === rule.id;

            return (
              <article
                key={rule.id}
                className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3"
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
                      <StatusBadge status={rule.status} />
                      {channel && (
                        <span className="rounded-md border border-[#e5dcd1] bg-[#f4efe7] px-2 py-0.5 text-[11px] font-mono text-[#5b506b]">
                          @{channel.username}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#6b606e]">
                      {summarizeTrigger(rule)} · Updated {formatUtcDateTime(rule.updatedAt)}
                    </p>
                  </div>

                  {canWrite && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!hydrated || busy}
                        onClick={() => void handleToggleStatus(rule)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50"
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
                        className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        Edit
                      </Link>

                      <button
                        type="button"
                        disabled={!hydrated || busy}
                        onClick={() => void handleDuplicate(rule)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50"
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
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={!hydrated || busy}
                            onClick={() => void handleDelete(rule)}
                            className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                          >
                            Confirm delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1.5 text-xs font-bold text-[#211b29]"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-4 border-t border-[#eee6dc] pt-2.5 text-xs">
                  <span className="text-[#5b506b]">
                    Triggered: <strong className="text-[#211b29]">{rule.stats.triggered}</strong>
                  </span>
                  <span className="text-[#277a67]">
                    Sent: <strong>{rule.stats.sent}</strong>
                  </span>
                  <span className="text-[#b42318]">
                    Failed: <strong>{rule.stats.failed}</strong>
                  </span>
                  <span className="text-[#d44d22]">
                    Clicks: <strong>{rule.stats.clicks}</strong>
                  </span>
                  {rule.response.opening.enabled && (
                    <span className="rounded-full bg-[#f4efe7] px-2 py-0.5 text-[11px] font-semibold text-[#5b506b]">
                      Opening gate
                    </span>
                  )}
                  {rule.response.followGate.enabled && (
                    <span className="rounded-full bg-[#f4efe7] px-2 py-0.5 text-[11px] font-semibold text-[#5b506b]">
                      Follow gate
                    </span>
                  )}
                  {rule.response.publicReply.enabled && (
                    <span className="rounded-full bg-[#f4efe7] px-2 py-0.5 text-[11px] font-semibold text-[#5b506b]">
                      Public reply
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
