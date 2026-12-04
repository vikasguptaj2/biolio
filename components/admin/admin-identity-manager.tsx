"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RefreshCw, Shield } from "lucide-react";

interface AdminRole {
  id: string;
  name: string;
  description: string;
  permissions: string[];
}

interface AdminIdentity {
  user_id: string;
  role_id: string;
  is_active: boolean;
  revoked_at: string | null;
  created_at: string;
  user: { id: string; email: string; full_name: string | null; account_status: string } | null;
  role: { id: string; name: string; description: string } | null;
}

interface AdminIdentityResponse {
  singleAdminMode?: boolean;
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
  const [payload, setPayload] = useState<AdminIdentityResponse>({ identities: [], roles: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPayload(await fetchAdminIdentities());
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
    }).catch((caught: unknown) => {
      if (!cancelled) setError(caught instanceof Error ? caught.message : "Administrator identities could not be loaded.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  const activeIdentities = payload.identities.filter((identity) => identity.is_active && !identity.revoked_at);

  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 shadow-[0_8px_28px_rgba(33,27,41,0.04)]">
        <div className="flex items-center gap-2 text-sm font-bold text-[#211b29]">
          <Shield className="h-4 w-4 text-[#f36b3f]" />
          Single Super Admin Mode Active
        </div>
        <p className="mt-2 text-xs text-[#6b626d]">
          Secondary operator provisioning is disabled. Administrative access is restricted to the single privately configured Super Admin account backed by scrypt credential verification, IP allowlist enforcement, and session-bound reauthentication.
        </p>
      </section>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

      <section className="overflow-hidden rounded-xl border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.04)]">
        <div className="flex items-center justify-between border-b border-[#eee8e0] p-5">
          <div>
            <h2 className="text-sm font-bold text-[#211b29]">Administrator assignments</h2>
            <p className="mt-1 text-xs text-[#77707a]">{activeIdentities.length} active identity</p>
          </div>
          <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold text-[#514754] disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-[#faf6f0] text-[10px] uppercase tracking-wider text-[#77707a]">
              <tr>
                <th className="px-5 py-3">Identity</th>
                <th className="px-5 py-3">Role</th>
                <th className="px-5 py-3">State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#eee8e0]">
              {loading ? <tr><td colSpan={3} className="p-8 text-center text-xs text-[#77707a]"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading admin access…</td></tr> : payload.identities.length ? payload.identities.map((identity) => (
                <tr key={`${identity.user_id}-${identity.role_id}`}>
                  <td className="px-5 py-4"><div className="font-semibold text-[#211b29]">{identity.user?.full_name || identity.user?.email || "Unknown account"}</div><div className="mt-0.5 text-xs text-[#77707a]">{identity.user?.email || identity.user_id}</div></td>
                  <td className="px-5 py-4"><div className="inline-flex items-center gap-1.5 rounded-full bg-[#f0eafa] px-2.5 py-1 text-xs font-bold text-[#493a5c]"><Shield className="h-3.5 w-3.5" />{identity.role?.name || identity.role_id}</div></td>
                  <td className="px-5 py-4"><span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${identity.is_active && !identity.revoked_at ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-500"}`}>{identity.is_active && !identity.revoked_at ? "Active" : "Revoked"}</span></td>
                </tr>
              )) : <tr><td colSpan={3} className="p-8 text-center text-xs text-[#77707a]">No admin role assignments are available.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
