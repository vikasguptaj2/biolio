"use client";

import { useEffect, useState } from "react";

type Receipt = {id:string;receipt_number:string|null;payment_id:string;date:string;currency:string;amount_minor:number;refunded_amount_minor:number;status:string};
const amount = (value:number,currency:string) => new Intl.NumberFormat("en-IN",{style:"currency",currency}).format(value/100);

export default function PaymentHistory() {
  const [receipts,setReceipts] = useState<Receipt[]|null>(null);
  const [error,setError] = useState("");
  const [attempt,setAttempt] = useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    fetch("/api/billing/invoices",{signal:controller.signal,cache:"no-store"}).then(async response=>{
      const body=await response.json();
      if(!response.ok || !Array.isArray(body.payments)) throw Error(body.error?.message || "Could not load payment history.");
      setReceipts(body.payments);
    }).catch(err=>{if(!controller.signal.aborted) setError(err.message);});
    return ()=>controller.abort();
  },[attempt]);
  return <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 lg:p-10"><h1 className="font-editorial text-4xl">Payment history</h1>
    <p className="mt-3 text-sm">Your creator portfolio is free during the pilot. Previous payments and refunds appear here.</p>
    {error ? <div role="alert" className="mt-6">{error} <button className="underline" onClick={()=>{setError("");setAttempt(n=>n+1);}}>Retry</button></div> :
      !receipts ? <p role="status" className="mt-6">Loading receipts…</p> :
      !receipts.length ? <p className="mt-6 rounded-xl border bg-white p-6">No payments recorded for this workspace.</p> :
      <ul className="mt-6 divide-y rounded-xl border bg-white px-5">{receipts.map(r=><li className="grid gap-2 py-4 sm:grid-cols-2" key={r.id}>
        <div><strong>{r.receipt_number || r.payment_id}</strong><p className="text-sm">{new Date(r.date).toLocaleDateString()} · {r.status.replaceAll("_"," ")}</p></div>
        <div className="sm:text-right">{amount(r.amount_minor,r.currency)}{r.refunded_amount_minor>0 && <p className="text-sm">Refunded {amount(r.refunded_amount_minor,r.currency)}</p>}</div></li>)}</ul>}
  </div>;
}
