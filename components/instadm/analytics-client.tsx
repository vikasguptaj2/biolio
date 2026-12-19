"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  ExternalLink,
  Link2,
  MousePointerClick,
  RefreshCw,
  Send,
  Users,
  Zap,
} from "lucide-react";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import {
  ANALYTICS_RANGE_OPTIONS,
  computeRatePercent,
  getAnalyticsChartBuckets,
  type DetailedWorkspaceAnalyticsDto,
} from "@/lib/server/instadm/analytics/core";
import { isSafeHttpUrl } from "@/lib/server/instadm/content/core";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import {
  InstadmEmptyState,
  InstadmKpiCard,
  InstadmOperatingModeBanner,
  InstadmPageHeader,
  InstadmStatusPill,
} from "@/components/instadm/primitives";
import {
  extractApiError,
  formatUtcShortDate,
} from "@/components/instadm/ui-helpers";

interface AnalyticsClientProps {
  snapshot: InstadmAccessSnapshot;
  accounts: InstagramAccountDto[];
  initialAnalytics: DetailedWorkspaceAnalyticsDto;
}

export function AnalyticsClient({
  snapshot,
  accounts,
  initialAnalytics,
}: AnalyticsClientProps) {
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const activeWs = snapshot.activeWorkspace;
  const activeWsId = activeWs?.id ?? "";

  const [analytics, setAnalytics] =
    useState<DetailedWorkspaceAnalyticsDto>(initialAnalytics);
  const [days, setDays] = useState<number>(initialAnalytics.range.days);
  const [channelId, setChannelId] = useState<string>(
    initialAnalytics.range.connectionId ?? ""
  );
  const [loading, setLoading] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  async function loadAnalytics(nextDays: number, nextChannelId: string) {
    if (!activeWsId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;

    setLoading(true);
    setErrorText(null);
    try {
      const qs = new URLSearchParams({
        workspaceId: activeWsId,
        days: String(nextDays),
      });
      if (nextChannelId) {
        qs.set("channelId", nextChannelId);
      }
      const res = await fetch(`/api/instadm/analytics?${qs.toString()}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const body = (await res.json().catch(() => ({}))) as {
        analytics?: DetailedWorkspaceAnalyticsDto;
      };
      if (seq !== seqRef.current || controller.signal.aborted) return;
      if (!res.ok || !body.analytics) {
        setErrorText(extractApiError(body, messages.errors.generic).text);
        return;
      }
      setAnalytics(body.analytics);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (seq === seqRef.current) {
        setErrorText(messages.errors.network);
      }
    } finally {
      if (seq === seqRef.current) {
        setLoading(false);
      }
    }
  }

  const deliveryRate = computeRatePercent(
    analytics.totals.sent,
    analytics.totals.triggered
  );
  const ctrRate = computeRatePercent(
    analytics.totals.clicks,
    analytics.totals.sent
  );

  const chartBuckets = useMemo(
    () => getAnalyticsChartBuckets(analytics.daily, days),
    [analytics.daily, days]
  );

  const maxDailyCount = useMemo(
    () =>
      Math.max(
        1,
        ...chartBuckets.map((b) => Math.max(b.sent + b.failed, b.clicks, b.triggered))
      ),
    [chartBuckets]
  );

  const breakdownRows = useMemo(() => {
    const b = analytics.statusBreakdown;
    const total =
      b.sent +
      b.awaitingAction +
      b.pending +
      b.outcomeUnknown +
      b.failed +
      b.skipped;
    return {
      total,
      segments: [
        {
          key: "sent",
          label: messages.analytics.statusSent,
          count: b.sent,
          color: "bg-[#277a67]",
          dot: "bg-[#277a67]",
        },
        {
          key: "awaiting",
          label: messages.analytics.statusAwaiting,
          count: b.awaitingAction,
          color: "bg-[#d98829]",
          dot: "bg-[#d98829]",
        },
        {
          key: "pending",
          label: messages.analytics.statusPending,
          count: b.pending,
          color: "bg-[#5e46b5]",
          dot: "bg-[#5e46b5]",
        },
        {
          key: "unknown",
          label: messages.analytics.statusUnknown,
          count: b.outcomeUnknown,
          color: "bg-[#b55d1a]",
          dot: "bg-[#b55d1a]",
        },
        {
          key: "failed",
          label: messages.analytics.statusFailed,
          count: b.failed,
          color: "bg-[#b42318]",
          dot: "bg-[#b42318]",
        },
        {
          key: "skipped",
          label: messages.analytics.statusSkipped,
          count: b.skipped,
          color: "bg-[#5e5466]",
          dot: "bg-[#5e5466]",
        },
      ],
    };
  }, [analytics.statusBreakdown, messages.analytics]);

  const nonZeroDaily = useMemo(
    () =>
      [...analytics.daily]
        .reverse()
        .filter((b) => b.triggered > 0 || b.sent > 0 || b.failed > 0 || b.clicks > 0)
        .slice(0, 31),
    [analytics.daily]
  );

  if (!activeWs) {
    return (
      <div className="space-y-6">
        <InstadmPageHeader
          title={messages.analytics.pageTitle}
          subtitle={messages.analytics.pageSubtitle}
        />
        <InstadmEmptyState
          icon={<BarChart3 className="h-6 w-6 text-[#6b606e]" />}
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
        title={messages.analytics.pageTitle}
        subtitle={messages.analytics.pageSubtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/dashboard/automation/activity"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
            >
              <Activity className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.analytics.openActivityLink}
            </Link>
            <button
              type="button"
              data-testid="analytics-refresh-btn"
              disabled={!hydrated || loading}
              onClick={() => void loadAnalytics(days, channelId)}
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

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-3.5">
        <div
          role="group"
          aria-label={messages.analytics.rangeGroupAria}
          className="flex flex-wrap items-center gap-1.5"
        >
          {ANALYTICS_RANGE_OPTIONS.map((opt) => (
            <button
              key={opt}
              type="button"
              data-testid={`analytics-range-${opt}`}
              aria-pressed={days === opt}
              disabled={!hydrated || loading}
              onClick={() => {
                setDays(opt);
                void loadAnalytics(opt, channelId);
              }}
              className={`min-h-9 rounded-xl px-3.5 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                days === opt
                  ? "bg-[#211b29] text-white"
                  : "border border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
              }`}
            >
              {t(messages.analytics.rangeLabel, { days: opt })}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor="analytics-channel-select"
            className="text-xs font-bold text-[#4f445c]"
          >
            {messages.analytics.accountFilterLabel}
          </label>
          <select
            id="analytics-channel-select"
            data-testid="analytics-channel-select"
            value={channelId}
            disabled={!hydrated || loading}
            onChange={(e) => {
              const nextCh = e.target.value;
              setChannelId(nextCh);
              void loadAnalytics(days, nextCh);
            }}
            className="min-h-9 rounded-xl border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-semibold text-[#211b29] focus:border-[#211b29] focus:outline-none disabled:opacity-60"
          >
            <option value="">{messages.analytics.allAccountsOption}</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                @{acc.username} ({acc.providerMode})
              </option>
            ))}
          </select>
        </div>
      </div>

      {errorText ? (
        <div
          role="alert"
          data-testid="analytics-error-state"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#efb4ae] bg-[#fce8df] px-4 py-4 text-xs font-semibold text-[#98251a]"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorText}</span>
          </div>
          <button
            type="button"
            disabled={!hydrated || loading}
            onClick={() => void loadAnalytics(days, channelId)}
            className="min-h-8 rounded-lg border border-[#efb4ae] bg-white px-3 py-1 text-xs font-bold text-[#98251a] hover:bg-[#fff5f3] disabled:opacity-60 cursor-pointer"
          >
            {messages.common.retry}
          </button>
        </div>
      ) : (
        <>

      {/* KPI Strip */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <InstadmKpiCard
          label={messages.analytics.kpiTriggered}
          value={analytics.totals.triggered}
          icon={<Zap className="h-3.5 w-3.5" aria-hidden="true" />}
        />
        <InstadmKpiCard
          label={messages.analytics.kpiSent}
          value={analytics.totals.sent}
          accent="green"
          meta={t(messages.analytics.deliveryRateMeta, { rate: deliveryRate })}
          icon={<Send className="h-3.5 w-3.5 text-[#277a67]" aria-hidden="true" />}
        />
        <InstadmKpiCard
          label={messages.analytics.kpiFailed}
          value={analytics.totals.failed}
          accent="danger"
        />
        <InstadmKpiCard
          label={messages.analytics.kpiClicks}
          value={analytics.totals.clicks}
          accent="orange"
          meta={`${t(messages.analytics.clickThroughMeta, { rate: ctrRate })} · ${t(
            messages.analytics.totalClicksMeta,
            { total: analytics.totals.totalClicks }
          )}`}
          icon={
            <MousePointerClick
              className="h-3.5 w-3.5 text-[#d44d22]"
              aria-hidden="true"
            />
          }
        />
        <InstadmKpiCard
          label={messages.analytics.kpiContacts}
          value={analytics.totals.contacts}
          meta={t(messages.analytics.channelsMeta, {
            rules: analytics.totals.activeAutomations,
            channels: analytics.totals.connectedChannels,
          })}
          icon={<Users className="h-3.5 w-3.5" aria-hidden="true" />}
        />
      </div>

      {/* Breakdown & Daily Trend */}
      <div className="grid gap-5 lg:grid-cols-3">
        {/* Outcome Breakdown */}
        <section
          aria-labelledby="analytics-breakdown-heading"
          className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4"
        >
          <h2
            id="analytics-breakdown-heading"
            className="font-editorial text-lg font-bold text-[#211b29]"
          >
            {messages.analytics.breakdownTitle}
          </h2>

          {breakdownRows.total === 0 ? (
            <p className="text-xs text-[#615767]">
              {messages.analytics.breakdownEmpty}
            </p>
          ) : (
            <>
              <div
                className="flex h-3 w-full overflow-hidden rounded-full bg-[#efe7dc]"
                aria-hidden="true"
              >
                {breakdownRows.segments
                  .filter((s) => s.count > 0)
                  .map((seg) => (
                    <div
                      key={seg.key}
                      className={seg.color}
                      style={{
                        width: `${Math.max(2, Math.round((seg.count / breakdownRows.total) * 100))}%`,
                      }}
                    />
                  ))}
              </div>
              <dl className="space-y-2 text-xs">
                {breakdownRows.segments.map((seg) => {
                  const pct = computeRatePercent(seg.count, breakdownRows.total);
                  return (
                    <div
                      key={seg.key}
                      className="flex items-center justify-between gap-2"
                    >
                      <dt className="flex items-center gap-2 text-[#4f445c]">
                        <span
                          className={`h-2.5 w-2.5 rounded-full shrink-0 ${seg.dot}`}
                          aria-hidden="true"
                        />
                        <span>{seg.label}</span>
                      </dt>
                      <dd className="font-bold text-[#211b29] tabular-nums">
                        {seg.count}{" "}
                        <span className="text-[11px] font-normal text-[#6b606e]">
                          ({pct}%)
                        </span>
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </>
          )}
        </section>

        {/* Daily Trend Chart */}
        <section
          aria-labelledby="analytics-trend-heading"
          className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 lg:col-span-2 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="analytics-trend-heading"
              className="font-editorial text-lg font-bold text-[#211b29]"
            >
              {t(messages.analytics.trendTitle, { days })}
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold">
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

          {chartBuckets.length === 0 ? (
            <p className="text-xs text-[#615767]">
              {messages.overview.emptyDaily}
            </p>
          ) : (
            <div className="flex items-end gap-1.5 h-40 pt-2 overflow-x-auto">
              {chartBuckets.map((bucket) => {
                const sentPct = Math.round((bucket.sent / maxDailyCount) * 100);
                const clickPct = Math.round((bucket.clicks / maxDailyCount) * 100);
                const failPct = Math.round((bucket.failed / maxDailyCount) * 100);
                const labelDate = formatUtcShortDate(bucket.date, locale);
                return (
                  <div
                    key={bucket.date}
                    title={`${labelDate}: ${bucket.sent} ${messages.overview.legendSent}, ${bucket.clicks} ${messages.overview.legendClicks}, ${bucket.failed} ${messages.overview.legendFailed}`}
                    className="flex flex-1 min-w-[14px] flex-col items-center gap-1 h-full justify-end"
                  >
                    <div className="w-full flex items-end justify-center gap-0.5 h-28">
                      <div
                        className="w-2 rounded-t bg-[#277a67]"
                        style={{
                          height: `${Math.max(bucket.sent > 0 ? 10 : 2, sentPct)}%`,
                        }}
                      />
                      <div
                        className="w-2 rounded-t bg-[#f36b3f]"
                        style={{
                          height: `${Math.max(bucket.clicks > 0 ? 10 : 0, clickPct)}%`,
                        }}
                      />
                      {bucket.failed > 0 && (
                        <div
                          className="w-2 rounded-t bg-[#b42318]"
                          style={{ height: `${Math.max(10, failPct)}%` }}
                        />
                      )}
                    </div>
                    <span className="text-[9px] text-[#6b606e] whitespace-nowrap tabular-nums">
                      {labelDate}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Leaderboards */}
      <div className="grid gap-5 lg:grid-cols-2">
        {/* Top Automations */}
        <section className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
          <h2 className="font-editorial text-lg font-bold text-[#211b29]">
            {messages.analytics.topAutomationsTitle}
          </h2>
          {analytics.topAutomations.length === 0 ? (
            <p className="text-xs text-[#615767]">
              {messages.analytics.topAutomationsEmpty}
            </p>
          ) : (
            <ul className="divide-y divide-[#efe7dc]">
              {analytics.topAutomations.map((auto) => (
                <li
                  key={auto.id}
                  data-testid="analytics-top-automation-row"
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/dashboard/automation/automations/${encodeURIComponent(auto.id)}`}
                      className="font-bold text-[#211b29] hover:text-[#d44d22] hover:underline"
                    >
                      {auto.name}
                    </Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[#6b606e]">
                      <InstadmStatusPill
                        tone={auto.status === "ACTIVE" ? "success" : "neutral"}
                      >
                        {auto.status}
                      </InstadmStatusPill>
                      {auto.channelUsername && <span>@{auto.channelUsername}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold tabular-nums">
                    <span className="text-[#4f445c]">
                      {auto.triggered} {messages.analytics.colTriggered}
                    </span>
                    <span className="text-[#175948]">
                      {auto.sent} {messages.analytics.colSent}
                    </span>
                    <span className="text-[#d44d22]">
                      {auto.clicks} {messages.analytics.colClicks}
                    </span>
                    {auto.failed > 0 && (
                      <span className="text-[#98251a]">
                        {auto.failed} {messages.analytics.colFailed}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Top Tracked Links */}
        <section className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
          <h2 className="font-editorial text-lg font-bold text-[#211b29]">
            {messages.analytics.topLinksTitle}
          </h2>
          {analytics.topTrackedLinks.length === 0 ? (
            <p className="text-xs text-[#615767]">
              {messages.analytics.topLinksEmpty}
            </p>
          ) : (
            <ul className="divide-y divide-[#efe7dc]">
              {analytics.topTrackedLinks.map((lnk) => {
                const safeDest = isSafeHttpUrl(lnk.destinationUrl)
                  ? lnk.destinationUrl
                  : null;
                return (
                  <li
                    key={lnk.id}
                    data-testid="analytics-top-link-row"
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 max-w-full sm:max-w-xs space-y-0.5">
                      <div className="flex items-center gap-1.5 font-bold text-[#211b29]">
                        <Link2 className="h-3.5 w-3.5 shrink-0 text-[#d44d22]" aria-hidden="true" />
                        <span className="truncate">{lnk.label || `/l/${lnk.slug}`}</span>
                        <code className="rounded bg-[#f5ede2] px-1.5 py-0.5 font-mono text-[10px] text-[#4f445c]">
                          /l/{lnk.slug}
                        </code>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#6b606e]">
                        <Link
                          href={`/dashboard/automation/automations/${encodeURIComponent(lnk.ruleId)}`}
                          className="hover:underline"
                        >
                          {lnk.ruleName}
                        </Link>
                        {safeDest && (
                          <a
                            href={safeDest}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[#211b29] hover:text-[#d44d22] hover:underline truncate max-w-44"
                          >
                            <span className="truncate">{safeDest}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                          </a>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 text-[11px] font-bold tabular-nums">
                      <span className="text-[#d44d22]">
                        {lnk.uniqueClicks} {messages.analytics.colUniqueClicks}
                      </span>
                      <span className="text-[#4f445c]">
                        {lnk.totalClicks} {messages.analytics.colTotalClicks}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {/* Daily UTC Data Table */}
      <section className="min-w-0 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
        <h2 className="font-editorial text-lg font-bold text-[#211b29]">
          {messages.analytics.dailyTableTitle}
        </h2>
        {nonZeroDaily.length === 0 ? (
          <p className="text-xs text-[#615767]">
            {messages.analytics.dailyTableEmpty}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table
              data-testid="analytics-daily-table"
              className="min-w-full divide-y divide-[#efe7dc] text-left text-xs"
            >
              <thead className="bg-[#f7f1e8] text-[11px] font-bold uppercase tracking-wide text-[#5a5064]">
                <tr>
                  <th className="px-3 py-2">{messages.analytics.colDateUtc}</th>
                  <th className="px-3 py-2 text-right">{messages.analytics.colTriggered}</th>
                  <th className="px-3 py-2 text-right">{messages.analytics.colSent}</th>
                  <th className="px-3 py-2 text-right">{messages.analytics.colFailed}</th>
                  <th className="px-3 py-2 text-right">{messages.analytics.colClicks}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#efe7dc]">
                {nonZeroDaily.map((row) => (
                  <tr key={row.date}>
                    <td className="px-3 py-2 font-semibold text-[#211b29] tabular-nums">
                      {formatUtcShortDate(row.date, locale)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-[#3a3040]">
                      {row.triggered}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-bold text-[#175948]">
                      {row.sent}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-bold text-[#98251a]">
                      {row.failed}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums font-bold text-[#d44d22]">
                      {row.clicks}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
}
