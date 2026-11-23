"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export function PromotionStatusButton({ promotionId, isActive }: { promotionId: string; isActive: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function updateStatus() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/promotions", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ promotionId, isActive: !isActive, reason: reason.trim() }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error?.message || "Promotion update failed.");
      setOpen(false);
      setReason("");
      router.refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "Promotion update failed.";
      setError(message.includes("privileged") ? `${message} Verify step-up in the admin sidebar.` : message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <button type="button" onClick={() => setOpen(true)} className={`rounded-lg px-3 py-1.5 text-[10px] font-bold ${isActive ? "border border-red-200 bg-red-50 text-red-800" : "border border-emerald-200 bg-emerald-50 text-emerald-800"}`}>{isActive ? "Disable" : "Enable"}</button>
    {open ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby={`promotion-${promotionId}-title`}><div className="w-full max-w-md rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl"><h2 id={`promotion-${promotionId}-title`} className="text-base font-bold">{isActive ? "Disable promotion" : "Enable promotion"}</h2><p className="mt-1 text-xs text-[#77707a]">This updates the promotion and its coupon codes atomically and writes an audit entry.</p>{error ? <div role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-800">{error}</div> : null}<label className="mt-4 block text-xs font-semibold">Reason<textarea required minLength={5} maxLength={500} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f]" /></label><div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold">Cancel</button><button type="button" disabled={busy || reason.trim().length < 5} onClick={() => void updateStatus()} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}Confirm</button></div></div></div> : null}
  </>;
}
