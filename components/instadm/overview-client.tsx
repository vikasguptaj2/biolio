"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  CheckCircle2,
  Layers,
  MessageSquare,
  MousePointerClick,
  Plus,
  Send,
  Users,
  Zap,
} from "lucide-react";
import type {
  DashboardAnalyticsDto,
  DeliveryDto,
  DisplayDeliveryStatusDto,
} from "@/lib/instadm/automation-schemas";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import {
  InstadmKpiCard,
  InstadmOperatingModeBanner,
  InstadmPageHeader,
  InstadmStatusPill,
  type InstadmStatusTone,
} from "@/components/instadm/primitives";
import {
  extractApiError,
  formatUtcDateTime,
  formatUtcShortDate,
} from "@/components/instadm/ui-helpers";

function deliveryTone(
  status: DisplayDeliveryStatusDto,
  dbStatus?: string
): InstadmStatusTone {
  if (dbStatus === "OUTCOME_UNKNOWN") return "warn";
  if (status === "SENT") return "success";
  if (status === "AWAITING_TAP" || status === "AWAITING_FOLLOW") return "warn";
  if (status === "FAILED") return "danger";
  if (status === "SKIPPED") return "neutral";
  return "info";
}

export function InstadmOverviewClient({
  snapshot,
  connectedAccountCount = 0,
  totalAutomationsCount = 0,
  initialAnalytics = null,
  recentDeliveries = [],
}: {
  snapshot: InstadmAccessSnapshot;
  connectedAccountCount?: number;
  totalAutomationsCount?: number;
  initialAnalytics?: DashboardAnalyticsDto | null;
  recentDeliveries?: DeliveryDto[];
}) {
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;

  const [analytics, setAnalytics] = useState<DashboardAnalyticsDto | null>(
    initialAnalytics
  );
  const [days, setDays] = useState<number>(initialAnalytics?.range.days ?? 30);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const canWriteAutomations = Boolean(
    activeWs?.permissions.includes("automations.write")
  );
  const canManageChannels = Boolean(
    activeWs?.permissions.includes("channels.manage")
  );
  const canReadAnalytics = Boolean(
    activeWs?.permissions.includes("analytics.read")
  );

  async function handleDaysChange(nextDays: number) {
    if (!activeWs) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setDays(nextDays);
    setLoadingAnalytics(true);
    setAnalyticsError(null);
    try {
      const res = await fetch(
        `/api/instadm/dashboard?workspaceId=${encodeURIComponent(activeWs.id)}&days=${nextDays}`,
        { signal: controller.signal, cache: "no-store" }
      );
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        analytics?: DashboardAnalyticsDto;
      };
      if (controller.signal.aborted) return;
      if (!res.ok || !body.analytics) {
        setAnalyticsError(
          extractApiError(body, messages.overview.metricsLoadError).text
        );
        return;
      }
      setAnalytics(body.analytics);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setAnalyticsError(messages.errors.network);
    } finally {
      if (!controller.signal.aborted) {
        setLoadingAnalytics(false);
      }
    }
  }

  const maxDailyCount = Math.max(
    1,
    ...(analytics?.daily ?? []).map((d) => Math.max(d.sent + d.failed, d.clicks))
  );

  const ctrPercent =
    analytics && analytics.totals.sent > 0
      ? Math.round((analytics.totals.clicks / analytics.totals.sent) * 100)
      : 0;

  const showOnboardingChecklist =
    Boolean(activeWs) &&
    snapshot.mode !== "DISABLED" &&
    (connectedAccountCount === 0 || totalAutomationsCount === 0);

  return (
    <div className="space-y-6">
      <InstadmPageHeader
        title={activeWs ? activeWs.name : messages.overview.titleNoWorkspace}
        subtitle={messages.overview.subtitle}
        actions={
          <>
            {canWriteAutomations && (
              <Link
                href="/dashboard/automation/automations/new"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29]"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                {messages.overview.newAutomation}
              </Link>
            )}
            <Link
              href="/dashboard/automation/automations"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29]"
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.overview.viewAutomations}
            </Link>
            <Link
              href="/dashboard/automation/inbox"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] transition-colors duration-150"
            >
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.overview.openInboxButton}
            </Link>
            <Link
              href="/dashboard/automation/accounts"
              className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] transition-colors duration-150"
            >
              {t(messages.overview.connectedAccountsButton, {
                count: connectedAccountCount,
              })}
            </Link>
            <Link
              href="/dashboard/automation/workspaces"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] transition-colors duration-150"
            >
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.overview.workspacesButton}
            </Link>
            <Link
              href="/dashboard/automation/team"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] transition-colors duration-150"
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.overview.teamButton}
            </Link>
          </>
        }
      />

      <InstadmOperatingModeBanner snapshot={snapshot} />

      {snapshot.workspaceSelectionRequired && (
        <div
          role="alert"
          className="rounded-2xl border border-[#e3c78d] bg-[#f8efd9] p-5 text-xs text-[#573e09] space-y-2"
        >
          <p className="font-bold text-sm">
            {messages.shell.workspaceSelectionRequiredTitle}
          </p>
          <p>
            {t(messages.shell.workspaceSelectionRequiredBody, {
              count: snapshot.workspaces.length,
            })}{" "}
            <Link
              href="/dashboard/automation/workspaces"
              className="underline font-bold"
            >
              {messages.shell.goToWorkspaces}
            </Link>
            .
          </p>
        </div>
      )}

      {showOnboardingChecklist && (
        <section
          aria-labelledby="instadm-getting-started-heading"
          data-testid="instadm-getting-started"
          className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 sm:p-6 space-y-4"
        >
          <div>
            <h2
              id="instadm-getting-started-heading"
              className="font-editorial text-xl font-bold text-[#211b29]"
            >
              {messages.overview.checklistTitle}
            </h2>
            <p className="mt-1 text-xs text-[#615767]">
              {messages.overview.checklistSubtitle}
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#211b29]">
                    {messages.overview.checklistStep1Title}
                  </h3>
                  {connectedAccountCount > 0 && (
                    <InstadmStatusPill tone="success">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      {t(messages.overview.checklistStep1Done, {
                        count: connectedAccountCount,
                      })}
                    </InstadmStatusPill>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-[#615767]">
                  {messages.overview.checklistStep1Body}
                </p>
              </div>
              {connectedAccountCount === 0 && (
                <div>
                  {canManageChannels ? (
                    <Link
                      href="/dashboard/automation/accounts"
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#211b29] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040] transition-colors"
                    >
                      {messages.overview.checklistStep1Cta} &rarr;
                    </Link>
                  ) : (
                    <p className="text-[11px] font-semibold text-[#6b606e]">
                      {messages.overview.checklistStep1MemberNote}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-4 flex flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[#211b29]">
                    {messages.overview.checklistStep2Title}
                  </h3>
                  {totalAutomationsCount > 0 && (
                    <InstadmStatusPill tone="success">
                      <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                      {t(messages.overview.checklistStep2Done, {
                        count: totalAutomationsCount,
                      })}
                    </InstadmStatusPill>
                  )}
                </div>
                <p className="text-xs leading-relaxed text-[#615767]">
                  {messages.overview.checklistStep2Body}
                </p>
              </div>
              {totalAutomationsCount === 0 && (
                <div>
                  {canWriteAutomations ? (
                    <Link
                      href="/dashboard/automation/automations/new"
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#f36b3f] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#e15c31] transition-colors"
                    >
                      {messages.overview.checklistStep2Cta} &rarr;
                    </Link>
                  ) : (
                    <p className="text-[11px] font-semibold text-[#6b606e]">
                      {messages.overview.checklistStep2MemberNote}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {activeWs && analytics && canReadAnalytics && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#d44d22]" aria-hidden="true" />
              <h2 className="font-editorial text-xl font-bold text-[#211b29]">
                {t(messages.overview.metricsHeading, {
                  mode: analytics.providerMode,
                })}
              </h2>
            </div>
            <div
              className="flex flex-wrap items-center gap-1.5"
              role="group"
              aria-label="Analytics time range"
            >
              {[7, 30, 90].map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={days === opt}
                  disabled={!hydrated || loadingAnalytics}
                  onClick={() => void handleDaysChange(opt)}
                  className={`min-h-9 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer ${
                    days === opt
                      ? "bg-[#211b29] text-white"
                      : "border border-[#dfd5c7] bg-[#fffdf8] text-[#211b29] hover:bg-[#f5ede2]"
                  }`}
                >
                  {opt}d
                </button>
              ))}
              <Link
                href="/dashboard/automation/analytics"
                data-testid="overview-open-analytics-link"
                className="ml-1 inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#dfd5c7] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] transition-colors"
              >
                <BarChart3 className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
                {messages.overview.openAnalyticsButton}
              </Link>
            </div>
          </div>

          {analyticsError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-[#efb4ae] bg-[#fce8df] px-4 py-2.5 text-xs text-[#98251a]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{analyticsError}</span>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <InstadmKpiCard
              label={messages.overview.kpiTriggered}
              value={analytics.totals.triggered}
              icon={<Zap className="h-3.5 w-3.5" aria-hidden="true" />}
            />
            <InstadmKpiCard
              label={messages.overview.kpiSent}
              value={analytics.totals.sent}
              accent="green"
              icon={<Send className="h-3.5 w-3.5 text-[#277a67]" aria-hidden="true" />}
            />
            <InstadmKpiCard
              label={messages.overview.kpiFailed}
              value={analytics.totals.failed}
              accent="danger"
            />
            <InstadmKpiCard
              label={messages.overview.kpiClicks}
              value={analytics.totals.clicks}
              accent="orange"
              meta={t(messages.overview.clickThroughMeta, { rate: ctrPercent })}
              icon={<MousePointerClick className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />}
            />
            <InstadmKpiCard
              label={messages.overview.kpiContacts}
              value={analytics.totals.contacts}
              meta={t(messages.overview.activeRulesMeta, {
                count: analytics.activeAutomations,
              })}
              icon={<Users className="h-3.5 w-3.5" aria-hidden="true" />}
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-3">
            <div className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 lg:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <h3 className="text-sm font-bold text-[#211b29]">
                  {t(messages.overview.dailyTrendHeading, { days })}
                </h3>
                <div className="flex items-center gap-3 text-[11px] font-semibold">
                  <span className="inline-flex items-center gap-1.5 text-[#277a67]">
                    <span className="h-2 w-2 rounded-full bg-[#277a67]" />
                    {messages.overview.legendSent}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[#d44d22]">
                    <span className="h-2 w-2 rounded-full bg-[#f36b3f]" />
                    {messages.overview.legendClicks}
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[#b42318]">
                    <span className="h-2 w-2 rounded-full bg-[#b42318]" />
                    {messages.overview.legendFailed}
                  </span>
                </div>
              </div>
              {analytics.daily.length === 0 ? (
                <p className="text-xs text-[#615767]">{messages.overview.emptyDaily}</p>
              ) : (
                <div className="flex items-end gap-1.5 h-32 pt-2 overflow-x-auto">
                  {analytics.daily.slice(-21).map((bucket) => {
                    const sentPct = Math.round((bucket.sent / maxDailyCount) * 100);
                    const clickPct = Math.round((bucket.clicks / maxDailyCount) * 100);
                    const failPct = Math.round((bucket.failed / maxDailyCount) * 100);
                    const labelDate = formatUtcShortDate(bucket.date, locale);
                    return (
                      <div
                        key={bucket.date}
                        title={`${labelDate}: ${bucket.sent} ${messages.overview.legendSent}, ${bucket.clicks} ${messages.overview.legendClicks}, ${bucket.failed} ${messages.overview.legendFailed}`}
                        className="flex flex-1 min-w-[16px] flex-col items-center gap-1 h-full justify-end"
                      >
                        <div className="w-full flex items-end justify-center gap-0.5 h-24">
                          <div
                            className="w-1.5 rounded-t bg-[#277a67] transition-all duration-150"
                            style={{
                              height: `${Math.max(sentPct, bucket.sent > 0 ? 12 : 4)}%`,
                              opacity: bucket.sent > 0 ? 1 : 0.2,
                            }}
                          />
                          <div
                            className="w-1.5 rounded-t bg-[#f36b3f] transition-all duration-150"
                            style={{
                              height: `${Math.max(clickPct, bucket.clicks > 0 ? 12 : 0)}%`,
                            }}
                          />
                          {bucket.failed > 0 && (
                            <div
                              className="w-1.5 rounded-t bg-[#b42318] transition-all duration-150"
                              style={{ height: `${Math.max(failPct, 12)}%` }}
                            />
                          )}
                        </div>
                        <span className="text-[10px] text-[#615767] tabular-nums whitespace-nowrap">
                          {bucket.date.slice(8)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#211b29]">
                  {messages.overview.topAutomationsHeading}
                </h3>
                <Link
                  href="/dashboard/automation/activity"
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#d44d22] hover:underline"
                >
                  <Activity className="h-3 w-3" aria-hidden="true" />
                  {messages.overview.activityLogLink}
                </Link>
              </div>
              {analytics.topAutomations.length === 0 ? (
                <p className="text-xs leading-relaxed text-[#615767]">
                  {messages.overview.emptyTopAutomations}
                </p>
              ) : (
                <ul className="space-y-2">
                  {analytics.topAutomations.map((item) => (
                    <li key={item.id}>
                      <Link
                        href={`/dashboard/automation/automations/${item.id}`}
                        className="flex items-center justify-between rounded-xl border border-[#eee6dc] bg-[#fff9f2] px-3 py-2 text-xs hover:bg-[#f5ede2] transition-colors duration-150"
                      >
                        <span className="font-bold text-[#211b29] truncate pr-2">
                          {item.name}
                        </span>
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#4f445c]">
                          {t(messages.overview.ruleStatsLine, {
                            sent: item.sent,
                            clicks: item.clicks,
                          })}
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

      {activeWs && activeWs.permissions.includes("activity.read") && (
        <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              {messages.overview.recentActivityHeading}
            </h2>
            <Link
              href="/dashboard/automation/activity"
              className="text-xs font-bold text-[#d44d22] hover:underline"
            >
              {messages.common.viewAll} &rarr;
            </Link>
          </div>
          {recentDeliveries.length === 0 ? (
            <p className="text-xs text-[#615767]">
              {messages.overview.emptyRecentActivity}
            </p>
          ) : (
            <div className="divide-y divide-[#eee6dc]">
              {recentDeliveries.map((deliv) => (
                <div
                  key={deliv.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <p className="font-bold text-[#211b29] truncate">
                      {deliv.contact.username
                        ? `@${deliv.contact.username}`
                        : deliv.contact.externalId}{" "}
                      <span className="font-normal text-[#615767]">
                        · {deliv.automationName}
                      </span>
                    </p>
                    <p className="text-[11px] text-[#615767] truncate max-w-xl">
                      {deliv.triggerText || deliv.triggerKind}
                    </p>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <InstadmStatusPill
                      tone={deliveryTone(deliv.status, deliv.dbStatus)}
                    >
                      {deliv.dbStatus === "OUTCOME_UNKNOWN"
                        ? "OUTCOME UNKNOWN"
                        : deliv.status.replace("_", " ")}
                    </InstadmStatusPill>
                    <span className="text-[11px] tabular-nums text-[#615767]">
                      {formatUtcDateTime(deliv.createdAt, locale)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {activeWs && (
        <section className="grid gap-5 md:grid-cols-2">
          <div className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              {messages.overview.workspaceContextHeading}
            </h2>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#615767] font-semibold">
                  {messages.overview.fieldWorkspaceKind}
                </dt>
                <dd className="mt-1 font-bold capitalize text-[#211b29]">
                  {activeWs.workspaceKind}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#615767] font-semibold">
                  {messages.overview.fieldYourRole}
                </dt>
                <dd className="mt-1 font-bold text-[#211b29]">
                  {activeWs.displayRole}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#615767] font-semibold">
                  {messages.overview.fieldOperatingMode}
                </dt>
                <dd className="mt-1 font-bold text-[#211b29]">
                  {snapshot.mode}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#615767] font-semibold">
                  {messages.overview.fieldLiveIgState}
                </dt>
                <dd className="mt-1 font-bold uppercase text-[#211b29]">
                  {activeWs.igState}
                </dd>
              </div>
            </dl>
          </div>

          <div className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              {t(messages.overview.permissionsHeading, {
                role: activeWs.displayRole,
              })}
            </h2>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[#3a313d]">
              {activeWs.permissions.map((perm) => (
                <li
                  key={perm}
                  className="flex items-center gap-1.5 rounded-lg border border-[#eee6dc] bg-[#fff9f2] px-2.5 py-1.5 font-mono text-[11px]"
                >
                  <CheckCircle2
                    className="h-3.5 w-3.5 shrink-0 text-[#277a67]"
                    aria-hidden="true"
                  />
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
