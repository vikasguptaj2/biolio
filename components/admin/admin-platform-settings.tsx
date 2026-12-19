"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, Loader2, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { formatAdminUtc } from "@/lib/server/admin/instadm-control-core";
import type { AdminSettingsDiagnosticsSnapshot } from "@/lib/server/admin/settings-diagnostics-core";

interface SettingRow { key: string; value: unknown; version: number; updated_at: string }
interface SettingsValue { enabled: boolean; message?: string }
const SETTING_LABELS: Record<string, { title: string; description: string }> = {
  new_workspace_signups_enabled: { title: "New creator workspaces", description: "Allow eligible new creators to create a Biolio workspace." },
  public_bio_publishing_enabled: { title: "Public Bio publishing", description: "Allow creators to publish new versions of their shareable Biolio pages." },
};

async function fetchPlatformSettings(): Promise<SettingRow[]> {
  const response = await fetch("/api/admin/settings", { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(payload.settings)) throw new Error(payload?.error?.message || "Platform settings could not be loaded.");
  return payload.settings as SettingRow[];
}

async function fetchSettingsDiagnostics(): Promise<AdminSettingsDiagnosticsSnapshot> {
  const response = await fetch("/api/admin/settings/diagnostics", {
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.diagnostics) {
    throw new Error(
      payload?.error?.message || "Integration diagnostics could not be loaded."
    );
  }
  return payload.diagnostics as AdminSettingsDiagnosticsSnapshot;
}

export function AdminPlatformSettings() {
  const [settings, setSettings] = useState<SettingRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, string>>({});
  const [diagnostics, setDiagnostics] =
    useState<AdminSettingsDiagnosticsSnapshot | null>(null);
  const [diagLoading, setDiagLoading] = useState(true);
  const [diagError, setDiagError] = useState<string | null>(null);

  const loadDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    setDiagError(null);
    try {
      setDiagnostics(await fetchSettingsDiagnostics());
    } catch (caught) {
      setDiagError(
        caught instanceof Error
          ? caught.message
          : "Integration diagnostics could not be loaded."
      );
    } finally {
      setDiagLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSettings(await fetchPlatformSettings());
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Platform settings could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPlatformSettings().then((settings) => {
      if (cancelled) return;
      setError(null);
      setSettings(settings);
    }).catch((caught: unknown) => {
      if (!cancelled) setError(caught instanceof Error ? caught.message : "Platform settings could not be loaded.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    fetchSettingsDiagnostics().then((snap) => {
      if (cancelled) return;
      setDiagError(null);
      setDiagnostics(snap);
    }).catch((caught: unknown) => {
      if (!cancelled) {
        setDiagError(
          caught instanceof Error
            ? caught.message
            : "Integration diagnostics could not be loaded."
        );
      }
    }).finally(() => {
      if (!cancelled) setDiagLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  function updateValue(key: string, changes: Partial<SettingsValue>) {
    setSettings((current) => current.map((row) => row.key === key ? { ...row, value: { ...(row.value as SettingsValue), ...changes } } : row));
  }

  async function save(row: SettingRow) {
    setSaving(row.key);
    setFeedback((current) => ({ ...current, [row.key]: "" }));
    try {
      const response = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: row.key, value: row.value, reason: reason[row.key]?.trim() || "" }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error?.message || "Setting could not be saved.");
      setReason((current) => ({ ...current, [row.key]: "" }));
      setFeedback((current) => ({ ...current, [row.key]: "Saved and audited" }));
      await load();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Setting could not be saved.";
      setFeedback((current) => ({ ...current, [row.key]: message.includes("privileged") ? `${message} Verify step-up in the admin sidebar.` : message }));
    } finally {
      setSaving(null);
    }
  }

  if (loading) return <div className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center text-xs text-[#7c727e]"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading platform settings…</div>;
  if (error) return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800">{error}</div>;

  return <div className="space-y-4">
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Instagram dispatch settings are deliberately excluded and remain frozen during the Biolio Bio phase.</div>
    {settings.map((row) => {
      const value = (row.value && typeof row.value === "object" ? row.value : {}) as SettingsValue;
      const details = SETTING_LABELS[row.key] || { title: row.key, description: "Platform setting stored in Supabase." };
      return <section key={row.key} className="rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-5 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"><div><h2 className="text-sm font-bold text-[#211b29]">{details.title}</h2><p className="mt-1 text-xs text-[#7c727e]">{details.description}</p><code className="mt-2 inline-block font-mono text-[9px] text-[#aaa0ad]">{row.key} · version {row.version}</code></div><label className="inline-flex items-center gap-2 text-xs font-semibold text-[#514754]"><input type="checkbox" checked={Boolean(value.enabled)} onChange={(event) => updateValue(row.key, { enabled: event.target.checked })} className="h-4 w-4 accent-[#f36b3f]" />Enabled</label></div>
        <label className="mt-4 block text-xs font-semibold">Audit reason<textarea required minLength={5} maxLength={500} rows={2} value={reason[row.key] || ""} onChange={(event) => setReason((current) => ({ ...current, [row.key]: event.target.value }))} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]" /></label>
        <div className="mt-3 flex items-center justify-between gap-3"><span role="status" className="text-[10px] text-[#7c727e]">{feedback[row.key] || `Last changed ${new Date(row.updated_at).toLocaleString()}`}</span><button type="button" onClick={() => void save(row)} disabled={saving === row.key || (reason[row.key] || "").trim().length < 5} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-[10px] font-bold text-white disabled:opacity-50">{saving === row.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}Save setting</button></div>
      </section>;
    })}
    {!settings.length ? <p className="rounded-lg border border-dashed border-[#e5dcd1] bg-[#fffdf8] p-8 text-center text-xs text-[#7c727e]">No editable platform settings are configured.</p> : null}

    <section className="space-y-4 rounded-lg border border-[#e5dcd1] bg-[#fffdf8] p-5 shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-widest text-[#b84a27]">
            <ShieldCheck className="h-3.5 w-3.5" />
            Non-Secret Configuration &amp; Provider Diagnostics
          </div>
          <h2 className="mt-1 text-base font-bold text-[#211b29]">
            Integration &amp; platform readiness
          </h2>
          <p className="mt-0.5 text-xs text-[#5e5563]">
            Verifies environment readiness and database connectivity without exposing secrets, keys, or tokens.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadDiagnostics()}
          disabled={diagLoading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#ded5ca] bg-white px-3 py-1.5 text-[11px] font-bold text-[#211b29] hover:border-[#f36b3f] disabled:opacity-50"
        >
          {diagLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-[#f36b3f]" />
          )}
          Recheck readiness
        </button>
      </div>

      {diagError ? (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900">
          {diagError}
        </div>
      ) : diagnostics ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#eee8e0] bg-[#faf6f0] px-3 py-2 text-[11px] text-[#514754]">
            <span className="inline-flex items-center gap-1.5 font-bold text-[#211b29]">
              <Activity className="h-3.5 w-3.5 text-[#f36b3f]" />
              Overall posture: {diagnostics.overallPosture}
            </span>
            <span>Observed {formatAdminUtc(diagnostics.observedAt)}</span>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {diagnostics.cards.map((card) => (
              <div
                key={card.id}
                className="rounded-lg border border-[#eee8e0] bg-[#faf6f0] p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#5e5563]">
                      {card.category}
                    </div>
                    <h3 className="mt-0.5 text-xs font-bold text-[#211b29]">
                      {card.title}
                    </h3>
                  </div>
                  <span className="shrink-0 rounded-full border border-[#ded5ca] bg-white px-2 py-0.5 font-mono text-[10px] font-bold text-[#211b29]">
                    {card.status}
                  </span>
                </div>
                <p className="mt-2 text-[11px] text-[#514754]">{card.summary}</p>
                <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 border-t border-[#e5dcd1] pt-2 text-[10px]">
                  {Object.entries(card.details).map(([k, v]) => (
                    <div key={k} className="truncate">
                      <dt className="inline text-[#5e5563]">{k}: </dt>
                      <dd className="inline font-mono font-semibold text-[#211b29]">
                        {v === null ? "—" : String(v)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </section>
  </div>;
}
