"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Layers,
  Lock,
  MousePointerClick,
  Plus,
  Send,
  ShieldCheck,
  Users,
  Zap,
} from "lucide-react";
import type { DashboardAnalyticsDto } from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { formatUtcShortDate } from "@/components/instadm/ui-helpers";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";

function OperatingModeBanner({ snapshot }: { snapshot: InstadmAccessSnapshot }) {
  if (snapshot.killswitchActive) {
    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900"
      >
        <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
        <div>
          <p className="font-bold">InstaDM global kill switch is active</p>
          <p className="mt-1 text-xs">
            {snapshot.denialReason ||
              "InstaDM automation operations are paused globally. Workspace administration remains accessible while execution stays disabled."}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.activeWorkspace?.instadmPaused) {
    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
      >
        <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
        <div>
          <p className="font-bold">InstaDM paused for this workspace</p>
          <p className="mt-1 text-xs">
            {snapshot.activeWorkspace.instadmPausedReason ||
              "An administrator paused InstaDM operations for this workspace."}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.mode === "SANDBOX") {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-[#e3c78d] bg-[#fdf4df] p-4 text-sm text-[#573e09]"
      >
        <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5 text-[#8a5d0a]" aria-hidden="true" />
        <div>
          <p className="font-bold">Sandbox mode enabled · Live Meta dispatch locked</p>
          <p className="mt-1 text-xs">
            Automations, follow gates, tracked links, contacts, Buffer scheduling, and delivery logs run end-to-end in Sandbox PostgreSQL while live Instagram OAuth and live webhook dispatch stay locked.
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.mode === "DISABLED") {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-[#ddd4c8] bg-[#fffdf8] p-4 text-sm text-[#3d3440]"
      >
        <Lock className="h-5 w-5 shrink-0 mt-0.5 text-[#6b606e]" aria-hidden="true" />
        <div>
          <p className="font-bold">InstaDM automation mode is currently disabled</p>
          <p className="mt-1 text-xs">
            {snapshot.denialReason ||
              "Automated Instagram execution is turned off by environment or feature configuration."}
          </p>
        </div>
      </div>
    );
  }

  return null;
}

export function InstadmOverviewClient({
  snapshot,
  connectedAccountCount = 0,
  initialAnalytics = null,
}: {
  snapshot: InstadmAccessSnapshot;
  connectedAccountCount?: number;
  initialAnalytics?: DashboardAnalyticsDto | null;
}) {
  const hydrated = useIsHydrated();
  const activeWs = snapshot.activeWorkspace;
  const [analytics, setAnalytics] = useState<DashboardAnalyticsDto | null>(
    initialAnalytics
  );
  const [days, setDays] = useState<number>(initialAnalytics?.range.days ?? 30);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);

  const canWriteAutomations = Boolean(
    activeWs?.permissions.includes("automations.write")
  );
  const canReadAnalytics = Boolean(
    activeWs?.permissions.includes("analytics.read")
  );

  async function handleDaysChange(nextDays: number) {
    if (!activeWs) return;
    setDays(nextDays);
    setLoadingAnalytics(true);
    try {
      const res = await fetch(
        `/api/instadm/dashboard?workspaceId=${encodeURIComponent(activeWs.id)}&days=${nextDays}`
      );
      const body = (await res.json()) as {
        ok?: boolean;
        analytics?: DashboardAnalyticsDto;
      };
      if (res.ok && body.analytics) {
        setAnalytics(body.analytics);
      }
    } finally {
      setLoadingAnalytics(false);
    }
  }

  const maxDailyCount = Math.max(
    1,
    ...(analytics?.daily ?? []).map((d) => Math.max(d.sent + d.failed, d.clicks))
  );

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#d44d22] mb-2">
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Biolio InstaDM · Automation Engine
          </div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[#211b29]">
            {activeWs ? activeWs.name : "Select an InstaDM workspace"}
          </h1>
          <p className="mt-1 text-xs text-[#6b606e]">
            Inbound Instagram DM &amp; comment automation, follow gates, tracked links, and workspace team access.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {canWriteAutomations && (
            <Link
              href="/dashboard/automation/automations/new"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              New automation
            </Link>
          )}
          <Link
            href="/dashboard/automation/automations"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040]"
          >
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
            Automations
          </Link>
          <Link
            href="/dashboard/automation/accounts"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
          >
            Instagram accounts ({connectedAccountCount})
          </Link>
          <Link
            href="/dashboard/automation/workspaces"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Workspaces
          </Link>
          <Link
            href="/dashboard/automation/team"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            Team
          </Link>
        </div>
      </header>

      <OperatingModeBanner snapshot={snapshot} />

      {snapshot.workspaceSelectionRequired && (
        <div
          role="alert"
          className="rounded-2xl border border-[#e3c78d] bg-[#fdf4df] p-5 text-xs text-[#573e09]"
        >
          <p className="font-bold">Choose an active InstaDM workspace</p>
          <p className="mt-1">
            You belong to {snapshot.workspaces.length} workspaces. Select your active InstaDM workspace on the{" "}
            <Link href="/dashboard/automation/workspaces" className="underline font-bold">
              Workspaces page
            </Link>
            .
          </p>
        </div>
      )}

      {activeWs && analytics && canReadAnalytics && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#d44d22]" aria-hidden="true" />
              <h2 className="font-editorial text-xl font-bold text-[#211b29]">
                Performance metrics ({analytics.providerMode} · UTC)
              </h2>
            </div>
            <div className="flex items-center gap-1.5" role="group" aria-label="Analytics time range">
              {[7, 30, 90].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  disabled={!hydrated || loadingAnalytics}
                  onClick={() => void handleDaysChange(opt)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    days === opt
                      ? "bg-[#211b29] text-white"
                      : "border border-[#dfd5c7] bg-[#fffdf8] text-[#211b29] hover:bg-[#f5ede2]"
                  }`}
                >
                  {opt}d
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#6b606e]">
                Triggered
              </p>
              <p className="mt-1 text-2xl font-bold text-[#211b29]">
                {analytics.totals.triggered}
              </p>
            </div>
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#277a67]">
                DMs Sent
              </p>
              <p className="mt-1 text-2xl font-bold text-[#277a67]">
                {analytics.totals.sent}
              </p>
            </div>
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#b42318]">
                Failed
              </p>
              <p className="mt-1 text-2xl font-bold text-[#b42318]">
                {analytics.totals.failed}
              </p>
            </div>
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
              <p className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-[#d44d22]">
                <MousePointerClick className="h-3.5 w-3.5" aria-hidden="true" />
                Unique Clicks
              </p>
              <p className="mt-1 text-2xl font-bold text-[#211b29]">
                {analytics.totals.clicks}
              </p>
            </div>
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#6b606e]">
                Active Contacts
              </p>
              <p className="mt-1 text-2xl font-bold text-[#211b29]">
                {analytics.totals.contacts}
              </p>
              <p className="mt-0.5 text-[11px] text-[#7c727e]">
                {analytics.activeAutomations} active rule(s)
              </p>
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 lg:col-span-2">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 className="text-sm font-bold text-[#211b29]">
                  Daily delivery &amp; click trend (last {days} days, UTC)
                </h3>
                <div className="flex items-center gap-3 text-[11px] font-semibold">
                  <span className="text-[#277a67]">Sent</span>
                  <span className="text-[#f36b3f]">Clicks</span>
                  <span className="text-[#b42318]">Failed</span>
                </div>
              </div>
              {analytics.daily.length === 0 ? (
                <p className="text-xs text-[#6b606e]">No daily data yet.</p>
              ) : (
                <div className="flex items-end gap-1 h-28 pt-2 overflow-x-auto">
                  {analytics.daily.slice(-21).map((bucket) => {
                    const sentPct = Math.round((bucket.sent / maxDailyCount) * 100);
                    const clickPct = Math.round((bucket.clicks / maxDailyCount) * 100);
                    const failPct = Math.round((bucket.failed / maxDailyCount) * 100);
                    return (
                      <div
                        key={bucket.date}
                        title={`${formatUtcShortDate(bucket.date)}: ${bucket.sent} sent, ${bucket.clicks} clicks, ${bucket.failed} failed`}
                        className="flex flex-1 min-w-[14px] flex-col items-center gap-1 h-full justify-end"
                      >
                        <div className="w-full flex items-end justify-center gap-0.5 h-20">
                          <div
                            className="w-1.5 rounded-t bg-[#277a67]"
                            style={{ height: `${Math.max(sentPct, bucket.sent > 0 ? 12 : 4)}%`, opacity: bucket.sent > 0 ? 1 : 0.2 }}
                          />
                          <div
                            className="w-1.5 rounded-t bg-[#f36b3f]"
                            style={{ height: `${Math.max(clickPct, bucket.clicks > 0 ? 12 : 0)}%` }}
                          />
                          {bucket.failed > 0 && (
                            <div
                              className="w-1.5 rounded-t bg-[#b42318]"
                              style={{ height: `${Math.max(failPct, 12)}%` }}
                            />
                          )}
                        </div>
                        <span className="text-[9px] text-[#7c727e] whitespace-nowrap">
                          {bucket.date.slice(8)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#211b29]">Top automations</h3>
                <Link
                  href="/dashboard/automation/activity"
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#d44d22] hover:underline"
                >
                  <Activity className="h-3 w-3" aria-hidden="true" />
                  Activity log
                </Link>
              </div>
              {analytics.topAutomations.length === 0 ? (
                <p className="text-xs text-[#6b606e]">
                  Create and run your first automation to see performance leaders here.
                </p>
              ) : (
                <ul className="space-y-2">
                  {analytics.topAutomations.map((item) => (
                    <li key={item.id}>
                      <Link
                        href={`/dashboard/automation/automations/${item.id}`}
                        className="flex items-center justify-between rounded-xl border border-[#eee6dc] bg-[#faf7f2] px-3 py-2 text-xs hover:bg-[#f5ede2]"
                      >
                        <span className="font-bold text-[#211b29] truncate pr-2">
                          {item.name}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-[#5b506b]">
                          {item.sent} sent · {item.clicks} clicks
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </section>
      )}

      {activeWs && (
        <section className="grid gap-5 md:grid-cols-2">
          <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              Active workspace context
            </h2>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Workspace type</dt>
                <dd className="mt-1 font-bold capitalize text-[#211b29]">
                  {activeWs.workspaceKind}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Your RBAC role</dt>
                <dd className="mt-1 font-bold text-[#211b29]">
                  {activeWs.displayRole}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Operating mode</dt>
                <dd className="mt-1 font-bold text-[#211b29]">
                  {snapshot.mode}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Live IG link</dt>
                <dd className="mt-1 font-bold uppercase text-[#211b29]">
                  {activeWs.igState}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              Granted permissions ({activeWs.displayRole})
            </h2>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[#3a313d]">
              {activeWs.permissions.map((perm) => (
                <li
                  key={perm}
                  className="flex items-center gap-1.5 rounded-lg border border-[#eee6dc] bg-[#faf7f2] px-2.5 py-1.5 font-mono text-[11px]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#277a67]" aria-hidden="true" />
                  <span>{perm}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
