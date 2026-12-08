"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search, ShieldCheck, UserRound, X } from "lucide-react";

interface AdminUserRow {
  id: string;
  email: string;
  fullName: string | null;
  accountStatus: string;
  createdAt: string;
  isAdmin: boolean;
  workspaces: Array<{ id: string; slug: string; status: string }>;
}

interface AdminUsersResponse {
  users: AdminUserRow[];
  page: number;
  hasMore: boolean;
}

async function fetchAdminUsers(
  search: string,
  page: number,
  signal?: AbortSignal,
): Promise<AdminUsersResponse> {
  const params = new URLSearchParams();
  if (search.trim()) params.set("q", search.trim());
  params.set("page", String(page));
  const response = await fetch(`/api/admin/users?${params.toString()}`, {
    cache: "no-store",
    signal,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(payload.users)) throw new Error(payload?.error?.message || "User data could not be loaded.");
  return {
    users: payload.users as AdminUserRow[],
    page: typeof payload.page === "number" ? payload.page : page,
    hasMore: Boolean(payload.hasMore),
  };
}

export function AdminUsersTable({ canSuspend, canReactivate }: { canSuspend: boolean; canReactivate: boolean }) {
  const router = useRouter();
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selected, setSelected] = useState<AdminUserRow | null>(null);
  const [reason, setReason] = useState("");
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const loadUsers = useCallback(async (search: string, targetPage = 1) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setLoading(true);
    setLoadError(null);
    try {
      const result = await fetchAdminUsers(search, targetPage, controller.signal);
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      setUsers(result.users);
      setPage(result.page);
      setHasMore(result.hasMore);
    } catch (error) {
      if ((error instanceof DOMException && error.name === "AbortError") || controller.signal.aborted) return;
      if (seq !== requestSeqRef.current) return;
      setLoadError(error instanceof Error ? error.message : "User data could not be loaded.");
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    fetchAdminUsers("", 1, controller.signal).then((result) => {
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      setLoadError(null);
      setUsers(result.users);
      setPage(result.page);
      setHasMore(result.hasMore);
    }).catch((error: unknown) => {
      if ((error instanceof DOMException && error.name === "AbortError") || controller.signal.aborted) return;
      if (seq !== requestSeqRef.current) return;
      setLoadError(error instanceof Error ? error.message : "User data could not be loaded.");
    }).finally(() => {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    });
    return () => {
      controller.abort();
    };
  }, []);

  async function changeStatus() {
    if (!selected) return;
    setSaving(true);
    setActionError(null);
    const status = selected.accountStatus === "suspended" ? "active" : "suspended";
    try {
      const response = await fetch("/api/admin/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: selected.id, status, reason: reason.trim() }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error?.message || "Account status update failed.");
      setSelected(null);
      setReason("");
      await loadUsers(query, page);
      router.refresh();
    } catch (error) {
      setActionError(`${error instanceof Error ? error.message : "Account status update failed."}${error instanceof Error && error.message.includes("privileged") ? " Verify step-up in the admin sidebar." : ""}`);
    } finally {
      setSaving(false);
    }
  }

  return <>
    <section className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-4 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <form onSubmit={(event) => { event.preventDefault(); void loadUsers(query, 1); }} className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="admin-user-search">Search accounts by email or name</label>
        <input id="admin-user-search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by email or name" maxLength={100} className="min-w-0 flex-1 rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#f36b3f]" />
        <button type="submit" disabled={loading} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#211b29] px-4 py-2.5 text-xs font-bold text-white disabled:opacity-50"><Search className="h-3.5 w-3.5" />Search accounts</button>
        {query ? <button type="button" disabled={loading} onClick={() => { setQuery(""); void loadUsers("", 1); }} className="rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-xs font-bold text-[#514754] disabled:opacity-50">Clear</button> : null}
      </form>
    </section>

    {loadError ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800">{loadError}</div> : null}
    <div className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead><tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Account</th><th className="px-4 py-3">Workspaces</th><th className="px-4 py-3">Created</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Action</th></tr></thead>
          <tbody className="divide-y divide-[#eee8e0]">
            {loading ? <tr><td colSpan={5} className="px-4 py-10 text-center text-[#7c727e]"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading accounts…</td></tr> : users.length ? users.map((user) => <tr key={user.id} className="hover:bg-[#fff8f2]">
              <td className="px-4 py-3"><div className="flex items-center gap-2 font-bold text-[#211b29]">{user.isAdmin ? <ShieldCheck className="h-3.5 w-3.5 text-[#f36b3f]" /> : <UserRound className="h-3.5 w-3.5 text-[#7c727e]" />}{user.fullName || "Unnamed account"}</div><div className="mt-1 text-[#7c727e]">{user.email}</div><div className="mt-1 font-mono text-[9px] text-[#aaa0ad]">{user.id}</div></td>
              <td className="px-4 py-3">{user.workspaces.length ? <div className="space-y-1">{user.workspaces.map((workspace) => <div key={workspace.id} className="text-[#514754]">@{workspace.slug} <span className="text-[9px] uppercase text-[#7c727e]">{workspace.status}</span></div>)}</div> : <span className="text-[#7c727e]">No workspace</span>}</td>
              <td className="px-4 py-3 text-[#7c727e]">{new Date(user.createdAt).toLocaleDateString()}</td>
              <td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-[9px] font-bold uppercase ${user.accountStatus === "active" ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-800"}`}>{user.accountStatus}</span>{user.isAdmin ? <div className="mt-1 text-[9px] text-[#7c727e]">Admin roles are managed separately.</div> : null}</td>
              <td className="px-4 py-3 text-right">{user.isAdmin ? <span className="text-[10px] text-[#7c727e]">Identity managed in Admin Console</span> : user.accountStatus === "suspended" ? canReactivate ? <button type="button" onClick={() => { setSelected(user); setActionError(null); }} className="rounded-lg bg-emerald-100 px-3 py-2 text-[10px] font-bold text-emerald-800">Reactivate</button> : <span className="text-[10px] text-[#7c727e]">View only</span> : canSuspend ? <button type="button" onClick={() => { setSelected(user); setActionError(null); }} className="rounded-lg bg-red-100 px-3 py-2 text-[10px] font-bold text-red-800">Suspend</button> : <span className="text-[10px] text-[#7c727e]">View only</span>}</td>
            </tr>) : <tr><td colSpan={5} className="px-4 py-10 text-center text-[#7c727e]">No user accounts match this search.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eee8e0] px-4 py-3 text-[10px] text-[#7c727e]">
        <span>Page {page} &middot; Showing {users.length} accounts. Status changes are audited and enforced by database access checks.</span>
        {(page > 1 || hasMore) ? (
          <div className="flex items-center gap-2">
            <button type="button" disabled={loading || page <= 1} onClick={() => void loadUsers(query, page - 1)} className="rounded border border-[#ded5ca] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] disabled:opacity-40">Previous</button>
            <button type="button" disabled={loading || !hasMore} onClick={() => void loadUsers(query, page + 1)} className="rounded border border-[#ded5ca] bg-white px-2.5 py-1 text-[11px] font-bold text-[#211b29] disabled:opacity-40">Next</button>
          </div>
        ) : null}
      </div>
    </div>

    {selected ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="user-status-title">
      <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl">
        <div className="flex items-start justify-between gap-4"><div><h2 id="user-status-title" className="text-base font-bold">{selected.accountStatus === "suspended" ? "Reactivate account" : "Suspend account"}</h2><p className="mt-1 text-xs text-[#77707a]">{selected.email}</p></div><button type="button" aria-label="Close" onClick={() => setSelected(null)} className="rounded-lg p-1 text-[#7c727e] hover:bg-[#f4efe7]"><X className="h-4 w-4" /></button></div>
        <p className="mt-3 text-xs text-[#77707a]">Suspended accounts lose creator API and row access. The change is recorded in the administrator audit log.</p>
        {actionError ? <div role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-800">{actionError}</div> : null}
        <label className="mt-4 block text-xs font-semibold">Reason<textarea required minLength={5} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]" /></label>
        <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setSelected(null)} className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold">Cancel</button><button type="button" disabled={saving || reason.trim().length < 5} onClick={() => void changeStatus()} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}Confirm</button></div>
      </div>
    </div> : null}
  </>;
}
