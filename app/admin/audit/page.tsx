import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdminPagePermission } from "@/lib/admin-auth";
import { FileSearch, ShieldAlert } from "lucide-react";

interface AuditRow { id: string; actor_user_id: string | null; actor_role: string | null; permission_used: string | null; action: string; target_type: string | null; target_id: string | null; reason: string | null; result_status: string | null; created_at: string }
interface SecurityRow { id: string; event_type: string; actor_user_id: string | null; endpoint: string | null; severity: string; created_at: string }
interface LoginRow { id: string; email_hash: string; ip_hash: string; success: boolean; attempted_at: string }

export const instant = false;

export default async function AdminAuditPage() {
  await requireAdminPagePermission("audit.read");
  const adminDb = createAdminClient();
  const [auditResult, securityResult, loginResult] = await Promise.all([
    adminDb.from("admin_audit_logs").select("id,actor_user_id,actor_role,permission_used,action,target_type,target_id,reason,result_status,created_at").order("created_at", { ascending: false }).limit(50),
    adminDb.from("security_events").select("id,event_type,actor_user_id,endpoint,severity,created_at").order("created_at", { ascending: false }).limit(50),
    adminDb.from("admin_login_attempts").select("id,email_hash,ip_hash,success,attempted_at").order("attempted_at", { ascending: false }).limit(50),
  ]);
  const auditRows = (auditResult.data || []) as unknown as AuditRow[];
  const securityRows = (securityResult.data || []) as unknown as SecurityRow[];
  const loginRows = (loginResult.data || []) as unknown as LoginRow[];

  return <div className="mx-auto max-w-7xl space-y-6">
    <header><div className="mb-2 inline-flex items-center gap-2 text-[9px] font-bold uppercase tracking-[1.8px] text-[#f36b3f]"><FileSearch className="h-3.5 w-3.5" />ADMIN GOVERNANCE</div><h1 className="font-editorial text-3xl font-semibold text-[#211b29]">Audit &amp; security history</h1><p className="mt-1 text-xs text-[#7c727e]">Recent privileged actions, security events, and administrator authentication attempts from the live database.</p></header>

    <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="text-xs font-bold text-[#211b29]">Administrator actions</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">Latest 50 admin audit rows</p></div>
      {auditResult.error ? <div role="alert" className="p-5 text-xs text-red-800">Admin action records are unavailable because the database query failed.</div> : <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-xs"><thead><tr className="bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Actor</th><th className="px-4 py-3">Action / permission</th><th className="px-4 py-3">Target</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3">Result</th><th className="px-4 py-3">Time</th></tr></thead><tbody className="divide-y divide-[#eee8e0]">{auditRows.length ? auditRows.map((row) => <tr key={row.id}><td className="px-4 py-3"><div className="font-bold text-[#211b29]">{row.actor_role || "Unknown role"}</div><div className="mt-1 font-mono text-[9px] text-[#7c727e]">{row.actor_user_id || "system"}</div></td><td className="px-4 py-3"><div className="font-mono font-bold text-[#c45a3a]">{row.action}</div><div className="mt-1 text-[9px] text-[#7c727e]">{row.permission_used || "—"}</div></td><td className="px-4 py-3 text-[#514754]">{row.target_type || "—"}{row.target_id ? <div className="mt-1 max-w-48 truncate font-mono text-[9px] text-[#7c727e]">{row.target_id}</div> : null}</td><td className="max-w-xs px-4 py-3 text-[#514754]">{row.reason || "—"}</td><td className="px-4 py-3"><span className="rounded-full bg-[#f0eafa] px-2 py-1 text-[9px] font-bold uppercase text-[#655574]">{row.result_status || "unknown"}</span></td><td className="whitespace-nowrap px-4 py-3 text-[10px] text-[#7c727e]">{new Date(row.created_at).toLocaleString()}</td></tr>) : <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">No administrator actions are recorded.</td></tr>}</tbody></table></div>}
    </section>

    <div className="grid gap-4 xl:grid-cols-2">
      <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]"><div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="flex items-center gap-2 text-xs font-bold text-[#211b29]"><ShieldAlert className="h-3.5 w-3.5 text-[#f36b3f]" />Security events</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">Latest 50 events; event details are not displayed.</p></div>{securityResult.error ? <div role="alert" className="p-5 text-xs text-red-800">Security events are unavailable because the database query failed.</div> : <div className="divide-y divide-[#eee8e0]">{securityRows.length ? securityRows.map((row) => <div key={row.id} className="flex items-start justify-between gap-4 p-4"><div><div className="font-mono text-xs font-bold text-[#211b29]">{row.event_type}</div><div className="mt-1 text-[10px] text-[#7c727e]">{row.endpoint || "Platform event"}{row.actor_user_id ? ` · ${row.actor_user_id}` : ""}</div></div><div className="shrink-0 text-right"><span className="rounded-full bg-amber-100 px-2 py-1 text-[9px] font-bold uppercase text-amber-800">{row.severity}</span><div className="mt-2 text-[9px] text-[#7c727e]">{new Date(row.created_at).toLocaleString()}</div></div></div>) : <p className="p-8 text-center text-xs text-[#7c727e]">No security events are recorded.</p>}</div>}</section>

      <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]"><div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="text-xs font-bold text-[#211b29]">Administrator sign-in attempts</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">Email and IP values are stored as one-way hashes.</p></div>{loginResult.error ? <div role="alert" className="p-5 text-xs text-red-800">Administrator sign-in records are unavailable because the database query failed.</div> : <div className="divide-y divide-[#eee8e0]">{loginRows.length ? loginRows.map((row) => <div key={row.id} className="flex items-center justify-between gap-4 p-4"><div><div className="font-mono text-[10px] text-[#514754]">Account hash {row.email_hash.slice(0, 12)}…</div><div className="mt-1 font-mono text-[9px] text-[#7c727e]">Network hash {row.ip_hash.slice(0, 12)}…</div></div><div className="shrink-0 text-right"><span className={`rounded-full px-2 py-1 text-[9px] font-bold uppercase ${row.success ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"}`}>{row.success ? "Success" : "Failure"}</span><div className="mt-2 text-[9px] text-[#7c727e]">{new Date(row.attempted_at).toLocaleString()}</div></div></div>) : <p className="p-8 text-center text-xs text-[#7c727e]">No administrator sign-in attempts are recorded.</p>}</div>}</section>
    </div>
  </div>;
}
