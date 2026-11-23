import { Activity, AlertTriangle, Clock3, CreditCard, RotateCcw, ShieldAlert } from "lucide-react";
import { requireAdminPagePermission } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";

interface CountByState { status?: string; processing_status?: string; count: number }
interface QueueState { queue_name: string; total: number; pending: number; failed: number; expired_leases: number; oldest_unfinished_at: string | null }
interface HealthSnapshot {
  observed_at: string;
  queue_readable: boolean;
  webhooks_readable: boolean;
  billing_readable: boolean;
  audit_readable: boolean;
  queues: QueueState[];
  provider_events: CountByState[];
  payments: CountByState[];
  refunds: CountByState[];
  security_last_24h: { event_count: number; high_severity_count: number } | null;
}

export const instant = false;

function StateCounts({ title, rows, labelKey }: { title: string; rows: CountByState[]; labelKey: "status" | "processing_status" }) {
  return <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
    <h2 className="mb-3 text-xs font-bold text-[#211b29]">{title}</h2>
    {rows.length ? <ul className="space-y-2">{rows.map((row) => <li key={row[labelKey] || "unknown"} className="flex items-center justify-between border-b border-[#eee8e0] pb-2 text-xs last:border-0 last:pb-0"><span className="font-mono text-[#514754]">{row[labelKey] || "unknown"}</span><strong className="text-[#211b29]">{row.count.toLocaleString()}</strong></li>)}</ul> : <p className="text-xs text-[#7c727e]">No records returned for this category.</p>}
  </section>;
}

export default async function AdminHealthPage() {
  const actor = await requireAdminPagePermission("system.health.read");
  const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message?: string } | null }>;
  const { data, error } = await rpc("admin_get_health_snapshot", {
    p_actor_user_id: actor.userId,
    p_actor_role_id: actor.roleId,
  });
  const snapshot = (data || null) as HealthSnapshot | null;

  return <div className="space-y-6">
    <header className="flex flex-col justify-between gap-3 sm:flex-row sm:items-end"><div><div className="mb-2 inline-flex items-center gap-2 text-[9px] font-bold uppercase tracking-[1.8px] text-[#f36b3f]"><Activity className="h-3.5 w-3.5" />OBSERVED SYSTEM DATA</div><h1 className="font-editorial text-3xl font-semibold text-[#211b29]">System health &amp; queues</h1><p className="mt-1 text-xs text-[#7c727e]">Live database counts for jobs, provider events, payments, refunds, and security events. This page reports observations and does not infer that external providers are healthy.</p></div>{snapshot ? <div className="text-[10px] text-[#7c727e]">Captured {new Date(snapshot.observed_at).toLocaleString()}</div> : null}</header>

    {error || !snapshot ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800">System data is unavailable. {error?.message || "The database returned no snapshot."}</div> : <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {snapshot.audit_readable && snapshot.security_last_24h ? <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4"><div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-[#7c727e]"><ShieldAlert className="h-3.5 w-3.5" />Security events · 24 hours</div><div className="mt-3 font-editorial text-3xl font-semibold text-[#211b29]">{snapshot.security_last_24h.event_count.toLocaleString()}</div><p className="mt-1 text-[10px] text-[#7c727e]">High or critical severity: {snapshot.security_last_24h.high_severity_count.toLocaleString()}</p></section> : null}
        {snapshot.queue_readable ? <><section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4"><div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-[#7c727e]"><Clock3 className="h-3.5 w-3.5" />Queue records</div><div className="mt-3 font-editorial text-3xl font-semibold text-[#211b29]">{snapshot.queues.reduce((total, queue) => total + queue.total, 0).toLocaleString()}</div><p className="mt-1 text-[10px] text-[#7c727e]">Outstanding: {snapshot.queues.reduce((total, queue) => total + queue.pending, 0).toLocaleString()} · Failed: {snapshot.queues.reduce((total, queue) => total + queue.failed, 0).toLocaleString()}</p></section><section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4"><div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wider text-[#7c727e]"><AlertTriangle className="h-3.5 w-3.5" />Expired queue leases</div><div className="mt-3 font-editorial text-3xl font-semibold text-[#211b29]">{snapshot.queues.reduce((total, queue) => total + queue.expired_leases, 0).toLocaleString()}</div><p className="mt-1 text-[10px] text-[#7c727e]">Observed at snapshot time; no jobs were retried.</p></section></> : null}
      </div>

      {snapshot.queue_readable ? <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8]"><div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="text-xs font-bold text-[#211b29]">Job queue by name</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">No job payloads, error messages, or retry controls are exposed here.</p></div><div className="overflow-x-auto"><table className="w-full border-collapse text-left text-xs"><thead><tr className="bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Queue</th><th className="px-4 py-3">Total</th><th className="px-4 py-3">Pending</th><th className="px-4 py-3">Failed</th><th className="px-4 py-3">Expired leases</th><th className="px-4 py-3">Oldest unfinished</th></tr></thead><tbody className="divide-y divide-[#eee8e0]">{snapshot.queues.length ? snapshot.queues.map((queue) => <tr key={queue.queue_name}><td className="px-4 py-3 font-mono text-[#514754]">{queue.queue_name}</td><td className="px-4 py-3">{queue.total}</td><td className="px-4 py-3">{queue.pending}</td><td className="px-4 py-3">{queue.failed}</td><td className="px-4 py-3">{queue.expired_leases}</td><td className="px-4 py-3 text-[#7c727e]">{queue.oldest_unfinished_at ? new Date(queue.oldest_unfinished_at).toLocaleString() : "—"}</td></tr>) : <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">No queue rows are present.</td></tr>}</tbody></table></div></section> : <div className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 text-xs text-[#7c727e]">Detailed queue counts require the queues.read permission.</div>}

      <div className="grid gap-4 lg:grid-cols-3">{snapshot.webhooks_readable ? <StateCounts title="Provider events" rows={snapshot.provider_events} labelKey="processing_status" /> : null}{snapshot.billing_readable ? <><StateCounts title="Payments" rows={snapshot.payments} labelKey="status" /><StateCounts title="Refunds" rows={snapshot.refunds} labelKey="status" /></> : null}</div>
      <p className="flex items-center gap-2 text-[10px] text-[#7c727e]"><CreditCard className="h-3 w-3" /><RotateCcw className="h-3 w-3" />Snapshot counts come from the connected Supabase database. Provider event status requires verified webhook processing.</p>
    </>}
  </div>;
}
