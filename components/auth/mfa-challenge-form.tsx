"use client";

import { useState } from "react";
import { AlertCircle, KeyRound, Loader2, LogOut, ShieldCheck } from "lucide-react";
import { continuationPath } from "@/lib/creator-auth-flow";
import { sanitizeNextPath } from "@/lib/creator-navigation";

interface MfaChallengeFormProps {
  email: string;
  hasPasswordLogin: boolean;
  nextPath: string;
}

export function MfaChallengeForm({
  email,
  hasPasswordLogin,
  nextPath,
}: MfaChallengeFormProps) {
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const safeNext = sanitizeNextPath(nextPath);

  async function handleTotpSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/creator/security/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Invalid verification code.");
        setBusy(false);
        return;
      }
      window.location.replace(continuationPath(safeNext));
    } catch {
      setError("Could not verify authenticator code. Please try again.");
      setBusy(false);
    }
  }

  async function handleRecoverySubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/creator/security/mfa/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recoveryCode: recoveryCode.trim(),
          currentPassword: hasPasswordLogin ? currentPassword : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Backup recovery code could not be verified.");
        setBusy(false);
        return;
      }
      window.location.replace(json.nextPath || "/dashboard/settings?mfa_reset=1");
    } catch {
      setError("Could not process backup recovery code.");
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-center bg-[#f4efe7] px-6 py-12 text-[#211b29]">
      <div className="mx-auto w-full max-w-md rounded-3xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-xl space-y-6">
        <div className="text-center space-y-2">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#f36b3f]/15 text-[#d44d22]">
            {mode === "totp" ? (
              <ShieldCheck className="h-6 w-6" aria-hidden="true" />
            ) : (
              <KeyRound className="h-6 w-6" aria-hidden="true" />
            )}
          </div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight">
            {mode === "totp"
              ? "Two-factor verification"
              : "Recover authenticator access"}
          </h1>
          <p className="text-xs text-[#6b606e]">
            Signed in as <strong className="text-[#211b29]">{email}</strong>
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-[#f5c2c7] bg-[#f8d7da] p-3.5 text-xs text-[#842029]"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {mode === "totp" ? (
          <form onSubmit={handleTotpSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="mfa-challenge-code"
                className="block text-xs font-bold text-[#211b29] mb-1.5"
              >
                6-digit authenticator code
              </label>
              <input
                id="mfa-challenge-code"
                name="code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoFocus
                autoComplete="one-time-code"
                placeholder="123456"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                disabled={busy}
                className="w-full rounded-xl border border-[#e5dcd1] bg-[#f4efe7] px-4 py-3 text-center font-mono text-lg tracking-[0.35em] text-[#211b29] focus:border-[#f36b3f] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={busy || totpCode.length !== 6}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f36b3f] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#e25c30] disabled:opacity-50 cursor-pointer"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Verifying...</span>
                </>
              ) : (
                <span>Verify &amp; continue</span>
              )}
            </button>
          </form>
        ) : (
          <form onSubmit={handleRecoverySubmit} className="space-y-4">
            <div>
              <label
                htmlFor="mfa-recovery-code"
                className="block text-xs font-bold text-[#211b29] mb-1.5"
              >
                Single-use backup recovery code
              </label>
              <input
                id="mfa-recovery-code"
                name="recoveryCode"
                type="text"
                required
                placeholder="abcde-12345"
                value={recoveryCode}
                onChange={(e) => setRecoveryCode(e.target.value)}
                disabled={busy}
                className="w-full rounded-xl border border-[#e5dcd1] bg-[#f4efe7] px-4 py-2.5 font-mono text-sm text-[#211b29] focus:border-[#f36b3f] focus:outline-none"
              />
            </div>

            {hasPasswordLogin ? (
              <div>
                <label
                  htmlFor="mfa-recovery-password"
                  className="block text-xs font-bold text-[#211b29] mb-1.5"
                >
                  Confirm account password
                </label>
                <input
                  id="mfa-recovery-password"
                  name="currentPassword"
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  disabled={busy}
                  className="w-full rounded-xl border border-[#e5dcd1] bg-[#f4efe7] px-4 py-2.5 text-sm text-[#211b29] focus:border-[#f36b3f] focus:outline-none"
                />
              </div>
            ) : (
              <p className="rounded-xl border border-[#e5dcd1] bg-[#fbf8f2] p-3 text-[11px] text-[#6b606e]">
                Using a recovery code resets your authenticator factor and requires a recent Google sign-in within the last 10 minutes.
              </p>
            )}

            <button
              type="submit"
              disabled={busy || recoveryCode.trim().length < 8}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#211b29] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
            >
              {busy ? "Resetting 2FA..." : "Verify recovery code & reset 2FA"}
            </button>
          </form>
        )}

        <div className="pt-3 border-t border-[#e5dcd1] flex items-center justify-between gap-2 text-xs">
          <button
            type="button"
            onClick={() => {
              setMode(mode === "totp" ? "recovery" : "totp");
              setError(null);
            }}
            className="font-bold text-[#d44d22] hover:underline cursor-pointer"
          >
            {mode === "totp"
              ? "Lost authenticator? Use backup code"
              : "Back to authenticator code"}
          </button>

          <form action="/auth/signout" method="post">
            <button
              type="submit"
              className="inline-flex items-center gap-1 font-semibold text-[#6b606e] hover:text-[#211b29] cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              Sign out
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
