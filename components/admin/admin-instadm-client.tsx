"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  PauseCircle,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlock,
  Wrench,
} from "lucide-react";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import {
  formatAdminUtc,
  type AdminInstadmOverviewPayload,
} from "@/lib/server/admin/instadm-control-core";
import type { MaintenanceTaskKey } from "@/lib/server/instadm/maintenance/types";

interface AdminInstadmCapabilities {
  canOperate: boolean;
  canManageFlags: boolean;
  canPauseWorkspaces: boolean;
}

interface UnknownAttemptItem {
  attempt_id: string;
  workspace_id: string;
  delivery_id: string;
  action_id: string;
  action_kind: string;
  provider_mode: string;
  provider_error_code?: string | null;
  sanitized_summary?: string | null;
  reserved_at?: string | null;
}

interface CooldownConnectionItem {
  connection_id: string;
  workspace_id: string;
  ig_username: string;
  provider_mode: string;
  cooldown_until: string;
  cooldown_reason?: string | null;
}

function asObj(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function healthBadgeClass(status: string): string {
  switch (status) {
    case "healthy":
      return "bg-emerald-100 text-emerald-900 border-emerald-200";
    case "degraded":
    case "stale_heartbeat":
      return "bg-amber-100 text-amber-900 border-amber-200";
    case "paused":
      return "bg-[#f0eafa] text-[#473b4b] border-[#d8caed]";
    case "offline":
    case "config_unavailable":
      return "bg-red-100 text-red-900 border-red-200";
    default:
      return "bg-[#faf6f0] text-[#514754] border-[#e5dcd1]";
  }
}

function taskStatusClass(status: string): string {
  switch (status) {
    case "succeeded":
      return "bg-emerald-100 text-emerald-900";
    case "running":
      return "bg-sky-100 text-sky-900";
    case "partial_failure":
    case "paused":
      return "bg-amber-100 text-amber-900";
    case "failed":
      return "bg-red-100 text-red-900";
    default:
      return "bg-[#faf6f0] text-[#514754]";
  }
}

export function AdminInstadmClient({
  initialOverview,
  initialQuery = "",
  capabilities,
}: {
  initialOverview: AdminInstadmOverviewPayload;
  initialQuery?: string;
  capabilities: AdminInstadmCapabilities;
}) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const [overview, setOverview] = useState<AdminInstadmOverviewPayload>(initialOverview);
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [taskModal, setTaskModal] = useState<{
    taskKey: MaintenanceTaskKey;
    description: string;
  } | null>(null);
  const [taskReason, setTaskReason] = useState("");
  const [taskForce, setTaskForce] = useState(true);

  const [flagModal, setFlagModal] = useState<{
    key: string;
    currentEnabled: boolean;
  } | null>(null);
  const [flagReason, setFlagReason] = useState("");

  const [wsModal, setWsModal] = useState<{
    id: string;
    name: string;
    paused: boolean;
  } | null>(null);
  const [wsReason, setWsReason] = useState("");

  const [reconcileModal, setReconcileModal] = useState<UnknownAttemptItem | null>(null);
  const [reconcileResolution, setReconcileResolution] = useState<
    "confirmed_accepted" | "confirmed_not_sent"
  >("confirmed_not_sent");
  const [reconcileEvidenceType, setReconcileEvidenceType] = useState("operator_log_audit");
  const [reconcileEvidenceRef, setReconcileEvidenceRef] = useState("");
  const [reconcileReason, setReconcileReason] = useState("");

  const [busyAction, setBusyAction] = useState(false);

  async function refreshOverview(queryOverride?: string) {
    setLoading(true);
    try {
      const q = (queryOverride ?? searchQuery).trim();
      const url = q
        ? `/api/admin/instadm/overview?q=${encodeURIComponent(q)}`
        : "/api/admin/instadm/overview";
      const res = await fetch(url, { cache: "no-store" });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok || !payload.overview) {
        throw new Error(payload?.error?.message || "Could not load InstaDM admin overview.");
      }
      setOverview(payload.overview as AdminInstadmOverviewPayload);
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to refresh admin overview.",
      });
    } finally {
      setLoading(false);
    }
  }

  function stepUpSuffix(status: number): string {
    return status === 428
      ? " Re-verify privileged access in the admin sidebar."
      : "";
  }

  async function handleRunTask() {
    if (!taskModal) return;
    setBusyAction(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/instadm/overview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "run_maintenance_task",
          taskKey: taskModal.taskKey,
          force: taskForce,
          reason: taskReason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `${payload?.error?.message || "Maintenance execution failed."}${stepUpSuffix(res.status)}`
        );
      }
      const r = asObj(payload.result);
      setBanner({
        kind: "ok",
        text: `Task ${taskModal.taskKey} completed with status "${String(r.status || "ok")}" (processed ${Number(r.itemsProcessed ?? 0)}/${Number(r.itemsScanned ?? 0)}).`,
      });
      setTaskModal(null);
      setTaskReason("");
      await refreshOverview();
      router.refresh();
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Maintenance execution failed.",
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleReclaimExpiredLeases() {
    setBusyAction(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/instadm/queues", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reclaim_expired_leases" }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `${payload?.error?.message || "Failed to reclaim expired leases."}${stepUpSuffix(res.status)}`
        );
      }
      setBanner({
        kind: "ok",
        text: "Expired queue leases reclaimed and logged.",
      });
      await refreshOverview();
      router.refresh();
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Failed to reclaim expired leases.",
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleToggleFlag() {
    if (!flagModal) return;
    setBusyAction(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/flags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: flagModal.key,
          isEnabled: !flagModal.currentEnabled,
          reason: flagReason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `${payload?.error?.message || "Feature flag update failed."}${stepUpSuffix(res.status)}`
        );
      }
      setBanner({
        kind: "ok",
        text: `Updated flag ${flagModal.key} (${!flagModal.currentEnabled ? "enabled" : "disabled"}) and audited.`,
      });
      setFlagModal(null);
      setFlagReason("");
      await refreshOverview();
      router.refresh();
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Feature flag update failed.",
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleWorkspacePauseToggle() {
    if (!wsModal) return;
    setBusyAction(true);
    setBanner(null);
    try {
      const nextPaused = !wsModal.paused;
      const res = await fetch(`/api/admin/workspaces/${wsModal.id}/instadm`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          paused: nextPaused,
          reason: wsReason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `${payload?.error?.message || "Workspace InstaDM update failed."}${stepUpSuffix(res.status)}`
        );
      }
      setBanner({
        kind: "ok",
        text: `Workspace "${wsModal.name}" InstaDM set to ${nextPaused ? "Paused" : "Active"} (BioLink unchanged).`,
      });
      setWsModal(null);
      setWsReason("");
      await refreshOverview();
      router.refresh();
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Workspace InstaDM update failed.",
      });
    } finally {
      setBusyAction(false);
    }
  }

  async function handleReconcileUnknownAttempt() {
    if (!reconcileModal) return;
    setBusyAction(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/instadm/queues", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "reconcile_attempt",
          attemptId: reconcileModal.attempt_id,
          resolution: reconcileResolution,
          evidenceType: reconcileEvidenceType.trim(),
          evidenceRef: reconcileEvidenceRef.trim() || undefined,
          reason: reconcileReason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          `${payload?.error?.message || "Attempt reconciliation failed."}${stepUpSuffix(res.status)}`
        );
      }
      setBanner({
        kind: "ok",
        text: `Send attempt ${reconcileModal.attempt_id.slice(0, 8)} reconciled as ${reconcileResolution}.`,
      });
      setReconcileModal(null);
      setReconcileReason("");
      setReconcileEvidenceRef("");
      await refreshOverview();
      router.refresh();
    } catch (err) {
      setBanner({
        kind: "err",
        text: err instanceof Error ? err.message : "Attempt reconciliation failed.",
      });
    } finally {
      setBusyAction(false);
    }
  }

  const inbound = asObj(overview.queueHealth.inbound_queue);
  const outbound = asObj(overview.queueHealth.outbound_queue);
  const attempts1h = asObj(overview.queueHealth.recent_attempts_1h);
  const unknownAttempts = Array.isArray(overview.queueHealth.unknown_outcome_attempts)
    ? (overview.queueHealth.unknown_outcome_attempts as UnknownAttemptItem[])
    : [];
  const cooldownConnections = Array.isArray(overview.queueHealth.cooldown_connections)
    ? (overview.queueHealth.cooldown_connections as CooldownConnectionItem[])
    : [];

  const inboundPending = Number(inbound.ready ?? 0) + Number(inbound.delayed ?? 0);
  const outboundPending = Number(outbound.ready ?? 0) + Number(outbound.delayed ?? 0);
  const totalDeadLetters =
    Number(inbound.dead_letter ?? 0) + Number(outbound.dead_letter ?? 0);

  return (
    <div className="space-y-6">
      <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <div className="mb-1.5 inline-flex items-center gap-2 rounded-full border border-[#f36b3f]/30 bg-[#f36b3f]/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-[#b84a27]">
            <Bot className="h-3.5 w-3.5" />
            InstaDM Platform Operations
          </div>
          <h1 className="font-editorial text-3xl font-semibold text-[#211b29]">
            InstaDM control center
          </h1>
          <p className="mt-1 text-xs text-[#5e5563]">
            Safe non-secret supervision for worker leases, queue backlogs, maintenance schedules, key rotation, workspace isolation, and Meta deletion compliance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider ${healthBadgeClass(overview.healthAssessment.status)}`}
          >
            <Activity className="h-3.5 w-3.5" />
            Workers: {overview.healthAssessment.status}
          </span>
          <button
            type="button"
            disabled={!hydrated || loading}
            onClick={() => void refreshOverview()}
            className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#e5dcd1] bg-[#fffdf8] px-3.5 py-2 text-[11px] font-bold text-[#211b29] hover:border-[#f36b3f] disabled:opacity-50"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 text-[#f36b3f]" />
            )}
            Refresh
          </button>
          {capabilities.canOperate ? (
            <button
              type="button"
              disabled={!hydrated || busyAction}
              onClick={() => void handleReclaimExpiredLeases()}
              className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#211b29] px-3.5 py-2 text-[11px] font-bold text-white hover:bg-[#332a3e] disabled:opacity-50"
            >
              <Wrench className="h-3.5 w-3.5 text-[#f7c47f]" />
              Reclaim stale leases
            </button>
          ) : null}
        </div>
      </header>

      {banner ? (
        <div
          role={banner.kind === "err" ? "alert" : "status"}
          className={`rounded-lg border px-4 py-3 text-xs font-semibold ${
            banner.kind === "err"
              ? "border-red-200 bg-red-50 text-red-900"
              : "border-emerald-200 bg-emerald-50 text-emerald-900"
          }`}
        >
          {banner.text}
        </div>
      ) : null}

      {/* Safety Posture & Pilot Guardrails */}
      <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-xs font-bold text-[#211b29]">
              Pilot isolation &amp; runtime killswitches
            </h2>
            <p className="mt-0.5 text-[11px] text-[#5e5563]">
              Observed {formatAdminUtc(overview.observedAt)}. Live Instagram dispatch stays fail-closed paused during the BioLink V1.0 pilot.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                overview.safety.liveAutomationPaused
                  ? "bg-amber-100 text-amber-900"
                  : "bg-emerald-100 text-emerald-900"
              }`}
            >
              <ShieldCheck className="h-3 w-3" />
              Live Dispatch: {overview.safety.liveAutomationPaused ? "Paused (Pilot Safe)" : "Active"}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                overview.safety.liveWebhooksPaused
                  ? "bg-amber-100 text-amber-900"
                  : "bg-emerald-100 text-emerald-900"
              }`}
            >
              Live Webhooks: {overview.safety.liveWebhooksPaused ? "Paused" : "Active"}
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ${
                overview.safety.sandboxEnabled
                  ? "bg-emerald-100 text-emerald-900"
                  : "bg-[#faf6f0] text-[#514754]"
              }`}
            >
              Sandbox: {overview.safety.sandboxEnabled ? "Enabled" : "Disabled"}
            </span>
            {overview.safety.globalKillswitchActive ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2.5 py-1 text-[10px] font-bold text-red-900">
                <ShieldAlert className="h-3 w-3" />
                GLOBAL KILLSWITCH ACTIVE
              </span>
            ) : null}
          </div>
        </div>

        <div className="mt-4 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {overview.flags.map((flag) => {
            const lockedForPilot =
              flag.key.startsWith("feature.instagram_") ||
              flag.key.startsWith("killswitch.instagram") ||
              flag.key.startsWith("killswitch.automation");
            return (
              <div
                key={flag.key}
                className="flex items-center justify-between gap-3 rounded-lg border border-[#eee8e0] bg-[#faf6f0] px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono text-[11px] font-bold text-[#211b29]">
                    {flag.key}
                  </div>
                  <div className="truncate text-[10px] text-[#5e5563]">
                    {flag.description || "Operational control flag"}
                  </div>
                </div>
                {capabilities.canManageFlags && !lockedForPilot ? (
                  <button
                    type="button"
                    disabled={!hydrated || busyAction}
                    onClick={() =>
                      setFlagModal({ key: flag.key, currentEnabled: flag.isEnabled })
                    }
                    className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-[10px] font-bold ${
                      flag.isEnabled
                        ? flag.key.startsWith("killswitch.")
                          ? "bg-red-700 text-white"
                          : "bg-emerald-700 text-white"
                        : "border border-[#ded5ca] bg-white text-[#211b29]"
                    }`}
                  >
                    {flag.isEnabled ? <Unlock className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                    {flag.isEnabled ? "On" : "Off"}
                  </button>
                ) : (
                  <span className="shrink-0 rounded-md border border-[#ded5ca] bg-white px-2.5 py-1 text-[10px] font-bold text-[#514754]">
                    {flag.isEnabled ? "On" : "Pilot Off"}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="text-[11px] font-semibold text-[#5e5563]">Queue backlog (Pending)</div>
          <div className="my-1.5 font-editorial text-3xl font-semibold text-[#211b29]">
            {(inboundPending + outboundPending).toLocaleString()}
          </div>
          <div className="text-[10px] text-[#5e5563]">
            Inbound: {inboundPending} (live {Number(inbound.live_pending ?? 0)}) &middot; Outbound: {outboundPending}
          </div>
        </section>

        <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="text-[11px] font-semibold text-[#5e5563]">Workers &amp; 1h throughput</div>
          <div className="my-1.5 font-editorial text-3xl font-semibold text-[#211b29]">
            {overview.healthAssessment.freshWorkers} fresh / {overview.healthAssessment.staleWorkers} stale
          </div>
          <div className="text-[10px] text-[#5e5563]">
            Accepted 1h: {Number(attempts1h.accepted_1h ?? 0)} &middot; Avg dispatch: {overview.healthAssessment.avgDispatchMs1h}ms
          </div>
        </section>

        <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="text-[11px] font-semibold text-[#5e5563]">
            Unknown outcomes &amp; DLQ
          </div>
          <div className="my-1.5 font-editorial text-3xl font-semibold text-[#211b29]">
            {unknownAttempts.length} unknown &middot; {totalDeadLetters} DLQ
          </div>
          <div className="text-[10px] text-[#5e5563]">
            Requires manual reconciliation before any retry
          </div>
        </section>

        <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="text-[11px] font-semibold text-[#5e5563]">
            Connections &amp; Keyring
          </div>
          <div className="my-1.5 font-editorial text-3xl font-semibold text-[#211b29]">
            {overview.connectionSummary.connected} connected
          </div>
          <div className="text-[10px] text-[#5e5563]">
            Paused WS: {overview.workspaceCounts.instadmPaused}/{overview.workspaceCounts.total} &middot; Key rotation left: {overview.keyring.totalRemainingRotation}
          </div>
        </section>
      </div>

      {/* Operational Alerts & Unknown Attempt Triage */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <h2 className="mb-3 flex items-center gap-2 text-xs font-bold text-[#211b29]">
            <AlertTriangle className="h-3.5 w-3.5 text-[#f36b3f]" />
            Active reliability alerts ({overview.healthAssessment.alerts.length})
          </h2>
          {overview.healthAssessment.alerts.length ? (
            <ul className="space-y-2">
              {overview.healthAssessment.alerts.map((alert, idx) => (
                <li
                  key={`${alert.code}-${idx}`}
                  className="rounded-md border border-[#eee8e0] bg-[#faf6f0] px-3 py-2 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10px] font-bold text-[#211b29]">
                      {alert.code}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${
                        alert.severity === "critical"
                          ? "bg-red-100 text-red-900"
                          : alert.severity === "warning"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-[#f0eafa] text-[#473b4b]"
                      }`}
                    >
                      {alert.severity}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-[#514754]">{alert.message}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex items-center gap-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4" />
              No active queue, lease, or maintenance alerts.
            </p>
          )}
        </section>

        <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <h2 className="mb-3 flex items-center gap-2 text-xs font-bold text-[#211b29]">
            <ShieldAlert className="h-3.5 w-3.5 text-[#f36b3f]" />
            Uncertain outbound attempts ({unknownAttempts.length})
          </h2>
          {unknownAttempts.length ? (
            <div className="space-y-2">
              {unknownAttempts.slice(0, 8).map((att) => (
                <div
                  key={att.attempt_id}
                  className="flex flex-col justify-between gap-2 rounded-md border border-[#eee8e0] bg-[#faf6f0] p-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] font-bold text-[#211b29]">
                      {att.action_kind} &middot; {att.provider_mode}
                    </div>
                    <div className="truncate text-[10px] text-[#5e5563]">
                      {att.sanitized_summary || att.provider_error_code || "Interrupted during HTTP dispatch"}
                    </div>
                  </div>
                  {capabilities.canOperate ? (
                    <button
                      type="button"
                      disabled={!hydrated}
                      onClick={() => {
                        setReconcileModal(att);
                        setReconcileResolution("confirmed_not_sent");
                      }}
                      className="shrink-0 rounded-md bg-[#211b29] px-2.5 py-1.5 text-[10px] font-bold text-white"
                    >
                      Reconcile
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[#5e5563]">
              Zero uncertain (`outcome_unknown`) outbound attempts pending reconciliation.
            </p>
          )}
        </section>
      </div>

      {/* Maintenance Orchestrator Tasks & Recent Runs */}
      <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
        <div className="border-b border-[#e5dcd1] px-4 py-3">
          <h2 className="text-xs font-bold text-[#211b29]">
            Maintenance tasks ({overview.maintenance.tasks.length})
          </h2>
          <p className="mt-0.5 text-[10px] text-[#5e5563]">
            Database-leased maintenance orchestrator across token refresh, key rotation, lease reclamation, reconciliation, and privacy cleanup.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#514754]">
                <th className="px-4 py-3">Task</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Cadence</th>
                <th className="px-4 py-3">Last succeeded</th>
                <th className="px-4 py-3">Next eligible</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eee8e0]">
              {overview.maintenance.tasks.map((task) => (
                <tr key={task.taskKey} className="hover:bg-[#fff8f2]">
                  <td className="px-4 py-3">
                    <div className="font-mono text-[11px] font-bold text-[#211b29]">
                      {task.taskKey}
                    </div>
                    <div className="mt-0.5 text-[10px] text-[#5e5563]">
                      {task.description}
                    </div>
                    {task.lastErrorSummary ? (
                      <div className="mt-1 text-[10px] text-amber-800">
                        {task.lastErrorCode ? `[${task.lastErrorCode}] ` : ""}
                        {task.lastErrorSummary}
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${taskStatusClass(task.status)}`}
                    >
                      {task.status}
                    </span>
                    {task.consecutiveFailures > 0 ? (
                      <div className="mt-1 text-[10px] font-semibold text-red-800">
                        {task.consecutiveFailures} failure(s)
                      </div>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-[#514754]">
                    {task.cadenceSeconds}s
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[10px] text-[#5e5563]">
                    {formatAdminUtc(task.lastSucceededAt)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-[10px] text-[#5e5563]">
                    {formatAdminUtc(task.nextEligibleAt)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {capabilities.canOperate ? (
                      <button
                        type="button"
                        disabled={!hydrated || busyAction}
                        onClick={() =>
                          setTaskModal({
                            taskKey: task.taskKey,
                            description: task.description,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-md border border-[#ded5ca] bg-white px-2.5 py-1.5 text-[10px] font-bold text-[#211b29] hover:border-[#f36b3f]"
                      >
                        <Play className="h-3 w-3 text-[#f36b3f]" />
                        Run now
                      </button>
                    ) : (
                      <span className="text-[10px] text-[#5e5563]">Read-only</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Recent Worker Leases & Cooldowns */}
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="border-b border-[#e5dcd1] px-4 py-3">
            <h2 className="text-xs font-bold text-[#211b29]">
              Worker leases ({overview.healthAssessment.workers.length})
            </h2>
            <p className="mt-0.5 text-[10px] text-[#5e5563]">
              Active, stale heartbeat, draining, and stopped worker instances.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#514754]">
                  <th className="px-4 py-2.5">Worker</th>
                  <th className="px-4 py-2.5">State</th>
                  <th className="px-4 py-2.5">Processed</th>
                  <th className="px-4 py-2.5">Heartbeat age</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eee8e0]">
                {overview.healthAssessment.workers.length ? (
                  overview.healthAssessment.workers.slice(0, 12).map((w) => (
                    <tr key={`${w.workerId}-${w.queueName}`}>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[11px] font-bold text-[#211b29]">
                          {w.workerId}
                        </div>
                        <div className="text-[10px] text-[#5e5563]">
                          {w.queueName} {w.hostname ? `· ${w.hostname}` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${
                            w.classification === "active"
                              ? "bg-emerald-100 text-emerald-900"
                              : w.classification === "stale_heartbeat"
                                ? "bg-amber-100 text-amber-900"
                                : "bg-[#faf6f0] text-[#514754]"
                          }`}
                        >
                          {w.classification}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#211b29]">
                        {w.processedCount}
                      </td>
                      <td className="px-4 py-2.5 text-[10px] text-[#5e5563]">
                        {w.heartbeatAgeSeconds}s ago
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-[#5e5563]">
                      No worker heartbeats recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Keyring & Recent Maintenance Runs */}
        <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="border-b border-[#e5dcd1] px-4 py-3">
            <h2 className="flex items-center gap-2 text-xs font-bold text-[#211b29]">
              <KeyRound className="h-3.5 w-3.5 text-[#f36b3f]" />
              Credential keyring &amp; rate-limit cooldowns
            </h2>
            <p className="mt-0.5 text-[10px] text-[#5e5563]">
              Only key fingerprints (`key_id`) and counts appear here; secrets are never read or returned.
            </p>
          </div>
          <div className="space-y-3 p-4 text-xs">
            <div className="grid grid-cols-2 gap-2.5 rounded-lg border border-[#eee8e0] bg-[#faf6f0] p-3">
              <div>
                <div className="text-[10px] text-[#5e5563]">Primary Key ID</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#211b29]">
                  {overview.keyring.primaryKeyId || "Not configured"}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#5e5563]">Previous Keys Loaded</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#211b29]">
                  {overview.keyring.previousKeysCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#5e5563]">IG Credentials On Primary</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#211b29]">
                  {overview.keyring.instagramOnPrimary}/{overview.keyring.instagramTotal}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#5e5563]">Buffer On Primary</div>
                <div className="mt-0.5 font-mono text-xs font-bold text-[#211b29]">
                  {overview.keyring.bufferOnPrimary}/{overview.keyring.bufferTotal}
                </div>
              </div>
            </div>

            <div>
              <div className="mb-1.5 text-[11px] font-bold text-[#211b29]">
                Active rate-limit cooldowns ({cooldownConnections.length})
              </div>
              {cooldownConnections.length ? (
                <ul className="space-y-1.5">
                  {cooldownConnections.map((cd) => (
                    <li
                      key={cd.connection_id}
                      className="flex items-center justify-between rounded border border-[#eee8e0] bg-[#faf6f0] px-2.5 py-1.5 text-[11px]"
                    >
                      <span className="font-mono font-bold text-[#211b29]">
                        @{cd.ig_username} ({cd.provider_mode})
                      </span>
                      <span className="text-[#5e5563]">
                        until {formatAdminUtc(cd.cooldown_until)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[11px] text-[#5e5563]">
                  No Instagram accounts are currently throttled.
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Workspaces InstaDM Isolation & Connections */}
      <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
        <div className="flex flex-col justify-between gap-3 border-b border-[#e5dcd1] px-4 py-3 sm:flex-row sm:items-center">
          <div>
            <h2 className="text-xs font-bold text-[#211b29]">
              Workspace InstaDM isolation
            </h2>
            <p className="mt-0.5 text-[10px] text-[#5e5563]">
              Pause or resume InstaDM per workspace without interrupting the creator&apos;s BioLink website.
            </p>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void refreshOverview(searchQuery);
            }}
            className="flex items-center gap-2"
          >
            <label htmlFor="admin-instadm-ws-search" className="sr-only">
              Search workspaces
            </label>
            <input
              id="admin-instadm-ws-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter workspace slug/name..."
              maxLength={80}
              className="rounded-md border border-[#ded5ca] bg-white px-2.5 py-1.5 text-xs text-[#211b29] outline-none focus:border-[#f36b3f]"
            />
            <button
              type="submit"
              disabled={!hydrated || loading}
              className="rounded-md bg-[#211b29] px-3 py-1.5 text-[11px] font-bold text-white"
            >
              Filter
            </button>
          </form>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#514754]">
                <th className="px-4 py-3">Workspace</th>
                <th className="px-4 py-3">Kind</th>
                <th className="px-4 py-3">Workspace Status</th>
                <th className="px-4 py-3">InstaDM State</th>
                <th className="px-4 py-3 text-right">Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eee8e0]">
              {overview.workspaces.length ? (
                overview.workspaces.map((ws) => (
                  <tr key={ws.id} className="hover:bg-[#fff8f2]">
                    <td className="px-4 py-2.5">
                      <div className="font-bold text-[#211b29]">{ws.name}</div>
                      <div className="font-mono text-[10px] text-[#5e5563]">
                        @{ws.slug}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 uppercase text-[10px] text-[#514754]">
                      {ws.workspaceKind}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="rounded-full bg-[#faf6f0] px-2 py-0.5 text-[10px] font-bold uppercase text-[#514754]">
                        {ws.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          ws.instadmPaused
                            ? "bg-amber-100 text-amber-900"
                            : "bg-[#f0eafa] text-[#473b4b]"
                        }`}
                      >
                        <PauseCircle className="h-3 w-3" />
                        {ws.instadmPaused ? "Paused" : "Active"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {capabilities.canPauseWorkspaces ? (
                        <button
                          type="button"
                          disabled={!hydrated || busyAction}
                          onClick={() =>
                            setWsModal({
                              id: ws.id,
                              name: ws.name,
                              paused: ws.instadmPaused,
                            })
                          }
                          className="rounded-md border border-[#ded5ca] bg-white px-2.5 py-1 text-[10px] font-bold text-[#211b29] hover:border-[#f36b3f]"
                        >
                          {ws.instadmPaused ? "Resume DM" : "Pause DM"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={5} className="px-4 py-6 text-center text-xs text-[#5e5563]">
                    No workspaces matched this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Instagram Connections + Meta Data Deletion Ledger + Audit History */}
      <div className="grid gap-4 xl:grid-cols-2">
        <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="border-b border-[#e5dcd1] px-4 py-3">
            <h2 className="text-xs font-bold text-[#211b29]">
              Meta data deletion receipts ({overview.metaDeletionSummary.total})
            </h2>
            <p className="mt-0.5 text-[10px] text-[#5e5563]">
              Completed: {overview.metaDeletionSummary.completed} &middot; Pending: {overview.metaDeletionSummary.pending} &middot; Failed: {overview.metaDeletionSummary.failed}
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#514754]">
                  <th className="px-4 py-2.5">Confirmation Code</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Revoked</th>
                  <th className="px-4 py-2.5">Requested</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eee8e0]">
                {overview.metaDeletions.length ? (
                  overview.metaDeletions.slice(0, 10).map((req) => (
                    <tr key={req.id}>
                      <td className="px-4 py-2.5 font-mono text-[11px] font-bold text-[#211b29]">
                        {req.confirmationCode}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="rounded-full bg-[#faf6f0] px-2 py-0.5 text-[9px] font-bold uppercase text-[#514754]">
                          {req.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#211b29]">
                        {req.connectionsRevoked}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-[10px] text-[#5e5563]">
                        {formatAdminUtc(req.requestedAt)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-[#5e5563]">
                      No Meta data deletion requests recorded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
          <div className="border-b border-[#e5dcd1] px-4 py-3">
            <h2 className="text-xs font-bold text-[#211b29]">
              Recent maintenance runs ({overview.maintenance.recentRuns.length})
            </h2>
            <p className="mt-0.5 text-[10px] text-[#5e5563]">
              Audited run durations, processed item counts, and failure classifications.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#514754]">
                  <th className="px-4 py-2.5">Task / Trigger</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Processed</th>
                  <th className="px-4 py-2.5">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#eee8e0]">
                {overview.maintenance.recentRuns.length ? (
                  overview.maintenance.recentRuns.slice(0, 10).map((run) => (
                    <tr key={run.id}>
                      <td className="px-4 py-2.5">
                        <div className="font-mono text-[11px] font-bold text-[#211b29]">
                          {run.taskKey}
                        </div>
                        <div className="text-[10px] text-[#5e5563]">
                          {run.triggerSource} {run.durationMs !== null ? `· ${run.durationMs}ms` : ""}
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${taskStatusClass(run.status)}`}
                        >
                          {run.status}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#211b29]">
                        {run.itemsProcessed}/{run.itemsScanned}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-[10px] text-[#5e5563]">
                        {formatAdminUtc(run.startedAt)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={4} className="px-4 py-6 text-center text-xs text-[#5e5563]">
                      No recent maintenance runs logged.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* Run Maintenance Task Modal */}
      {taskModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="run-maint-task-title"
        >
          <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl">
            <h2 id="run-maint-task-title" className="text-base font-bold">
              Trigger maintenance task
            </h2>
            <p className="mt-1 font-mono text-xs text-[#b84a27]">{taskModal.taskKey}</p>
            <p className="mt-1 text-xs text-[#5e5563]">{taskModal.description}</p>
            <label className="mt-4 flex items-center gap-2 text-xs font-semibold text-[#211b29]">
              <input
                type="checkbox"
                checked={taskForce}
                onChange={(e) => setTaskForce(e.target.checked)}
              />
              Force run even if cadence is not due (`NOT_DUE` override)
            </label>
            <label className="mt-3 block text-xs font-semibold">
              Operational audit reason
              <textarea
                required
                minLength={5}
                maxLength={500}
                rows={3}
                value={taskReason}
                onChange={(e) => setTaskReason(e.target.value)}
                placeholder="Explain why this manual run is required..."
                className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTaskModal(null)}
                className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction || taskReason.trim().length < 5}
                onClick={() => void handleRunTask()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busyAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Execute task
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Feature Flag Modal */}
      {flagModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="toggle-flag-title"
        >
          <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl">
            <h2 id="toggle-flag-title" className="text-base font-bold">
              {flagModal.currentEnabled ? "Disable" : "Enable"} {flagModal.key}
            </h2>
            <p className="mt-1 text-xs text-[#5e5563]">
              Requires step-up verification and writes an immutable entry to admin audit logs.
            </p>
            <label className="mt-4 block text-xs font-semibold">
              Audit reason
              <textarea
                required
                minLength={5}
                maxLength={500}
                rows={3}
                value={flagReason}
                onChange={(e) => setFlagReason(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFlagModal(null)}
                className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction || flagReason.trim().length < 5}
                onClick={() => void handleToggleFlag()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busyAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Confirm change
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Workspace InstaDM Pause/Resume Modal */}
      {wsModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ws-instadm-modal-title"
        >
          <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl">
            <h2 id="ws-instadm-modal-title" className="text-base font-bold">
              {wsModal.paused ? "Resume InstaDM" : "Pause InstaDM"} for {wsModal.name}
            </h2>
            <p className="mt-1 text-xs text-[#5e5563]">
              Isolates InstaDM automation without disrupting BioLink pages or public publishing.
            </p>
            <label className="mt-4 block text-xs font-semibold">
              Audit reason
              <textarea
                required
                minLength={5}
                maxLength={500}
                rows={3}
                value={wsReason}
                onChange={(e) => setWsReason(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setWsModal(null)}
                className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction || wsReason.trim().length < 5}
                onClick={() => void handleWorkspacePauseToggle()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busyAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Confirm
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Reconcile Outcome Unknown Modal */}
      {reconcileModal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reconcile-attempt-title"
        >
          <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl">
            <h2 id="reconcile-attempt-title" className="text-base font-bold">
              Reconcile uncertain send attempt
            </h2>
            <p className="mt-1 font-mono text-[11px] text-[#5e5563]">
              Attempt {reconcileModal.attempt_id} &middot; {reconcileModal.action_kind}
            </p>
            <label className="mt-3 block text-xs font-semibold">
              Resolution
              <select
                value={reconcileResolution}
                onChange={(e) =>
                  setReconcileResolution(
                    e.target.value as "confirmed_accepted" | "confirmed_not_sent"
                  )
                }
                className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2 text-xs"
              >
                <option value="confirmed_not_sent">
                  confirmed_not_sent (safe to requeue manually)
                </option>
                <option value="confirmed_accepted">
                  confirmed_accepted (provider delivered message)
                </option>
              </select>
            </label>
            <label className="mt-3 block text-xs font-semibold">
              Evidence type
              <input
                value={reconcileEvidenceType}
                onChange={(e) => setReconcileEvidenceType(e.target.value)}
                maxLength={80}
                className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2 text-xs"
              />
            </label>
            <label className="mt-3 block text-xs font-semibold">
              Evidence reference (optional)
              <input
                value={reconcileEvidenceRef}
                onChange={(e) => setReconcileEvidenceRef(e.target.value)}
                maxLength={160}
                placeholder="Meta trace id or support ticket"
                className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2 text-xs"
              />
            </label>
            <label className="mt-3 block text-xs font-semibold">
              Reason
              <textarea
                required
                minLength={5}
                maxLength={400}
                rows={2}
                value={reconcileReason}
                onChange={(e) => setReconcileReason(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white p-2.5 text-xs"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReconcileModal(null)}
                className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  busyAction ||
                  !reconcileEvidenceType.trim() ||
                  reconcileReason.trim().length < 5
                }
                onClick={() => void handleReconcileUnknownAttempt()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busyAction ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Record reconciliation
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
