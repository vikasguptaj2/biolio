"use client";

import { useCallback, useEffect, useState } from "react";
import { BookOpenCheck, Loader2, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";

interface ModerationProfile {
  id: string;
  workspace_id: string;
  handle: string;
  display_name: string;
  moderation_state: "normal" | "soft_hidden" | "restricted";
  is_published: boolean;
  updated_at: string;
}

const stateLabels: Record<ModerationProfile["moderation_state"], string> = {
  normal: "Public",
  soft_hidden: "Soft hidden",
  restricted: "Restricted",
};

async function fetchModerationProfiles(): Promise<ModerationProfile[]> {
  const response = await fetch("/api/admin/moderation", { cache: "no-store" });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message || "Moderation records are unavailable.");
  return (body.profiles || []) as ModerationProfile[];
}

export function ModerationQueue() {
  const router = useRouter();
  const [profiles, setProfiles] = useState<ModerationProfile[]>([]);
  const [states, setStates] = useState<Record<string, ModerationProfile["moderation_state"]>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const profiles = await fetchModerationProfiles();
      setProfiles(profiles);
      setStates(Object.fromEntries(profiles.map((profile) => [profile.id, profile.moderation_state])));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Moderation records are unavailable.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchModerationProfiles().then((profiles) => {
      if (cancelled) return;
      setError(null);
      setProfiles(profiles);
      setStates(Object.fromEntries(profiles.map((profile) => [profile.id, profile.moderation_state])));
    }).catch((caught: unknown) => {
      if (!cancelled) setError(caught instanceof Error ? caught.message : "Moderation records are unavailable.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  async function save(profile: ModerationProfile) {
    setBusyId(profile.id);
    setError(null);
    try {
      const response = await fetch("/api/admin/moderation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ profileId: profile.id, moderationState: states[profile.id], reason: reasons[profile.id] || "" }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = body?.error?.message || "Moderation update failed.";
        throw new Error(`${message}${response.status === 428 ? " Verify privileged access in the admin sidebar." : ""}`);
      }
      setReasons((current) => ({ ...current, [profile.id]: "" }));
      await load();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Moderation update failed.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="overflow-hidden rounded-xl border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.04)]">
      <div className="flex items-center justify-between border-b border-[#eee8e0] p-5"><div><h2 className="text-sm font-bold text-[#211b29]">Creator websites</h2><p className="mt-1 text-xs text-[#77707a]">Only published profile metadata is shown here. Moderation changes are audited and take effect on public reads.</p></div><button type="button" onClick={() => { setLoading(true); setError(null); void load(); }} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold text-[#514754] disabled:opacity-50"><RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />Refresh</button></div>
      {error ? <div role="alert" className="border-b border-red-200 bg-red-50 px-5 py-3 text-sm text-red-800">{error}</div> : null}
      <div className="divide-y divide-[#eee8e0]">
        {loading ? <div className="p-10 text-center text-xs text-[#77707a]">Loading moderation records…</div> : profiles.length ? profiles.map((profile) => (
          <article key={profile.id} className="grid gap-4 p-5 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-start">
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><BookOpenCheck className="h-4 w-4 text-[#f36b3f]" /><h3 className="font-bold text-[#211b29]">{profile.display_name}</h3><span className="font-mono text-xs text-[#77707a]">/@{profile.handle}</span></div><p className="mt-1 text-xs text-[#77707a]">{profile.is_published ? "Published" : "Draft only"} · updated {new Date(profile.updated_at).toLocaleDateString()}</p><p className="mt-1 break-all text-[10px] text-[#9a929d]">Workspace {profile.workspace_id}</p></div>
            <div className="grid gap-2 sm:grid-cols-[150px_minmax(220px,1fr)_auto] xl:w-[600px]">
              <label className="text-[10px] font-bold uppercase tracking-wide text-[#77707a]">Visibility<select value={states[profile.id] || profile.moderation_state} onChange={(event) => setStates((current) => ({ ...current, [profile.id]: event.target.value as ModerationProfile["moderation_state"] }))} className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white px-2.5 py-2 text-xs font-medium normal-case text-[#211b29]"><option value="normal">Public</option><option value="soft_hidden">Soft hidden</option><option value="restricted">Restricted</option></select></label>
              <label className="text-[10px] font-bold uppercase tracking-wide text-[#77707a]">Action reason<input value={reasons[profile.id] || ""} onChange={(event) => setReasons((current) => ({ ...current, [profile.id]: event.target.value }))} maxLength={500} minLength={5} className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white px-2.5 py-2 text-xs font-medium normal-case text-[#211b29]" placeholder="Policy issue or appeal decision" /></label>
              <button type="button" disabled={busyId === profile.id || (states[profile.id] || profile.moderation_state) === profile.moderation_state || (reasons[profile.id] || "").trim().length < 5} onClick={() => void save(profile)} className="self-end inline-flex h-[34px] items-center justify-center gap-1.5 rounded-lg bg-[#211b29] px-3 text-xs font-bold text-white disabled:opacity-40">{busyId === profile.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}Apply</button>
              <span className="sr-only">Current state: {stateLabels[profile.moderation_state]}</span>
            </div>
          </article>
        )) : <div className="p-10 text-center text-xs text-[#77707a]">No creator websites were found.</div>}
      </div>
    </section>
  );
}
