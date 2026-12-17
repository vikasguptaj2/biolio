"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import {
  LogOut,
  Loader2,
  AlertCircle,
  Plus,
  X,
  TicketPercent,
  Lock,
  Unlock,
  ShieldCheck,
} from "lucide-react";

/**
 * Super Admin Sign Out Button
 */
export function AdminSignOutButton() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function handleSignOut() {
    setLoading(true);
    try {
      await fetch("/api/admin/auth", { method: "DELETE" });
      router.push("/admin/login");
      router.refresh();
    } catch {
      router.push("/admin/login");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
    <button
      type="button"
      onClick={handleSignOut}
      disabled={loading}
      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-[#ff8f85] hover:bg-[#a62639]/20 transition-colors disabled:opacity-50"
    >
      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <LogOut className="h-4 w-4" />
      )}
      Sign Out of Ops Console
    </button>
    </>
  );
}

/**
 * Live Workspace Plan & Single-Product Lock Override Control
 */
export function WorkspaceStatusControl({
  workspaceId,
  currentStatus = "active",
  canManage = true,
}: {
  workspaceId: string;
  currentStatus?: string;
  canManage?: boolean;
}) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const [status, setStatus] = useState(currentStatus);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  async function applyStatus() {
    const nextStatus = status === "suspended" ? "active" : "suspended";
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/workspaces/${workspaceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: nextStatus,
          reason: reason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = payload?.error?.message || "Workspace status change failed.";
        throw new Error(`${message}${res.status === 428 ? " Verify privileged access in the admin sidebar." : ""}`);
      }
      setStatus(nextStatus);
      setReason("");
      setOpen(false);
      setFeedback("Saved and audited");
      router.refresh();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Workspace status change failed.");
    } finally {
      setBusy(false);
      setTimeout(() => setFeedback(null), 6000);
    }
  }

  return (
    <>
      <div className="flex items-center justify-end gap-2">
        <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold uppercase ${status === "suspended" ? "bg-red-100 text-red-700" : "bg-emerald-100 text-emerald-700"}`}>{status}</span>
        {canManage ? <button type="button" disabled={!hydrated} onClick={() => setOpen(true)} className={`rounded-lg px-2.5 py-1.5 text-[10px] font-bold uppercase ${status === "suspended" ? "bg-emerald-100 text-emerald-800" : "bg-red-100 text-red-700"}`}>
          {status === "suspended" ? "Reactivate" : "Suspend"}
        </button> : null}
      </div>
      {feedback ? <p role="status" className="mt-1 max-w-64 text-right text-[10px] text-[#6b626d]">{feedback}</p> : null}
      {open && canManage ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby={`workspace-${workspaceId}-status-title`}>
          <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl">
            <h2 id={`workspace-${workspaceId}-status-title`} className="text-base font-bold">{status === "suspended" ? "Reactivate workspace" : "Suspend workspace"}</h2>
            <p className="mt-1 text-xs text-[#77707a]">Published pages stop serving while suspended. The action is recorded in the admin audit log.</p>
            <label className="mt-4 block text-xs font-semibold">Reason<textarea required minLength={5} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]" /></label>
            <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold">Cancel</button><button type="button" disabled={busy || reason.trim().length < 5} onClick={() => void applyStatus()} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}Confirm</button></div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * Super Admin Dynamic Coupon Campaign Creation Modal
 */
export function CreateCouponCampaignModal() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [discountType, setDiscountType] = useState<"percentage" | "fixed_amount">("percentage");
  const [discountValue, setDiscountValue] = useState("25");
  const [maxRedemptions, setMaxRedemptions] = useState("100");
  const [expiryDays, setExpiryDays] = useState("30");
  const [reason, setReason] = useState("");
  const [createdCode, setCreatedCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!code.trim()) return;

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/admin/promotions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          discountType,
          discountValue: Number(discountValue),
          maxRedemptions: Number(maxRedemptions),
          expiryDays: Number(expiryDays),
          reason: reason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(payload?.error?.message || "Failed to create campaign");
      }

      setCreatedCode(typeof payload.code === "string" ? payload.code : null);
      setReason("");
      router.refresh();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to create campaign";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-xl bg-[#c9b5f4] px-4 py-2.5 text-xs font-bold text-[#16121c] shadow-sm hover:bg-[#d8c8f8] transition-colors"
      >
        <Plus className="h-4 w-4" />
        New Bio Coupon Campaign
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-3xl border border-[#2e2638] bg-[#1d1824] p-6 text-white shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-[#2e2638] pb-4">
              <div className="flex items-center gap-2">
                <TicketPercent className="h-5 w-5 text-[#c9b5f4]" />
                <h3 className="font-display text-lg font-bold">
                  Create Dynamic Promo Campaign
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-[#9e93a4] hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {error && (
              <div className="rounded-xl border border-[#a62639]/40 bg-[#a62639]/20 p-3 text-xs text-[#ff8f85] flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {error}
              </div>
            )}

            {createdCode ? (
              <div className="rounded-xl border border-emerald-400/30 bg-emerald-900/20 p-4 text-xs text-emerald-100">
                <div className="font-bold">Campaign created. Save this code now.</div>
                <p className="mt-1 text-emerald-100/80">The full code is shown once and stored only as a keyed hash.</p>
                <div className="mt-3 flex gap-2">
                  <code className="flex-1 rounded-lg bg-black/25 px-3 py-2 font-mono text-sm font-bold tracking-wider">{createdCode}</code>
                  <button type="button" onClick={() => { void navigator.clipboard.writeText(createdCode).then(() => setCopied(true)).catch(() => setCopied(false)); }} className="rounded-lg bg-emerald-100 px-3 py-2 font-bold text-emerald-950">{copied ? "Copied" : "Copy"}</button>
                </div>
                <button type="button" onClick={() => { setCreatedCode(null); setCode(""); setCopied(false); }} className="mt-3 font-bold underline">Create another code</button>
              </div>
            ) : (

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4] mb-1">
                  Promotional Code (Uppercase)
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. LAUNCH25, ATELIER50"
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  className="w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3.5 py-2.5 text-xs text-white uppercase font-mono font-bold focus:outline-none focus:border-[#c9b5f4]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4] mb-1">
                    Discount Type
                  </label>
                  <select
                    value={discountType}
                    onChange={(e) => setDiscountType(e.target.value as "percentage" | "fixed_amount")}
                    className="w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3 py-2.5 text-xs text-white focus:outline-none focus:border-[#c9b5f4]"
                  >
                    <option value="percentage">Percentage (%)</option>
                    <option value="fixed_amount">Fixed Amount (₹ INR)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4] mb-1">
                    {discountType === "percentage" ? "Discount (%)" : "Discount (₹ INR)"}
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    max={discountType === "percentage" ? "100" : "20000000"}
                    placeholder={discountType === "percentage" ? "25" : "200"}
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    className="w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#c9b5f4]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4] mb-1">
                  Product scope
                </label>
                <select
                  value="bio_only"
                  disabled
                  className="w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3.5 py-2.5 text-xs text-white opacity-75"
                >
                  <option value="bio_only">Biolio Bio Standalone Only</option>
                </select>
              </div>

              <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4]">Audit reason<textarea required minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} rows={2} placeholder="Campaign or customer support reason" className="mt-1.5 w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3.5 py-2.5 text-xs font-normal text-white focus:outline-none focus:border-[#c9b5f4]" /></label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4] mb-1">
                    Max Redemptions
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={maxRedemptions}
                    onChange={(e) => setMaxRedemptions(e.target.value)}
                    className="w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#c9b5f4]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-[#9e93a4] mb-1">
                    Valid Days
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={expiryDays}
                    onChange={(e) => setExpiryDays(e.target.value)}
                    className="w-full rounded-xl border border-[#2e2638] bg-[#16121c] px-3.5 py-2.5 text-xs text-white focus:outline-none focus:border-[#c9b5f4]"
                  />
                </div>
              </div>

              <div className="pt-2 flex gap-3">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-xl border border-[#2e2638] px-4 py-2.5 text-xs font-bold text-[#9e93a4] hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#c9b5f4] py-2.5 text-xs font-bold text-[#16121c] shadow-md hover:bg-[#d8c8f8] disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Create Bio Campaign
                </button>
              </div>
            </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Feature Flag & Operational Killswitch Toggle Button
 */
export function FeatureFlagToggleButton({
  flagKey,
  initialEnabled,
  isEnabled,
  isKillswitch = flagKey.startsWith("killswitch."),
}: {
  flagKey: string;
  initialEnabled?: boolean;
  isEnabled?: boolean;
  isKillswitch?: boolean;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(Boolean(isEnabled ?? initialEnabled));
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleToggle() {
    setUpdating(true);
    setError(null);
    const nextState = !enabled;
    try {
      const res = await fetch("/api/admin/flags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: flagKey,
          isEnabled: nextState,
          reason: reason.trim(),
        }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = payload?.error?.message || "Feature flag update failed.";
        throw new Error(`${message}${res.status === 428 ? " Verify privileged access in the admin sidebar." : ""}`);
      }
      setEnabled(nextState);
      setReason("");
      setOpen(false);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Feature flag update failed.");
    } finally {
      setUpdating(false);
    }
  }

  return (
    <>
    <button
      type="button"
      onClick={() => setOpen(true)}
      disabled={updating || Boolean(flagKey.startsWith("killswitch.instagram") || flagKey.startsWith("killswitch.automation"))}
      className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition-all ${
        enabled
          ? "bg-[#277a67] text-white shadow-sm hover:bg-[#206857]"
          : "bg-[#2e2638] text-[#9e93a4] hover:bg-[#3d334a]"
      } disabled:opacity-50`}
    >
      {updating ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
      ) : enabled ? (
        <Unlock className="h-3.5 w-3.5" />
      ) : (
        <Lock className="h-3.5 w-3.5" />
      )}
      {enabled ? "Enabled" : "Disabled"}
    </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby={`flag-${flagKey}-title`}>
          <div className="w-full max-w-md rounded-xl border border-[#3a3042] bg-[#1d1824] p-5 text-white shadow-2xl">
            <h2 id={`flag-${flagKey}-title`} className="text-base font-bold">{enabled ? "Disable" : "Enable"} {flagKey}</h2>
            {isKillswitch ? <p className="mt-1 text-xs text-[#ffb6a5]">This is an operational kill switch. Record the incident or change request reason.</p> : null}
            {error ? <div role="alert" className="mt-3 rounded-lg bg-[#a62639]/20 p-3 text-xs text-[#ff8f85]">{error}</div> : null}
            <label className="mt-4 block text-xs font-semibold text-[#c4b8cb]">Reason<textarea required minLength={5} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#3a3042] bg-[#16121c] p-3 text-sm text-white outline-none focus:border-[#f36b3f]" /></label>
            <div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-[#3a3042] px-3 py-2 text-xs font-bold text-[#c4b8cb]">Cancel</button><button type="button" onClick={() => void handleToggle()} disabled={updating || reason.trim().length < 5} className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{updating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}Confirm change</button></div>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Re-authenticates an administrator before high-risk permission use. */
export function AdminStepUpButton() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setSuccess(false);
    try {
      const response = await fetch("/api/admin/step-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        const message = body?.error?.message || body?.error || "Step-up verification failed.";
        throw new Error(message);
      }
      setSuccess(true);
      setPassword("");
      setTimeout(() => window.location.reload(), 500);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Step-up verification failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-[#e0d1f4] transition-colors hover:bg-white/10">
        <ShieldCheck className="h-4 w-4" />Re-verify privileged access
      </button>
      {open ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="admin-step-up-title">
          <form onSubmit={verify} className="w-full max-w-md space-y-4 rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 text-[#211b29] shadow-2xl">
            <div><h2 id="admin-step-up-title" className="text-lg font-bold">Verify privileged access</h2><p className="mt-1 text-xs text-[#77707a]">Enter your administrator password. Verification lasts 15 minutes.</p></div>
            {error ? <div role="alert" className="rounded-lg bg-red-50 p-3 text-xs text-red-800">{error}</div> : null}
            {success ? <div role="status" className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-800">Verified. Refreshing the console…</div> : null}
            <label className="block text-xs font-semibold">Password<input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#f36b3f]" /></label>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-[#ded5ca] px-4 py-2 text-xs font-bold">Cancel</button><button disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}Verify</button></div>
          </form>
        </div>
      ) : null}
    </>
  );
}

export function WorkspaceInstadmPauseControl({
  workspaceId,
  paused = false,
  canManage = true,
}: {
  workspaceId: string;
  paused?: boolean;
  canManage?: boolean;
}) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const [isPaused, setIsPaused] = useState(paused);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function togglePause() {
    const nextPaused = !isPaused;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/admin/workspaces/${workspaceId}/instadm`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: nextPaused, reason: reason.trim() }),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(payload?.error?.message || "Could not update InstaDM workspace state.");
      }
      setIsPaused(nextPaused);
      setReason("");
      setOpen(false);
      setFeedback("Saved and audited");
      router.refresh();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "Could not update InstaDM workspace state.");
    } finally {
      setBusy(false);
      setTimeout(() => setFeedback(null), 6000);
    }
  }

  return (
    <div className="mt-2 flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${isPaused ? "bg-amber-100 text-amber-800" : "bg-[#f0eafa] text-[#655574]"}`}>
          InstaDM {isPaused ? "Paused" : "Active"}
        </span>
        {canManage ? (
          <button
            type="button"
            disabled={!hydrated}
            onClick={() => setOpen(true)}
            className="rounded-lg border border-[#ded5ca] bg-white px-2 py-1 text-[10px] font-bold text-[#211b29]"
          >
            {isPaused ? "Resume DM" : "Pause DM"}
          </button>
        ) : null}
      </div>
      {feedback ? <p role="status" className="text-[10px] text-[#6b626d]">{feedback}</p> : null}
      {open && canManage ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby={`workspace-${workspaceId}-instadm-title`}>
          <div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl text-left">
            <h2 id={`workspace-${workspaceId}-instadm-title`} className="text-base font-bold">
              {isPaused ? "Resume InstaDM automation" : "Pause InstaDM automation"}
            </h2>
            <p className="mt-1 text-xs text-[#77707a]">
              Pausing InstaDM isolates automation for this workspace without affecting its BioLink website.
            </p>
            <label className="mt-4 block text-xs font-semibold">
              Reason
              <textarea
                required
                minLength={5}
                maxLength={500}
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || reason.trim().length < 5}
                onClick={() => void togglePause()}
                className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                Confirm
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
