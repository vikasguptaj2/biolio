import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { Users, TicketPercent, Flag, FileSearch, ArrowUpRight } from "lucide-react";
import { requireAdminPagePermission } from "@/lib/admin-auth";

export const instant = false;

interface AuditLogItem {
  id: string;
  actor_role?: string;
  action: string;
  target_type?: string;
  target_id?: string;
  reason?: string;
  result_status?: string;
  created_at: string;
}

export default async function AdminOverviewPage() {
  const actor = await requireAdminPagePermission("admin.dashboard.read");
  const supabase = createAdminClient();
  const canReadUsers = actor.permissions.includes("users.read");
  const canReadWorkspaces = actor.permissions.includes("workspaces.read");
  const canReadBilling = actor.permissions.includes("billing.read");
  const canReadAudit = actor.permissions.includes("audit.read");
  const [users, workspaces, publishedPages, activeSubscriptions] =
    await Promise.all([
      canReadUsers ? supabase.from("user_profiles").select("*", { count: "exact", head: true }) : Promise.resolve(null),
      canReadWorkspaces ? supabase.from("workspaces").select("*", { count: "exact", head: true }) : Promise.resolve(null),
      supabase
        .from("bio_profiles")
        .select("*", { count: "exact", head: true })
        .eq("is_published", true)
        .eq("moderation_state", "normal")
        .not("current_published_version_id", "is", null),
      canReadBilling ? supabase
        .from("subscriptions")
        .select("*", { count: "exact", head: true })
        .eq("status", "active") : Promise.resolve(null),
    ]);
  const auditResult = canReadAudit ? await supabase
        .from("admin_audit_logs")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(8) : null;

  const metrics = [
    ...(users ? [{ label: "Registered users", result: users, detail: "User profiles in the platform database" }] : []),
    ...(workspaces ? [{ label: "Creator workspaces", result: workspaces, detail: "Creator workspaces in the platform database" }] : []),
    { label: "Public websites", result: publishedPages, detail: "Published snapshots with normal moderation status" },
    ...(activeSubscriptions ? [{ label: "Active subscriptions", result: activeSubscriptions, detail: "Subscription records with active status" }] : []),
  ];
  const typedAuditLogs = (auditResult?.data || []) as unknown as AuditLogItem[];

  return (
    <div className="space-y-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div>
          <div className="mb-1.5 text-[9px] font-bold uppercase tracking-[1.8px] text-[#f36b3f]">
            PLATFORM OVERVIEW
          </div>
          <h1 className="font-editorial text-3xl font-semibold tracking-tight text-[#211b29] sm:text-4xl">
            Platform overview
          </h1>
          <p className="mt-1 text-xs text-[#7c727e]">Counts from the platform database. Each card follows the permissions assigned to your administrator role.</p>
        </div>

        <div className="flex flex-wrap gap-2">
          {canReadWorkspaces ? <Link href="/admin/workspaces" className="inline-flex items-center gap-1.5 rounded-[6px] border border-[#e5dcd1] bg-[#fffdf8] px-3.5 py-2 text-[11px] font-bold text-[#211b29] hover:border-[#f36b3f]">
            <Users className="h-3.5 w-3.5 text-[#f36b3f]" />
            Workspaces
          </Link> : null}
          {actor.permissions.includes("promotions.manage") ? <Link href="/admin/coupons" className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#f36b3f] px-3.5 py-2 text-[11px] font-bold text-white">
            <TicketPercent className="h-3.5 w-3.5" />
            Promotions
          </Link> : null}
          {actor.permissions.includes("flags.manage") ? <Link href="/admin/flags" className="inline-flex items-center gap-1.5 rounded-[6px] bg-[#211b29] px-3.5 py-2 text-[11px] font-bold text-white">
            <Flag className="h-3.5 w-3.5 text-[#f36b3f]" />
            Feature flags
          </Link> : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
        {metrics.map(({ label, result, detail }) => (
          <section key={label} className="rounded-[8px] border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
            <div className="text-[11px] text-[#7c727e]">{label}</div>
            <div className="my-2 font-editorial text-3xl font-semibold text-[#211b29]">
              {result.error ? "Unavailable" : (result.count ?? 0).toLocaleString()}
            </div>
            <div className="text-[10px] text-[#7c727e]">{result.error ? "Database query failed" : detail}</div>
          </section>
        ))}
      </div>

      {auditResult ? <section className="rounded-[8px] border border-[#e5dcd1] bg-[#fffdf8] p-5 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
        <div className="mb-4 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xs font-bold text-[#211b29]">Recent admin audit events</h2>
            <p className="text-[10px] text-[#7c727e]">Latest records from public.admin_audit_logs</p>
          </div>
          <Link href="/admin/audit" className="inline-flex items-center gap-1 text-[11px] font-bold text-[#f36b3f] hover:underline">
            <FileSearch className="h-3.5 w-3.5" />
            Full audit log
            <ArrowUpRight className="h-3 w-3" />
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]">
                <th className="px-3 py-2.5">Actor role</th>
                <th className="px-3 py-2.5">Action</th>
                <th className="px-3 py-2.5">Target</th>
                <th className="px-3 py-2.5">Reason</th>
                <th className="px-3 py-2.5">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eee8e0]">
              {auditResult.error ? (
                <tr><td colSpan={5} className="py-6 text-center text-[#7c727e]">Audit events are unavailable because the database query failed.</td></tr>
              ) : typedAuditLogs.length ? (
                typedAuditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-[#fff8f2]">
                    <td className="px-3 py-2.5 font-bold text-[#211b29]">{log.actor_role || "Unknown"}</td>
                    <td className="px-3 py-2.5 font-mono text-[11px] text-[#c45a3a]">{log.action}</td>
                    <td className="px-3 py-2.5 text-[#514754]">{log.target_type || "—"}{log.target_id ? `: ${log.target_id.slice(0, 18)}` : ""}</td>
                    <td className="px-3 py-2.5 text-[#7c727e]">{log.reason || "—"}</td>
                    <td className="px-3 py-2.5 text-[#7c727e]">{log.result_status || "Unknown"}</td>
                  </tr>
                ))
              ) : (
                <tr><td colSpan={5} className="py-6 text-center text-[#7c727e]">No admin audit events recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section> : null}
    </div>
  );
}
