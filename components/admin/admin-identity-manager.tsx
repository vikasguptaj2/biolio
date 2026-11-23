"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Shield, UserPlus, UserRoundX } from "lucide-react";
import { useRouter } from "next/navigation";

interface AdminRole {
  id: string;
  name: string;
  description: string;
  requires_mfa: boolean;
  permissions: string[];
}

interface AdminIdentity {
  user_id: string;
  role_id: string;
  is_active: boolean;
  revoked_at: string | null;
  created_at: string;
  mfa_enrolled: boolean;
  user: { id: string; email: string; full_name: string | null; account_status: string } | null;
  role: { id: string; name: string; description: string; requires_mfa: boolean } | null;
}

interface AdminIdentityResponse {
  identities: AdminIdentity[];
  roles: AdminRole[];
}

async function fetchAdminIdentities(): Promise<AdminIdentityResponse> {
  const response = await fetch("/api/admin/identities", { cache: "no-store" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || "Administrator identities could not be loaded.");
  return body as AdminIdentityResponse;
}

export function AdminIdentityManager() {
  const router = useRouter();
  const [payload, setPayload] = useState<AdminIdentityResponse>({ identities: [], roles: [] });
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchAdminIdentities();
      setPayload(next);
      setRoleId((current) => current || next.roles[0]?.id || "");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Administrator identities could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchAdminIdentities().then((next) => {
      if (cancelled) return;
      setError(null);
      setPayload(next);
      setRoleId((current) => current || next.roles[0]?.id || "");
    }).catch((caught: unknown) => {
      if (!cancelled) setError(caught instanceof Error ? caught.message : "Administrator identities could not be loaded.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  async function mutate(body: Record<string, string>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await fetch("/api/admin/identities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        const detail = result?.error?.message || "Administrator role change failed.";
        if (response.status === 428) throw new Error(`${detail} Use the Verify button in the admin header.`);
        throw new Error(detail);
      }
      setMessage(body.action === "assign" ? "Administrator role assigned and audited." : "Administrator role revoked and audited.");
      setEmail("");
      setReason("");
      await load();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Administrator role change failed.");
    } finally {
      setBusy(false);
    }
  }

  function assign(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!roleId) return;
    void mutate({ action: "assign", email: email.trim(), roleId, reason: reason.trim() });
  }

  const activeIdentities = payload.identities.filter((identity) => identity.is_active && !identity.revoked_at);

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 shadow-[0_8px_28px_rgba(33,27,41,0.04)]">
        <div className="mb-4 flex items-center gap-2 text-sm font-bold text-[#211b29]"><UserPlus className="h-4 w-4 text-[#f36b3f]" /> Assign an existing admin-only account</div>
        <form onSubmit={assign} className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.5fr)_auto]">
          <label className="text-xs font-semibold text-[#514754]">
            Account email
            <input required type="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm font-normal text-[#211b29] outline-none focus:border-[#f36b3f]" placeholder="ops@example.com" />
          </label>
          <label className="text-xs font-semibold text-[#514754]">
            Role
            <select required value={roleId} onChange={(event) => setRoleId(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm font-normal text-[#211b29] outline-none focus:border-[#f36b3f]">
              {payload.roles.map((role) => <option key={role.id} value={role.id}>{role.name} · {role.permissions.length} permissions</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold text-[#514754]">
            Reason for assignment or revocation
            <input required minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm font-normal text-[#211b29] outline-none focus:border-[#f36b3f]" placeholder="Support rotation for November" />
          </label>
          <button disabled={busy || !payload.roles.length} className="self-end inline-flex items-center justify-center gap-2 rounded-lg bg-[#211b29] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
            Assign
          </button>
        </form>
        <p className="mt-3 text-xs text-[#77707a]">Only existing accounts without an active creator workspace can be assigned. The recipient enrolls an authenticator at first admin sign-in. Role permissions must fit within your own role.</p>
      </section>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}
      {message && <div role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{message}</div>}

      <section className="overflow-hidden rounded-xl border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.04)]">
        <div className="flex items-center justify-between border-b border-[#eee8e0] p-5">
          <div><h2 className="text-sm font-bold text-[#211b29]">Administrator assignments</h2><p className="mt-1 text-xs text-[#77707a]">{activeIdentities.length} active identities</p></div>
          <button type="button" onClick={() => { setLoading(true); setError(null); void load(); }} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold text-[#514754] disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead className="bg-[#faf6f0] text-[10px] uppercase tracking-wider text-[#77707a]"><tr><th className="px-5 py-3">Identity</th><th className="px-5 py-3">Role</th><th className="px-5 py-3">MFA</th><th className="px-5 py-3">State</th><th className="px-5 py-3 text-right">Action</th></tr></thead>
            <tbody className="divide-y divide-[#eee8e0]">
              {loading ? <tr><td colSpan={5} className="p-8 text-center text-xs text-[#77707a]">Loading admin access…</td></tr> : payload.identities.length ? payload.identities.map((identity) => (
                <tr key={`${identity.user_id}-${identity.role_id}`}>
                  <td className="px-5 py-4"><div className="font-semibold text-[#211b29]">{identity.user?.full_name || identity.user?.email || "Unknown account"}</div><div className="mt-0.5 text-xs text-[#77707a]">{identity.user?.email || identity.user_id}</div></td>
                  <td className="px-5 py-4"><div className="inline-flex items-center gap-1.5 rounded-full bg-[#f0eafa] px-2.5 py-1 text-xs font-bold text-[#493a5c]"><Shield className="h-3.5 w-3.5" />{identity.role?.name || identity.role_id}</div></td>
                  <td className="px-5 py-4 text-xs">{identity.mfa_enrolled ? <span className="font-bold text-emerald-700">Enrolled</span> : <span className="font-bold text-amber-700">Setup pending</span>}</td>
                  <td className="px-5 py-4"><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${identity.is_active && !identity.revoked_at ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"}`}>{identity.is_active && !identity.revoked_at ? "Active" : "Revoked"}</span></td>
                  <td className="px-5 py-4 text-right">{identity.is_active && !identity.revoked_at ? <button type="button" disabled={busy || reason.trim().length < 5} onClick={() => void mutate({ action: "revoke", userId: identity.user_id, roleId: identity.role_id, reason: reason.trim() })} className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"><UserRoundX className="h-3.5 w-3.5" /> Revoke</button> : <span className="text-xs text-[#9a929d]">—</span>}</td>
                </tr>
              )) : <tr><td colSpan={5} className="p-8 text-center text-xs text-[#77707a]">No admin role assignments are available.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
