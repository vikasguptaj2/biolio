"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw, X } from "lucide-react";

interface Payment {
  id: string; workspace_id: string; subscription_id: string | null; provider: string;
  provider_payment_id: string; provider_order_id: string | null; currency: string;
  amount_minor: number; refunded_amount_minor: number; status: string; created_at: string;
}
interface Subscription {
  id: string; workspace_id: string; plan_id: string; module: string; status: string;
  billing_interval: string; currency: string; base_amount_minor: number;
  discount_amount_minor: number; final_amount_minor: number; current_period_start: string | null;
  current_period_end: string | null; cancel_at_period_end: boolean; created_at: string;
}
interface Refund {
  id: string; payment_id: string; workspace_id: string | null; provider: string;
  provider_refund_id: string | null; amount_minor: number; reason: string;
  status: string; created_at: string; confirmed_at: string | null;
  idempotency_key?: string; initiated_by?: string | null;
}
interface BillingData { payments: Payment[]; subscriptions: Subscription[]; refunds: Refund[] }

async function fetchBillingData(): Promise<BillingData> {
  const response = await fetch("/api/admin/billing", { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(payload.payments) || !Array.isArray(payload.subscriptions) || !Array.isArray(payload.refunds)) {
    throw new Error(payload?.error?.message || "Billing data could not be loaded.");
  }
  return { payments: payload.payments as Payment[], subscriptions: payload.subscriptions as Subscription[], refunds: payload.refunds as Refund[] };
}

function money(minor: number, currency: string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(minor / 100);
}

export function AdminBillingDashboard({ canRefund, actorId }: { canRefund: boolean; actorId: string }) {
  const router = useRouter();
  const [data, setData] = useState<BillingData>({ payments: [], subscriptions: [], refunds: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Payment | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [retrySameRequest, setRetrySameRequest] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setData(await fetchBillingData());
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Billing data could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchBillingData().then((next) => {
      if (cancelled) return;
      setLoadError(null);
      setData(next);
    }).catch((error: unknown) => {
      if (!cancelled) setLoadError(error instanceof Error ? error.message : "Billing data could not be loaded.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);
  const refundsByPayment = useMemo(() => {
    const map = new Map<string, Refund[]>();
    for (const refund of data.refunds) map.set(refund.payment_id, [...(map.get(refund.payment_id) || []), refund]);
    return map;
  }, [data.refunds]);

  function openRefund(payment: Payment) {
    const reserved = (refundsByPayment.get(payment.id) || []).filter((refund) => refund.status === "confirmed" || refund.status === "provider_pending").reduce((sum, refund) => sum + refund.amount_minor, 0);
    const remaining = Math.max(0, payment.amount_minor - reserved);
    setSelected(payment);
    setAmount(String(remaining));
    setReason("");
    setIdempotencyKey(crypto.randomUUID().replaceAll("-", ""));
    setRetrySameRequest(false);
    setFeedback(null);
  }

  function retryRefund(refund: Refund, payment: Payment) {
    if (!refund.idempotency_key) return;
    setSelected(payment);
    setAmount(String(refund.amount_minor));
    setReason(refund.reason);
    setIdempotencyKey(refund.idempotency_key);
    setRetrySameRequest(true);
    setFeedback("Retrying the same reserved refund with the original amount, reason, and provider key.");
  }

  async function submitRefund(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch("/api/admin/billing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentId: selected.id, amountMinor: Number(amount), idempotencyKey, reason: reason.trim() }),
      });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 202 && payload.retryWithSameKey === true) {
        setRetrySameRequest(true);
        setFeedback(payload.message || "Provider status is uncertain. Retry the unchanged request with the same key.");
        return;
      }
      if (!response.ok) {
        setRetrySameRequest(false);
        setFeedback(payload?.error?.message || "Refund could not be submitted. Review the payment and begin a new attempt if needed.");
        return;
      }
      setSelected(null);
      setFeedback(payload.status === "confirmed" ? "This refund was already confirmed." : "Refund request accepted; confirmation will follow the provider webhook.");
      await load();
      router.refresh();
    } catch (error) {
      setRetrySameRequest(true);
      setFeedback(`${error instanceof Error ? error.message : "Refund request failed."} If the connection dropped, retry this exact request with the same idempotency key.`);
    } finally {
      setBusy(false);
    }
  }

  return <div className="space-y-6">
    <div className="flex justify-end"><button type="button" onClick={() => { setLoading(true); setLoadError(null); void load(); }} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-[#ded5ca] bg-[#fffdf8] px-3 py-2 text-xs font-bold text-[#514754] disabled:opacity-50"><RotateCcw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />Refresh ledger</button></div>
    {loadError ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-800">{loadError}</div> : null}
    {feedback && !selected ? <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-xs text-blue-900">{feedback}</div> : null}

    <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="text-xs font-bold text-[#211b29]">Payment ledger</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">Most recent 100 records. Amounts use the currency subunit stored in the ledger.</p></div>
      <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-xs"><thead><tr className="bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Payment</th><th className="px-4 py-3">Workspace / plan</th><th className="px-4 py-3">Captured</th><th className="px-4 py-3">Refunded</th><th className="px-4 py-3">State</th><th className="px-4 py-3 text-right">Action</th></tr></thead><tbody className="divide-y divide-[#eee8e0]">
        {loading ? <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading ledger…</td></tr> : data.payments.length ? data.payments.map((payment) => {
          const reserved = (refundsByPayment.get(payment.id) || []).filter((refund) => refund.status === "confirmed" || refund.status === "provider_pending").reduce((sum, refund) => sum + refund.amount_minor, 0);
          const remaining = payment.amount_minor - reserved;
          const canIssue = canRefund && payment.provider === "razorpay" && ["captured", "partially_refunded"].includes(payment.status) && remaining > 0;
          return <tr key={payment.id} className="hover:bg-[#fff8f2]"><td className="px-4 py-3"><div className="font-mono font-bold text-[#211b29]">{payment.provider_payment_id}</div><div className="mt-1 font-mono text-[9px] text-[#aaa0ad]">{payment.id}</div><div className="mt-1 text-[10px] text-[#7c727e]">{new Date(payment.created_at).toLocaleString()}</div></td><td className="px-4 py-3"><div className="font-mono text-[9px] text-[#514754]">{payment.workspace_id}</div><div className="mt-1 font-mono text-[9px] text-[#7c727e]">{payment.subscription_id || "No subscription"}</div></td><td className="px-4 py-3 font-semibold text-[#211b29]">{money(payment.amount_minor, payment.currency)}</td><td className="px-4 py-3 text-[#514754]">{money(payment.refunded_amount_minor, payment.currency)}<div className="mt-1 text-[9px] text-[#7c727e]">Reserved: {money(reserved, payment.currency)}</div></td><td className="px-4 py-3"><span className="rounded-full bg-[#f0eafa] px-2 py-1 text-[9px] font-bold uppercase text-[#655574]">{payment.status}</span><div className="mt-1 text-[9px] uppercase text-[#7c727e]">{payment.provider}</div></td><td className="px-4 py-3 text-right">{canIssue ? <button type="button" onClick={() => openRefund(payment)} className="rounded-lg bg-[#211b29] px-3 py-2 text-[10px] font-bold text-white">Refund {money(remaining, payment.currency)}</button> : canRefund && payment.provider !== "razorpay" ? <span className="text-[10px] text-[#7c727e]">Provider unsupported</span> : null}</td></tr>;
        }) : <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">No payments are recorded.</td></tr>}
      </tbody></table></div>
    </section>

    <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="text-xs font-bold text-[#211b29]">Subscriptions</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">Most recent 100 subscription and prepaid term records.</p></div>
      <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-xs"><thead><tr className="bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Plan</th><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Term</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">State</th><th className="px-4 py-3">Period end</th></tr></thead><tbody className="divide-y divide-[#eee8e0]">{loading ? <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">Loading…</td></tr> : data.subscriptions.length ? data.subscriptions.map((subscription) => <tr key={subscription.id}><td className="px-4 py-3"><div className="font-bold text-[#211b29]">{subscription.plan_id}</div><div className="mt-1 text-[9px] uppercase text-[#7c727e]">{subscription.module}</div></td><td className="px-4 py-3 font-mono text-[9px] text-[#514754]">{subscription.workspace_id}</td><td className="px-4 py-3 text-[#514754]">{subscription.billing_interval}</td><td className="px-4 py-3 font-semibold text-[#211b29]">{money(subscription.final_amount_minor, subscription.currency)}</td><td className="px-4 py-3"><span className="rounded-full bg-[#f0eafa] px-2 py-1 text-[9px] font-bold uppercase text-[#655574]">{subscription.status}</span>{subscription.cancel_at_period_end ? <div className="mt-1 text-[9px] text-amber-800">Cancellation scheduled</div> : null}</td><td className="px-4 py-3 text-[#7c727e]">{subscription.current_period_end ? new Date(subscription.current_period_end).toLocaleDateString() : "—"}</td></tr>) : <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">No subscriptions are recorded.</td></tr>}</tbody></table></div>
    </section>

    <section className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
      <div className="border-b border-[#e5dcd1] px-4 py-3"><h2 className="text-xs font-bold text-[#211b29]">Refund events</h2><p className="mt-0.5 text-[10px] text-[#7c727e]">Provider confirmation changes the state; a submitted request is not shown as a completed refund.</p></div>
      <div className="overflow-x-auto"><table className="w-full border-collapse text-left text-xs"><thead><tr className="bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Refund</th><th className="px-4 py-3">Payment</th><th className="px-4 py-3">Amount</th><th className="px-4 py-3">Reason</th><th className="px-4 py-3">Status</th><th className="px-4 py-3 text-right">Recovery</th></tr></thead><tbody className="divide-y divide-[#eee8e0]">{loading ? <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">Loading…</td></tr> : data.refunds.length ? data.refunds.map((refund) => { const payment = data.payments.find((item) => item.id === refund.payment_id); const canRetry = canRefund && refund.status === "provider_pending" && !refund.provider_refund_id && refund.initiated_by === actorId && Boolean(refund.idempotency_key) && payment; return <tr key={refund.id}><td className="px-4 py-3"><div className="font-mono text-[10px] text-[#211b29]">{refund.provider_refund_id || refund.id}</div><div className="mt-1 text-[9px] text-[#7c727e]">{new Date(refund.created_at).toLocaleString()}</div></td><td className="px-4 py-3 font-mono text-[9px] text-[#514754]">{payment?.provider_payment_id || refund.payment_id}</td><td className="px-4 py-3 font-semibold text-[#211b29]">{money(refund.amount_minor, payment?.currency || "INR")}</td><td className="max-w-xs px-4 py-3 text-[#514754]">{refund.reason}</td><td className="px-4 py-3"><span className="rounded-full bg-[#f0eafa] px-2 py-1 text-[9px] font-bold uppercase text-[#655574]">{refund.status}</span></td><td className="px-4 py-3 text-right">{canRetry && payment ? <button type="button" onClick={() => retryRefund(refund, payment)} className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[10px] font-bold text-amber-900">Retry same request</button> : null}</td></tr>; }) : <tr><td colSpan={6} className="px-4 py-8 text-center text-[#7c727e]">No refund events are recorded.</td></tr>}</tbody></table></div>
    </section>

    {selected ? <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="refund-title"><div className="w-full max-w-lg rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-[#211b29] shadow-2xl"><div className="flex items-start justify-between gap-4"><div><h2 id="refund-title" className="text-base font-bold">Create Razorpay refund</h2><p className="mt-1 font-mono text-[10px] text-[#7c727e]">{selected.provider_payment_id}</p></div><button type="button" aria-label="Close" onClick={() => setSelected(null)} className="rounded-lg p-1 text-[#7c727e] hover:bg-[#f4efe7]"><X className="h-4 w-4" /></button></div>
      <p className="mt-3 text-xs text-[#77707a]">The refund is reserved first, submitted to Razorpay with an idempotency key, then marked confirmed only from the provider event.</p>
      {feedback ? <div role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">{feedback}</div> : null}
      <form onSubmit={(event) => void submitRefund(event)} className="mt-4 space-y-3"><label className="block text-xs font-semibold">Amount in paise<input required type="number" min="1" max={selected.amount_minor} step="1" value={amount} disabled={retrySameRequest || busy} onChange={(event) => setAmount(event.target.value)} className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#f36b3f] disabled:bg-[#f4efe7]" /><span className="mt-1 block text-[10px] font-normal text-[#7c727e]">Available now: {money(Math.max(0, selected.amount_minor - (refundsByPayment.get(selected.id) || []).filter((refund) => refund.status === "confirmed" || refund.status === "provider_pending").reduce((sum, refund) => sum + refund.amount_minor, 0)), selected.currency)}. Amount is entered in minor units to preserve exact paise.</span></label>
        <label className="block text-xs font-semibold">Reason<textarea required minLength={5} maxLength={500} rows={3} disabled={retrySameRequest || busy} value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 w-full rounded-lg border border-[#ded5ca] bg-white p-3 text-sm font-normal outline-none focus:border-[#f36b3f] disabled:bg-[#f4efe7]" /></label>
        <div className="rounded-lg bg-[#f4efe7] p-3 text-[10px] text-[#655d68]">Request key: <code className="font-mono">{idempotencyKey}</code>. Keep this key unchanged for any retry of this refund.</div>
        <div className="flex justify-end gap-2"><button type="button" onClick={() => setSelected(null)} className="rounded-lg border border-[#ded5ca] px-3 py-2 text-xs font-bold">Close</button><button type="submit" disabled={busy || !idempotencyKey || reason.trim().length < 5 || !Number.isSafeInteger(Number(amount)) || Number(amount) < 1} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-3 py-2 text-xs font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}{retrySameRequest ? "Retry same request" : "Submit refund request"}</button></div>
      </form></div></div> : null}
  </div>;
}
