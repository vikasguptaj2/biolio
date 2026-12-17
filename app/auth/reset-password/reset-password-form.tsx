"use client";

import { useState } from "react";
import Link from "next/link";
import { validatePasswordPolicy } from "@/lib/password-policy";
import { PasswordField } from "@/components/auth/password-field";
import { PasswordRequirements } from "@/components/auth/password-requirements";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import {
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  ArrowRight,
  Settings,
} from "lucide-react";

export type ResetPasswordMode =
  | "ready"
  | "expired"
  | "signed_in_needs_settings"
  | "suspended"
  | "unavailable";

export function ResetPasswordForm({
  mode,
  email,
}: {
  mode: ResetPasswordMode;
  email?: string | null;
}) {
  const hydrated = useIsHydrated();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [revokeWarning, setRevokeWarning] = useState<string | null>(null);

  async function handlePasswordUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setRevokeWarning(null);

    const policy = validatePasswordPolicy(password, { email });
    if (!policy.valid) {
      setError(policy.message || "Choose a stronger password.");
      return;
    }

    if (password !== confirmPassword) {
      setError("Passwords do not match. Please re-enter.");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/auth/password/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, confirmPassword }),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        setError(data?.error?.message || "Failed to update your password.");
        setLoading(false);
        return;
      }

      setSuccess(true);
      const nextWarning =
        typeof data?.warning === "string"
          ? data.warning
          : data?.otherSessionsRevoked === false
            ? "Your password was updated, but signing out your other browser sessions could not be confirmed. Visit Account Settings to sign out other devices."
            : null;
      setRevokeWarning(nextWarning);
      setLoading(false);
      const nextUrl =
        typeof data?.redirectTo === "string"
          ? data.redirectTo
          : "/auth/continue?next=%2Fdashboard";
      setTimeout(() => {
        window.location.replace(nextUrl);
      }, nextWarning ? 3500 : 1500);
    } catch {
      setError("Failed to contact password recovery service. Please try again.");
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-center py-12 px-6 sm:px-12 bg-[#f4efe7] text-[#211b29]">
      <div className="sm:mx-auto sm:w-full sm:max-w-md text-center mb-8">
        <Link href="/" className="inline-flex items-center gap-2 group mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#f36b3f] text-white font-display font-extrabold text-xl shadow-md">
            B
          </div>
          <span className="font-display font-extrabold text-2xl tracking-tighter text-[#211b29]">
            Biolio<span className="text-[#f36b3f]">.</span>
          </span>
        </Link>
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-[#211b29]">
          Set a new password
        </h1>
        <p className="mt-2 text-xs text-[#7c727e]">
          Choose a strong password for your Biolio creator account.
        </p>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="rounded-3xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-xl space-y-6">
          {error && (
            <div role="alert" className="rounded-xl bg-[#fce8df] border border-[#f5c2c7] p-3.5 text-xs text-[#842029] flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {success ? (
            <div role="status" className="rounded-2xl border border-[#badbcc] bg-[#d1e7dd] p-5 text-xs text-[#0f5132] space-y-3">
              <div className="flex items-center gap-2 font-bold text-sm">
                <CheckCircle2 className="h-5 w-5 text-[#0f5132]" aria-hidden="true" />
                Password updated successfully
              </div>
              <p className="leading-relaxed">
                {revokeWarning
                  ? "Your password has been updated. Redirecting you to Biolio..."
                  : "Your password has been changed and your other browser sessions have been signed out. Redirecting you to Biolio..."}
              </p>
              {revokeWarning && (
                <div role="alert" className="rounded-xl border border-[#ffecb5] bg-[#fff3cd] p-3 text-xs text-[#664d03]">
                  {revokeWarning}
                </div>
              )}
              <div className="pt-2">
                <Link
                  href="/auth/continue?next=%2Fdashboard"
                  className="inline-flex items-center gap-1.5 font-bold text-[#0f5132] underline"
                >
                  Continue to dashboard &rarr;
                </Link>
              </div>
            </div>
          ) : mode === "unavailable" ? (
            <div className="space-y-4">
              <div role="alert" className="rounded-2xl border border-[#e5dcd1] bg-[#fbf8f2] p-4 text-xs text-[#4b4351] space-y-2">
                <div className="flex items-center gap-2 font-bold text-sm text-[#211b29]">
                  <AlertCircle className="h-5 w-5 text-[#f36b3f]" aria-hidden="true" />
                  Recovery temporarily unavailable
                </div>
                <p className="leading-relaxed">
                  We couldn&apos;t verify your recovery session right now. Please try again in a moment.
                </p>
              </div>
              <Link
                href="/auth/reset-password"
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#211b29] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#3a3040] transition-all"
              >
                Try again
              </Link>
            </div>
          ) : mode === "suspended" ? (
            <div className="space-y-4">
              <div role="alert" className="rounded-2xl border border-[#f5c2c7] bg-[#f8d7da] p-4 text-xs text-[#842029] space-y-2">
                <div className="flex items-center gap-2 font-bold text-sm">
                  <AlertCircle className="h-5 w-5" aria-hidden="true" />
                  Account inactive
                </div>
                <p className="leading-relaxed">
                  Password recovery is unavailable because this creator account is suspended or closed. Contact support@biolio.site for assistance.
                </p>
              </div>
              <Link
                href="/dashboard"
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#211b29] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#3a3040] transition-all"
              >
                View account status
              </Link>
            </div>
          ) : mode === "signed_in_needs_settings" ? (
            <div className="space-y-4">
              <div role="alert" className="rounded-2xl border border-[#e5dcd1] bg-[#fbf8f2] p-4 text-xs text-[#4b4351] space-y-2">
                <div className="flex items-center gap-2 font-bold text-sm text-[#211b29]">
                  <Settings className="h-4 w-4 text-[#f36b3f]" aria-hidden="true" />
                  Use Account Settings while signed in
                </div>
                <p className="leading-relaxed">
                  Password reset requires opening the one-time link from a reset email. To update your password while already signed in, verify your current password inside Account Settings.
                </p>
              </div>
              <div className="flex flex-col gap-2">
                <Link
                  href="/dashboard/settings#password-security"
                  className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#211b29] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#3a3040] transition-all"
                >
                  Open Account Settings
                </Link>
                <Link
                  href="/forgot-password"
                  className="text-center text-xs font-bold text-[#7c727e] hover:text-[#211b29] py-1.5"
                >
                  Send a password reset link instead
                </Link>
              </div>
            </div>
          ) : mode === "expired" ? (
            <div className="space-y-4">
              <div role="alert" className="rounded-2xl border border-[#f5c2c7] bg-[#f8d7da] p-4 text-xs text-[#842029] space-y-2">
                <div className="flex items-center gap-2 font-bold text-sm">
                  <AlertCircle className="h-5 w-5" aria-hidden="true" />
                  Expired or invalid reset session
                </div>
                <p className="leading-relaxed">
                  This password reset link is invalid, has expired, or was opened in a different browser. Request a fresh link to continue.
                </p>
              </div>
              <Link
                href="/forgot-password"
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#211b29] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#3a3040] transition-all"
              >
                Request New Password Link
              </Link>
            </div>
          ) : (
            <form method="post" onSubmit={handlePasswordUpdate} className="space-y-4">
              <div>
                <PasswordField
                  id="reset-new-password"
                  name="password"
                  label="New Password"
                  value={password}
                  onChange={setPassword}
                  autoComplete="new-password"
                  minLength={8}
                  describedBy="reset-password-rules"
                  disabled={loading}
                />
                <PasswordRequirements id="reset-password-rules" password={password} email={email} />
              </div>

              <PasswordField
                id="reset-confirm-password"
                name="confirmPassword"
                label="Confirm New Password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
                minLength={8}
                disabled={loading}
              />

              <button
                type="submit"
                disabled={!hydrated || loading}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f36b3f] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#e25c30] disabled:opacity-50 transition-all cursor-pointer"
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Updating Password...</span>
                  </>
                ) : (
                  <>
                    <span>Save New Password</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </>
                )}
              </button>

              <div className="pt-4 border-t border-[#e5dcd1] flex items-center justify-between text-xs text-[#7c727e]">
                <Link
                  href="/signin"
                  className="font-bold text-[#211b29] hover:text-[#f36b3f]"
                >
                  Cancel &amp; Sign In
                </Link>
                <span className="inline-flex items-center gap-1 text-[11px]">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#277a67]" aria-hidden="true" />
                  Revokes other sessions
                </span>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
