"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Copy, Loader2, ShieldCheck } from "lucide-react";

interface EnrollmentData {
  secret: string;
  otpauthUrl: string;
}

export function AdminMfaEnrollment({ email, enrolled }: { email: string; enrolled: boolean }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [enrollment, setEnrollment] = useState<EnrollmentData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function startEnrollment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/mfa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error || "Authenticator setup failed.");
      setEnrollment(body as EnrollmentData);
      setPassword("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Authenticator setup failed.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body?.error || "That authenticator code could not be verified.");
      router.replace("/admin");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Authenticator verification failed.");
    } finally {
      setBusy(false);
    }
  }

  async function copySecret() {
    if (!enrollment) return;
    await navigator.clipboard.writeText(enrollment.secret);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <section className="space-y-5 rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-6 shadow-[0_8px_28px_rgba(33,27,41,0.04)]">
      {enrolled ? (
        <div className="flex items-start gap-3"><CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-700" /><div><h2 className="text-base font-bold text-[#211b29]">Authenticator enrolled</h2><p className="mt-1 text-sm text-[#6b626d]">{email} must provide a current authenticator code when signing in and when re-verifying privileged actions.</p></div></div>
      ) : !enrollment ? (
        <form onSubmit={startEnrollment} className="space-y-4">
          <div className="flex items-start gap-3"><ShieldCheck className="mt-0.5 h-5 w-5 text-[#f36b3f]" /><div><h2 className="text-base font-bold text-[#211b29]">Set up an authenticator app</h2><p className="mt-1 text-sm text-[#6b626d]">Re-enter your admin password to generate a one-time setup key, then add it to your authenticator app.</p></div></div>
          <label className="block text-xs font-semibold text-[#514754]">Admin password<input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#f36b3f]" /></label>
          <button disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}Start setup</button>
        </form>
      ) : (
        <div className="space-y-4">
          <div><h2 className="text-base font-bold text-[#211b29]">Add Biolio Admin to your authenticator</h2><p className="mt-1 text-sm text-[#6b626d]">Enter this setup key in an authenticator app for <strong>{email}</strong>. The key is shown once; store it securely until verification.</p></div>
          <div className="flex flex-col gap-3 rounded-lg bg-[#f4efe7] p-4 sm:flex-row sm:items-center sm:justify-between"><code className="break-all font-mono text-sm font-bold tracking-wider text-[#211b29]">{enrollment.secret}</code><button type="button" onClick={() => void copySecret()} className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#ded5ca] bg-white px-3 py-2 text-xs font-bold text-[#514754]"><Copy className="h-3.5 w-3.5" />{copied ? "Copied" : "Copy key"}</button></div>
          <details className="text-xs text-[#6b626d]"><summary className="cursor-pointer font-semibold">Manual setup details</summary><code className="mt-2 block break-all rounded-md bg-[#f4efe7] p-3">{enrollment.otpauthUrl}</code></details>
          <form onSubmit={verify} className="grid gap-3 sm:grid-cols-[1fr_auto]">
            <label className="text-xs font-semibold text-[#514754]">Current 6-digit code<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,8}" maxLength={8} value={code} onChange={(event) => setCode(event.target.value)} className="mt-1.5 w-full rounded-lg border border-[#ded5ca] bg-white px-3 py-2.5 text-center font-mono tracking-[0.3em] outline-none focus:border-[#f36b3f]" placeholder="000000" /></label>
            <button disabled={busy} className="self-end inline-flex items-center justify-center gap-2 rounded-lg bg-[#211b29] px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}Verify</button>
          </form>
        </div>
      )}
      {error ? <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div> : null}
    </section>
  );
}
