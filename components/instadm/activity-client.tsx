"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Hand,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  AutomationDto,
  CursorPageDto,
  DeliveryActionDto,
  DeliveryDto,
  DisplayDeliveryStatusDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import type {
  DeliverySendAttemptDto,
  OperatorRecoveryAuditDto,
} from "@/lib/server/instadm/activity/core";
import type { VersionedTrackedLinkDetailDto } from "@/lib/server/instadm/activity/service";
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

type ActivityStatusFilter = "ALL" | DisplayDeliveryStatusDto | "OUTCOME_UNKNOWN";

const STATUS_OPTIONS: ActivityStatusFilter[] = [
  "ALL",
  "PENDING",
  "AWAITING_TAP",
  "AWAITING_FOLLOW",
  "SENT",
  "FAILED",
  "OUTCOME_UNKNOWN",
  "SKIPPED",
];

const UNSENT_CANCELABLE_ACTION_STATES = new Set([
  "BLOCKED",
  "READY",
  "DEFERRED",
  "RETRY_SCHEDULED",
]);

interface DeliveryDetailState {
  delivery: DeliveryDto;
  actions: DeliveryActionDto[];
  sendAttempts: DeliverySendAttemptDto[];
  recoveryAudit: OperatorRecoveryAuditDto[];
  versionLinks: VersionedTrackedLinkDetailDto[];
}

function DeliveryStatusBadge({
  status,
  dbStatus,
}: {
  status: DisplayDeliveryStatusDto;
  dbStatus?: string;
}) {
  const isOutcomeUnknown = dbStatus === "OUTCOME_UNKNOWN";
  const isExpired = dbStatus === "EXPIRED";
  const styles = isOutcomeUnknown
    ? "border-amber-300 bg-amber-50 text-amber-950"
    : status === "SENT"
      ? "border-[#b5dfd2] bg-[#e9f7f2] text-[#175948]"
      : status === "AWAITING_TAP" || status === "AWAITING_FOLLOW"
        ? "border-[#e3c78d] bg-[#fdf4df] text-[#7a4b09]"
        : status === "FAILED"
          ? "border-rose-200 bg-rose-50 text-rose-800"
          : status === "SKIPPED"
            ? "border-[#dcd2c5] bg-[#f4efe7] text-[#5b506b]"
            : "border-sky-200 bg-sky-50 text-sky-900";

  const label = isOutcomeUnknown
    ? "OUTCOME UNKNOWN"
    : isExpired
      ? "EXPIRED"
      : status.replace("_", " ");

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide ${styles}`}
    >
      {label}
    </span>
  );
}

export function ActivityClient({
  snapshot,
  initialPage,
  automations,
  accounts,
  initialContactId = "",
}: {
  snapshot: InstadmAccessSnapshot;
  initialPage: CursorPageDto<DeliveryDto>;
  automations: AutomationDto[];
  accounts: InstagramAccountDto[];
  initialContactId?: string;
}) {
  const hydrated = useIsHydrated();
  const { locale, messages } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;
  const canWrite = Boolean(activeWs?.permissions.includes("automations.write"));
  const canReplyInbox = Boolean(activeWs?.permissions.includes("inbox.reply"));

  const [items, setItems] = useState<DeliveryDto[]>(initialPage.items);
  const [nextCursor, setNextCursor] = useState<string | null>(
    initialPage.nextCursor
  );
  const [hasMore, setHasMore] = useState<boolean>(initialPage.hasMore);

  const [statusFilter, setStatusFilter] = useState<ActivityStatusFilter>("ALL");
  const [automationId, setAutomationId] = useState<string>("");
  const [channelId, setChannelId] = useState<string>("");
  const [contactId, setContactId] = useState<string>(initialContactId);

  const [loading, setLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const [selectedDetail, setSelectedDetail] = useState<DeliveryDetailState | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [evidenceType, setEvidenceType] = useState<string>("meta_inbox_verified");
  const [evidenceRef, setEvidenceRef] = useState<string>("");
  const [reconcileNote, setReconcileNote] = useState<string>("");

  const controllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef<number>(0);
  const activeWsId = activeWs?.id ?? null;

  async function fetchActivity(opts: {
    targetStatus: ActivityStatusFilter;
    targetAutomationId: string;
    targetChannelId: string;
    targetContactId?: string;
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

    try {
      const qs = new URLSearchParams({
        workspaceId: activeWsId,
        limit: "25",
      });
      if (opts.targetStatus !== "ALL") {
        qs.set("status", opts.targetStatus);
      }
      if (opts.targetAutomationId) {
        qs.set("automationId", opts.targetAutomationId);
      }
      if (opts.targetChannelId) {
        qs.set("channelId", opts.targetChannelId);
      }
      const effectiveContact =
        opts.targetContactId !== undefined ? opts.targetContactId : contactId;
      if (effectiveContact) {
        qs.set("contactId", effectiveContact);
      }
      if (opts.cursor) {
        qs.set("cursor", opts.cursor);
      }

      const res = await fetch(`/api/instadm/activity?${qs.toString()}`, {
        signal: opts.signal,
      });
      const body = (await res.json()) as Partial<CursorPageDto<DeliveryDto>>;
      if (seq !== requestSeqRef.current) return;

      if (!res.ok || !Array.isArray(body.items)) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Failed to load automation activity.").text,
        });
        return;
      }

      if (opts.append) {
        setItems((prev) => {
          const seen = new Set(prev.map((d) => d.id));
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
        setFeedback({
          type: "error",
          text: "Network error while loading automation activity.",
        });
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
      controllerRef.current?.abort();
    };
  }, []);

  function triggerFilteredReload(opts: {
    targetStatus: ActivityStatusFilter;
    targetAutomationId: string;
    targetChannelId: string;
    targetContactId?: string;
  }) {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    void fetchActivity({
      ...opts,
      append: false,
      signal: controller.signal,
    });
  }

  function handleClearContactFilter() {
    setContactId("");
    triggerFilteredReload({
      targetStatus: statusFilter,
      targetAutomationId: automationId,
      targetChannelId: channelId,
      targetContactId: "",
    });
  }

  function handleStatusFilterChange(nextStatus: ActivityStatusFilter) {
    setStatusFilter(nextStatus);
    triggerFilteredReload({
      targetStatus: nextStatus,
      targetAutomationId: automationId,
      targetChannelId: channelId,
    });
  }

  function handleAutomationFilterChange(nextAutomationId: string) {
    setAutomationId(nextAutomationId);
    triggerFilteredReload({
      targetStatus: statusFilter,
      targetAutomationId: nextAutomationId,
      targetChannelId: channelId,
    });
  }

  function handleChannelFilterChange(nextChannelId: string) {
    setChannelId(nextChannelId);
    triggerFilteredReload({
      targetStatus: statusFilter,
      targetAutomationId: automationId,
      targetChannelId: nextChannelId,
    });
  }

  function parseDetailResponse(body: Record<string, unknown>): DeliveryDetailState | null {
    const deliv = body.delivery as DeliveryDto | undefined;
    if (!deliv) return null;
    return {
      delivery: deliv,
      actions: Array.isArray(body.actions) ? (body.actions as DeliveryActionDto[]) : [],
      sendAttempts: Array.isArray(body.sendAttempts)
        ? (body.sendAttempts as DeliverySendAttemptDto[])
        : [],
      recoveryAudit: Array.isArray(body.recoveryAudit)
        ? (body.recoveryAudit as OperatorRecoveryAuditDto[])
        : [],
      versionLinks: Array.isArray(body.versionLinks)
        ? (body.versionLinks as VersionedTrackedLinkDetailDto[])
        : [],
    };
  }

  async function loadDeliveryDetail(deliveryId: string) {
    if (!activeWsId) return;
    if (selectedDetail?.delivery.id === deliveryId) {
      setSelectedDetail(null);
      return;
    }
    setLoadingDetailId(deliveryId);
    try {
      const res = await fetch(
        `/api/instadm/activity/${encodeURIComponent(deliveryId)}?workspaceId=${encodeURIComponent(activeWsId)}`
      );
      const body = (await res.json()) as Record<string, unknown>;
      const detail = res.ok ? parseDetailResponse(body) : null;
      if (!res.ok || !detail) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not load delivery details.").text,
        });
        return;
      }
      setSelectedDetail(detail);
    } finally {
      setLoadingDetailId(null);
    }
  }

  async function handleRunSandboxWorkers() {
    if (!activeWsId || !canWrite) return;
    setPendingAction("workers");
    setFeedback(null);
    try {
      const res = await fetch("/api/instadm/sandbox/workers/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workspaceId: activeWsId,
          includeScopeSync: true,
          maxRounds: 4,
        }),
      });
      const body = (await res.json()) as {
        summary?: {
          inboundProcessed?: number;
          inbound?: { processed?: number; deliveriesCreated?: number };
          outbound?: {
            sent?: number;
            awaitingResponse?: number;
            outcomeUnknown?: number;
          };
          scopesBound?: number;
          bufferBound?: number;
          scopeSync?: { nextPostBound?: number; bufferBound?: number };
        };
      };
      if (!res.ok || !body.summary) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Failed to process sandbox queues.").text,
        });
        return;
      }

      const inCount =
        body.summary.inboundProcessed ?? body.summary.inbound?.processed ?? 0;
      const sentCount = body.summary.outbound?.sent ?? 0;
      const awaitCount = body.summary.outbound?.awaitingResponse ?? 0;
      const unknownCount = body.summary.outbound?.outcomeUnknown ?? 0;
      const boundCount =
        (body.summary.scopesBound ?? body.summary.scopeSync?.nextPostBound ?? 0) +
        (body.summary.bufferBound ?? body.summary.scopeSync?.bufferBound ?? 0);

      setFeedback({
        type: "success",
        text: `Processed ${inCount} inbound job(s) · ${sentCount} DM(s) sent · ${awaitCount} awaiting tap${unknownCount > 0 ? ` · ${unknownCount} unconfirmed` : ""} · ${boundCount} scope(s) bound.`,
      });

      await fetchActivity({
        targetStatus: statusFilter,
        targetAutomationId: automationId,
        targetChannelId: channelId,
        append: false,
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleSimulateTap(delivery: DeliveryDto) {
    if (!activeWsId || !canReplyInbox) return;
    setPendingAction(`tap:${delivery.id}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/sandbox/accounts/${encodeURIComponent(delivery.channelId)}/taps`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWsId,
            deliveryId: delivery.id,
            runWorkers: true,
          }),
        }
      );
      const body = (await res.json()) as {
        kind?: string;
        workerSummary?: {
          outbound?: { sent?: number; awaitingResponse?: number };
        };
      };
      if (!res.ok) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not simulate button tap.").text,
        });
        return;
      }

      const sent = body.workerSummary?.outbound?.sent ?? 0;
      const awaiting = body.workerSummary?.outbound?.awaitingResponse ?? 0;
      setFeedback({
        type: "success",
        text: `Simulated ${body.kind || "button"} tap for @${delivery.contact.username || delivery.contact.externalId} (${sent} sent, ${awaiting} awaiting).`,
      });

      await fetchActivity({
        targetStatus: statusFilter,
        targetAutomationId: automationId,
        targetChannelId: channelId,
        append: false,
      });

      if (selectedDetail?.delivery.id === delivery.id) {
        const detailRes = await fetch(
          `/api/instadm/activity/${encodeURIComponent(delivery.id)}?workspaceId=${encodeURIComponent(activeWsId)}`
        );
        const detailBody = (await detailRes.json()) as Record<string, unknown>;
        const detail = detailRes.ok ? parseDetailResponse(detailBody) : null;
        if (detail) {
          setSelectedDetail(detail);
        }
      }
    } finally {
      setPendingAction(null);
    }
  }

  async function handleReconcileAttempt(
    deliveryId: string,
    attemptId: string,
    resolution: "confirmed_accepted" | "confirmed_not_sent"
  ) {
    if (!activeWsId || !canWrite) return;
    setPendingAction(`reconcile:${attemptId}:${resolution}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/activity/${encodeURIComponent(deliveryId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWsId,
            action: "reconcile_unknown",
            attemptId,
            resolution,
            evidenceType: evidenceType || "meta_inbox_verified",
            evidenceRef: evidenceRef.trim() || undefined,
            reason: reconcileNote.trim() || `Operator marked ${resolution}`,
          }),
        }
      );
      const body = (await res.json()) as Record<string, unknown>;
      const detail = res.ok ? parseDetailResponse(body) : null;
      if (!res.ok || !detail) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Reconciliation could not be recorded.").text,
        });
        return;
      }
      setSelectedDetail(detail);
      setItems((prev) =>
        prev.map((row) => (row.id === detail.delivery.id ? detail.delivery : row))
      );
      setEvidenceRef("");
      setReconcileNote("");
      setFeedback({
        type: "success",
        text:
          resolution === "confirmed_accepted"
            ? "Attempt reconciled as accepted; dependent follow-ups unblocked."
            : "Attempt reconciled as not sent; delivery released safely.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  async function handleCancelUnsentAction(deliveryId: string, actionId: string) {
    if (!activeWsId || !canWrite) return;
    setPendingAction(`cancel:${actionId}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/instadm/activity/${encodeURIComponent(deliveryId)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            workspaceId: activeWsId,
            action: "cancel_unsent",
            actionId,
            reason: "Canceled before external dispatch from inspector",
          }),
        }
      );
      const body = (await res.json()) as Record<string, unknown>;
      const detail = res.ok ? parseDetailResponse(body) : null;
      if (!res.ok || !detail) {
        setFeedback({
          type: "error",
          text: extractApiError(body, "Could not cancel unsent action.").text,
        });
        return;
      }
      setSelectedDetail(detail);
      setItems((prev) =>
        prev.map((row) => (row.id === detail.delivery.id ? detail.delivery : row))
      );
      setFeedback({
        type: "success",
        text: "Unsent action canceled cleanly before external dispatch.",
      });
    } finally {
      setPendingAction(null);
    }
  }

  if (!activeWs) {
    return (
      <div className="space-y-6">
        <InstadmPageHeader
          title={messages.activity.pageTitle}
          subtitle={messages.activity.pageSubtitle}
        />
        <InstadmEmptyState
          icon={<Activity className="h-6 w-6 text-[#6b606e]" />}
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
        title={messages.activity.pageTitle}
        subtitle={messages.activity.pageSubtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {snapshot.mode === "SANDBOX" && canWrite && (
              <button
                type="button"
                data-testid="activity-run-workers-btn"
                disabled={!hydrated || pendingAction === "workers"}
                onClick={() => void handleRunSandboxWorkers()}
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#211b29] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-60 cursor-pointer"
              >
                {pendingAction === "workers" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {messages.activity.processSandboxQueues}
              </button>
            )}
            <button
              type="button"
              disabled={!hydrated || loading}
              onClick={() =>
                void fetchActivity({
                  targetStatus: statusFilter,
                  targetAutomationId: automationId,
                  targetChannelId: channelId,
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

      {contactId && (
        <div
          data-testid="activity-contact-filter-pill"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#dfd5c7] bg-[#f7f1e8] px-4 py-2.5 text-xs"
        >
          <span className="font-semibold text-[#211b29]">
            {messages.activity.contactFilterChip}:{" "}
            <code className="font-mono text-[11px]">{contactId}</code>
          </span>
          <button
            type="button"
            disabled={!hydrated}
            onClick={handleClearContactFilter}
            className="inline-flex items-center gap-1 font-bold text-[#d44d22] hover:underline cursor-pointer"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
            {messages.activity.clearContactFilter}
          </button>
        </div>
      )}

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

      <div className="space-y-3 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label={messages.activity.filterGroupAria}
          data-testid="activity-status-filter"
        >
          {STATUS_OPTIONS.map((st) => (
            <button
              key={st}
              type="button"
              disabled={!hydrated}
              onClick={() => handleStatusFilterChange(st)}
              className={`rounded-lg px-3 py-1.5 text-xs font-bold transition cursor-pointer ${
                statusFilter === st
                  ? "bg-[#211b29] text-white"
                  : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
              }`}
            >
              {st === "ALL" ? "ALL" : st.replace("_", " ")}
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="activity-automation-filter"
              className="block text-[11px] font-bold uppercase text-[#5a5064]"
            >
              {messages.activity.automationFilterLabel}
            </label>
            <select
              id="activity-automation-filter"
              data-testid="activity-automation-filter"
              value={automationId}
              disabled={!hydrated}
              onChange={(e) => handleAutomationFilterChange(e.target.value)}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
            >
              <option value="">{messages.activity.allAutomationsOption}</option>
              {automations.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {rule.name} ({rule.status})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="activity-channel-filter"
              className="block text-[11px] font-bold uppercase text-[#5a5064]"
            >
              {messages.activity.accountFilterLabel}
            </label>
            <select
              id="activity-channel-filter"
              data-testid="activity-channel-filter"
              value={channelId}
              disabled={!hydrated}
              onChange={(e) => handleChannelFilterChange(e.target.value)}
              className="mt-1 min-h-10 w-full rounded-lg border border-[#d6ccbe] bg-white px-3 text-xs text-[#211b29]"
            >
              <option value="">{messages.activity.allAccountsOption}</option>
              {accounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  @{acc.username.replace(/^@+/, "") || acc.id.slice(0, 8)} ({acc.providerMode})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {items.length === 0 ? (
        <InstadmEmptyState
          icon={<Activity className="h-6 w-6 text-[#d44d22]" />}
          title={
            loading
              ? messages.activity.emptyLoadingTitle
              : messages.activity.emptyTitle
          }
          description={messages.activity.emptyBody}
        />
      ) : (
        <div className="space-y-3">
          {items.map((delivery) => {
            const isExpanded = selectedDetail?.delivery.id === delivery.id;
            const canSimulateTap =
              delivery.providerMode === "sandbox" &&
              canReplyInbox &&
              (delivery.status === "AWAITING_TAP" ||
                delivery.status === "AWAITING_FOLLOW");
            const tapBusy = pendingAction === `tap:${delivery.id}`;

            return (
              <article
                key={delivery.id}
                data-testid="activity-delivery-row"
                data-delivery-id={delivery.id}
                className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <DeliveryStatusBadge
                        status={delivery.status}
                        dbStatus={delivery.dbStatus}
                      />
                      <span className="font-bold text-sm text-[#211b29]">
                        {delivery.automationName}
                      </span>
                      <span className="rounded bg-[#f5ede2] px-2 py-0.5 text-[10px] font-bold uppercase text-[#5a5064]">
                        {delivery.triggerKind}
                      </span>
                      {delivery.deliveryConfirmation === "provider_accepted_not_read_receipt" && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#b5dfd2] bg-[#e9f7f2] px-2 py-0.5 text-[10px] font-semibold text-[#175948]">
                          <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          {messages.activity.providerAcceptedBadge}
                        </span>
                      )}
                      {delivery.matchedKeyword && (
                        <span className="rounded border border-[#dcd2c5] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#211b29]">
                          {messages.activity.keywordPrefix} {delivery.matchedKeyword}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#5a5064] tabular-nums">
                      {messages.activity.fanPrefix}{" "}
                      <strong>
                        {delivery.contact.username
                          ? `@${delivery.contact.username}`
                          : delivery.contact.externalId}
                      </strong>
                      {" · "}
                      {messages.activity.channelPrefix}{" "}
                      <strong>
                        {delivery.channelUsername
                          ? `@${delivery.channelUsername}`
                          : delivery.channelId.slice(0, 8)}
                      </strong>
                      {" · "}
                      {messages.activity.createdPrefix}{" "}
                      {formatUtcDateTime(delivery.createdAt, locale)}
                      {delivery.sentAt
                        ? ` · ${messages.activity.sentPrefix} ${formatUtcDateTime(delivery.sentAt, locale)}`
                        : ""}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {canSimulateTap && (
                      <button
                        type="button"
                        data-testid={`activity-tap-${delivery.id}`}
                        disabled={!hydrated || tapBusy}
                        onClick={() => void handleSimulateTap(delivery)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-[#f36b3f] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-60 cursor-pointer"
                      >
                        {tapBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Hand className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {messages.activity.simulateTapButton}
                      </button>
                    )}

                    <button
                      type="button"
                      data-testid={`activity-inspect-${delivery.id}`}
                      disabled={!hydrated || loadingDetailId === delivery.id}
                      onClick={() => void loadDeliveryDetail(delivery.id)}
                      className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60"
                    >
                      {loadingDetailId === delivery.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {isExpanded ? "Hide steps" : "Inspect"}
                    </button>
                  </div>
                </div>

                {delivery.triggerText && (
                  <p className="rounded-lg border border-[#efe7dc] bg-white px-3 py-2 text-xs text-[#211b29]">
                    “{delivery.triggerText}”
                  </p>
                )}

                {(delivery.errorMessage || delivery.skipReason) && (
                  <p className="text-xs text-[#7a4b09]">
                    {delivery.skipReason
                      ? `Skip reason: ${delivery.skipReason}`
                      : `Error (${delivery.errorCode || "FAILED"}): ${delivery.errorMessage}`}
                  </p>
                )}

                {delivery.dbStatus === "OUTCOME_UNKNOWN" && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
                    <span>
                      Automatic retries are locked because the upstream Meta request may have completed. Open Inspect to reconcile with verified evidence before taking further action.
                    </span>
                  </div>
                )}

                {isExpanded && selectedDetail && (
                  <div
                    data-testid="activity-detail-panel"
                    className="mt-3 space-y-4 rounded-xl border border-[#dcd2c5] bg-white p-4 text-xs"
                  >
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 text-[11px] text-[#5a5064]">
                      <div>
                        DB State:{" "}
                        <strong className="text-[#211b29]">
                          {selectedDetail.delivery.dbStatus} / {selectedDetail.delivery.stage}
                        </strong>
                      </div>
                      <div>
                        Attempts:{" "}
                        <strong className="text-[#211b29]">
                          {selectedDetail.delivery.attempts}
                        </strong>{" "}
                        · Follow prompts:{" "}
                        <strong className="text-[#211b29]">
                          {selectedDetail.delivery.followPrompts}
                        </strong>
                      </div>
                      <div>
                        Public reply:{" "}
                        <strong className="text-[#211b29]">
                          {selectedDetail.delivery.publicReplySent
                            ? `Sent (${formatUtcDateTime(selectedDetail.delivery.publicReplySentAt)})`
                            : selectedDetail.delivery.publicReplyError || "Not sent"}
                        </strong>
                      </div>
                      <div>
                        Window expires:{" "}
                        <strong className="text-[#211b29]">
                          {formatUtcDateTime(
                            selectedDetail.delivery.messagingEligibilityExpiresAt
                          )}
                        </strong>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                        Execution Timeline ({selectedDetail.actions.length})
                      </h3>
                      {selectedDetail.actions.length === 0 ? (
                        <p className="mt-1 text-[11px] text-[#877c8f]">
                          No delivery action logs recorded yet.
                        </p>
                      ) : (
                        <div className="mt-2 space-y-1.5">
                          {selectedDetail.actions.map((act) => {
                            const canCancel =
                              canWrite &&
                              Boolean(act.actionState) &&
                              UNSENT_CANCELABLE_ACTION_STATES.has(act.actionState!);
                            const cancelBusy = pendingAction === `cancel:${act.id}`;
                            return (
                              <div
                                key={act.id}
                                data-testid="activity-action-row"
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#efe7dc] bg-[#fffdf8] px-3 py-2"
                              >
                                <div className="space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-mono text-[10px] font-bold text-[#211b29]">
                                      #{act.attemptNumber}
                                    </span>
                                    <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#211b29]">
                                      {act.actionKind} · {act.stepTag}
                                    </span>
                                    {act.actionState && (
                                      <span className="rounded border border-[#dcd2c5] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#211b29]">
                                        {act.actionState}
                                      </span>
                                    )}
                                    <span className="font-bold text-[#175948]">
                                      {act.outcome}
                                    </span>
                                    {act.providerMessageId && (
                                      <span className="font-mono text-[10px] text-[#5a5064]">
                                        id:{act.providerMessageId.slice(0, 14)}
                                      </span>
                                    )}
                                    {act.providerErrorCode && (
                                      <span className="text-rose-700">
                                        ({act.providerErrorCode})
                                      </span>
                                    )}
                                  </div>
                                  {act.responseSummary && (
                                    <p className="text-[11px] text-[#5a5064]">
                                      {act.responseSummary}
                                    </p>
                                  )}
                                </div>
                                <div className="flex items-center gap-2">
                                  {canCancel && (
                                    <button
                                      type="button"
                                      data-testid={`activity-cancel-action-${act.id}`}
                                      disabled={!hydrated || cancelBusy}
                                      onClick={() =>
                                        void handleCancelUnsentAction(
                                          selectedDetail.delivery.id,
                                          act.id
                                        )
                                      }
                                      className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-60"
                                    >
                                      {cancelBusy ? "Canceling..." : "Cancel unsent"}
                                    </button>
                                  )}
                                  <span className="text-[10px] text-[#877c8f]">
                                    {formatUtcDateTime(act.createdAt)}
                                  </span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {selectedDetail.sendAttempts.length > 0 && (
                      <div data-testid="activity-send-attempts">
                        <h3 className="text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                          Provider Send Attempts ({selectedDetail.sendAttempts.length})
                        </h3>
                        <div className="mt-2 space-y-2">
                          {selectedDetail.sendAttempts.map((att) => {
                            const isUnknown = att.status === "outcome_unknown";
                            const busyAccept =
                              pendingAction === `reconcile:${att.id}:confirmed_accepted`;
                            const busyReject =
                              pendingAction === `reconcile:${att.id}:confirmed_not_sent`;
                            return (
                              <div
                                key={att.id}
                                data-testid="activity-send-attempt-row"
                                className="space-y-2 rounded-lg border border-[#efe7dc] bg-[#fffdf8] px-3 py-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-mono text-[10px] font-bold text-[#211b29]">
                                      Attempt #{att.attemptNumber}
                                    </span>
                                    <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#211b29]">
                                      {att.actionKind} · {att.providerMode}
                                    </span>
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                        isUnknown
                                          ? "bg-amber-100 text-amber-900"
                                          : att.status === "provider_accepted" ||
                                              att.status === "reconciled_accepted"
                                            ? "bg-emerald-50 text-emerald-800"
                                            : "bg-[#f4efe7] text-[#5a5064]"
                                      }`}
                                    >
                                      {att.status}
                                    </span>
                                    {att.httpStatus !== null && (
                                      <span className="font-mono text-[10px] text-[#5a5064]">
                                        HTTP {att.httpStatus}
                                      </span>
                                    )}
                                  </div>
                                  <span className="text-[10px] text-[#877c8f]">
                                    {formatUtcDateTime(att.reservedAt)}
                                  </span>
                                </div>
                                {att.sanitizedSummary && (
                                  <p className="text-[11px] text-[#5a5064]">
                                    {att.sanitizedSummary}
                                  </p>
                                )}
                                {canWrite && isUnknown && (
                                  <div
                                    data-testid={`reconcile-panel-${att.id}`}
                                    className="space-y-2 rounded-lg border border-amber-200 bg-amber-50/70 p-2.5"
                                  >
                                    <p className="text-[11px] font-bold text-amber-950">
                                      Reconcile unconfirmed dispatch attempt
                                    </p>
                                    <div className="grid gap-2 sm:grid-cols-3">
                                      <select
                                        value={evidenceType}
                                        onChange={(e) => setEvidenceType(e.target.value)}
                                        aria-label="Reconciliation evidence source"
                                        className="min-h-8 rounded border border-[#d6ccbe] bg-white px-2 text-[11px] text-[#211b29]"
                                      >
                                        <option value="meta_inbox_verified">
                                          Meta Inbox Verified
                                        </option>
                                        <option value="provider_webhook_verified">
                                          Webhook Log Verified
                                        </option>
                                        <option value="manual_operator_check">
                                          Operator Audit Check
                                        </option>
                                      </select>
                                      <input
                                        type="text"
                                        data-testid={`reconcile-evidence-ref-${att.id}`}
                                        value={evidenceRef}
                                        onChange={(e) => setEvidenceRef(e.target.value)}
                                        placeholder="Evidence ref (req. to confirm sent)"
                                        className="min-h-8 rounded border border-[#d6ccbe] bg-white px-2 text-[11px] text-[#211b29]"
                                      />
                                      <input
                                        type="text"
                                        value={reconcileNote}
                                        onChange={(e) => setReconcileNote(e.target.value)}
                                        placeholder="Audit note"
                                        className="min-h-8 rounded border border-[#d6ccbe] bg-white px-2 text-[11px] text-[#211b29]"
                                      />
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                      <button
                                        type="button"
                                        data-testid={`reconcile-accept-${att.id}`}
                                        disabled={!hydrated || busyAccept || busyReject}
                                        onClick={() =>
                                          void handleReconcileAttempt(
                                            selectedDetail.delivery.id,
                                            att.id,
                                            "confirmed_accepted"
                                          )
                                        }
                                        className="rounded bg-[#175948] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#114235] disabled:opacity-60"
                                      >
                                        {busyAccept ? "Saving..." : "Confirm Sent (Accepted)"}
                                      </button>
                                      <button
                                        type="button"
                                        data-testid={`reconcile-not-sent-${att.id}`}
                                        disabled={!hydrated || busyAccept || busyReject}
                                        onClick={() =>
                                          void handleReconcileAttempt(
                                            selectedDetail.delivery.id,
                                            att.id,
                                            "confirmed_not_sent"
                                          )
                                        }
                                        className="rounded border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-bold text-rose-800 hover:bg-rose-50 disabled:opacity-60"
                                      >
                                        {busyReject ? "Saving..." : "Confirm Not Sent"}
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {selectedDetail.versionLinks.length > 0 && (
                      <div data-testid="activity-version-links">
                        <h3 className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                          <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Versioned Tracked Links ({selectedDetail.versionLinks.length})
                        </h3>
                        <ul className="mt-2 space-y-1">
                          {selectedDetail.versionLinks.map((vl) => (
                            <li
                              key={vl.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#efe7dc] bg-[#fffdf8] px-3 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0 truncate">
                                <strong className="text-[#211b29]">{vl.label}</strong>{" "}
                                <span className="font-mono text-[10px] text-[#5a5064]">
                                  /l/{vl.slug}
                                </span>
                              </div>
                              <div className="flex items-center gap-2 text-[10px] text-[#5a5064]">
                                <span>
                                  {vl.clicksFiltered} human / {vl.clicksTotal} total clicks
                                </span>
                                <span className="rounded bg-[#f5ede2] px-1.5 py-0.5 font-semibold text-[#211b29]">
                                  {vl.isActive ? "active" : "archived"}
                                </span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {selectedDetail.recoveryAudit.length > 0 && (
                      <div data-testid="activity-recovery-audit">
                        <h3 className="text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                          Recovery Audit History ({selectedDetail.recoveryAudit.length})
                        </h3>
                        <ul className="mt-2 space-y-1">
                          {selectedDetail.recoveryAudit.map((ra) => (
                            <li
                              key={ra.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#efe7dc] bg-[#fffdf8] px-3 py-1.5 text-[11px]"
                            >
                              <span>
                                <strong className="text-[#211b29]">{ra.operation}</strong>
                                {ra.previousDeliveryState && ra.newDeliveryState
                                  ? ` (${ra.previousDeliveryState} -> ${ra.newDeliveryState})`
                                  : ""}
                                {ra.reason ? ` · ${ra.reason}` : ""}
                              </span>
                              <span className="text-[10px] text-[#877c8f]">
                                {formatUtcDateTime(ra.createdAt)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}

          {hasMore && nextCursor && (
            <div className="flex justify-center">
              <button
                type="button"
                data-testid="activity-load-more"
                disabled={!hydrated || loadingMore}
                onClick={() =>
                  void fetchActivity({
                    targetStatus: statusFilter,
                    targetAutomationId: automationId,
                    targetChannelId: channelId,
                    cursor: nextCursor,
                    append: true,
                  })
                }
                className="inline-flex min-h-10 items-center rounded-lg border border-[#dfd5c7] bg-[#fffdf8] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-60"
              >
                {loadingMore
                  ? messages.common.loading
                  : messages.activity.loadMore}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
