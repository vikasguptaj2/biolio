"use client";

import { useState, useSyncExternalStore, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertCircle, CheckCircle2, Mail, Loader2, Sparkles, ShieldCheck } from "lucide-react";
import { sanitizeNextPath } from "@/lib/creator-navigation";
import { continuationPath } from "@/lib/creator-auth-flow";
import { createClient } from "@/lib/supabase/client";
import { PasswordField } from "@/components/auth/password-field";

const emptySubscribe = () => () => {};

const ERROR_MESSAGES: Record<string, string> = {
  auth_link_failed:
    "This sign-in link has expired or was opened in a different browser. Request a new link or sign in with your password.",
  recovery_expired:
    "Your password reset link has expired. Request a new one to continue.",
  oauth_cancelled:
    "Google sign-in was cancelled. You can try again whenever you're ready.",
  oauth_failed:
    "Google authentication could not be completed. Please try again.",
  suspended:
    "This creator account has been suspended by Trust & Safety.",
  unverified:
    "Your email must be confirmed before opening your workspace. Check your inbox or resend the link below.",
};

function mapSignInError(message: string | undefined): string {
  const normalized = (message || "").toLowerCase();
  if (normalized.includes("email not confirmed")) {
    return "Confirm your email address before signing in, or resend your verification link below.";
  }
  if (normalized.includes("invalid login credentials")) {
    return "Incorrect email or password. Try again or reset your password.";
  }
  if (normalized.includes("rate limit") || normalized.includes("too many")) {
    return "Too many sign-in attempts. Please wait a few minutes before trying again.";
  }
  return message || "Unable to complete sign-in. Please try again.";
}

function SignInScreen() {
  const hydrated = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const searchParams = useSearchParams();
  const nextParam =
    searchParams?.get("next") || searchParams?.get("redirectTo") || "/dashboard";
  const errorCode = searchParams?.get("error") || "";
  const accountClosed = searchParams?.get("account") === "closed";

  const [googleLoading, setGoogleLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailLoading, setEmailLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendMessage, setResendMessage] = useState<string | null>(null);
  const [showResendPrompt, setShowResendPrompt] = useState(errorCode === "unverified");

  const [errorMsg, setErrorMsg] = useState<string | null>(
    ERROR_MESSAGES[errorCode] || null
  );

  async function handleGoogleSignIn() {
    setGoogleLoading(true);
    setErrorMsg(null);
    setResendMessage(null);
    try {
      const supabase = createClient();
      const safeNext = sanitizeNextPath(nextParam);

      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(
            safeNext
          )}`,
          queryParams: {
            prompt: "select_account",
          },
        },
      });

      if (error) {
        setErrorMsg(error.message);
        setGoogleLoading(false);
      }
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to start Google sign-in."
      );
      setGoogleLoading(false);
    }
  }

  async function handleEmailSignIn(e: React.FormEvent) {
    e.preventDefault();
    if (emailLoading || googleLoading) return;
    setEmailLoading(true);
    setErrorMsg(null);
    setResendMessage(null);

    try {
      const supabase = createClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (error) {
        if (error.message?.toLowerCase().includes("email not confirmed")) {
          setShowResendPrompt(true);
        }
        setErrorMsg(mapSignInError(error.message));
        setEmailLoading(false);
        return;
      }

      if (data?.user) {
        window.location.replace(continuationPath(sanitizeNextPath(nextParam)));
      } else {
        setEmailLoading(false);
        setErrorMsg("Your sign-in could not be confirmed. Please try again.");
      }
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : "Unable to complete sign-in."
      );
      setEmailLoading(false);
    }
  }

  async function handleResendConfirmation() {
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setErrorMsg("Enter your email address above, then click resend confirmation.");
      return;
    }
    setResendLoading(true);
    setErrorMsg(null);
    setResendMessage(null);
    try {
      const res = await fetch("/api/auth/resend-confirmation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail, next: nextParam }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(data?.error?.message || "Could not resend confirmation email right now.");
      } else {
        setResendMessage(data?.message || "Confirmation email sent if your account awaits verification.");
      }
    } catch {
      setErrorMsg("Could not contact the verification service. Please try again.");
    } finally {
      setResendLoading(false);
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
        <div className="inline-flex items-center gap-1.5 rounded-full bg-[#f36b3f]/15 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-[#d44d22] mb-3">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          Creator Identity
        </div>
        <h1 className="font-display text-3xl font-extrabold tracking-tight text-[#211b29]">
          Sign in to Biolio
        </h1>
        <p className="mt-2 text-xs text-[#7c727e]">
          Manage your portfolio, articles and visitor inquiries.
        </p>
      </div>

      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="rounded-3xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-xl space-y-6">
          {accountClosed && (
            <div role="status" className="rounded-xl border border-[#badbcc] bg-[#e4f1eb] p-3.5 text-xs text-[#277a67] flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>Your Biolio workspace and account have been permanently closed and anonymized.</span>
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="rounded-xl bg-[#fce8df] border border-[#f5c2c7] p-3.5 text-xs text-[#842029] flex items-start gap-2.5">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          {resendMessage && (
            <div role="status" className="rounded-xl border border-[#badbcc] bg-[#e4f1eb] p-3.5 text-xs text-[#277a67] flex items-start gap-2.5">
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{resendMessage}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={googleLoading || emailLoading}
            className="w-full inline-flex items-center justify-center gap-3 rounded-2xl bg-[#211b29] py-3.5 px-5 text-sm font-extrabold text-white shadow-md hover:bg-[#3a3040] disabled:opacity-50 transition-all cursor-pointer"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" aria-hidden="true">
              <path
                fill="#EA4335"
                d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.8-5.5 3.8-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.2.8 3.9 1.5l2.7-2.6C16.9 3 14.7 2 12 2 6.5 2 2 6.5 2 12s4.5 10 10 10c5.8 0 9.6-4.1 9.6-9.8 0-.7-.1-1.2-.2-1.7H12z"
              />
            </svg>
            {googleLoading ? "Redirecting to Google..." : "Continue with Google"}
          </button>

          <div className="relative flex items-center justify-center">
            <div className="border-t border-[#e5dcd1] w-full" />
            <span className="bg-[#fffdf8] px-3 text-[11px] font-bold uppercase tracking-wider text-[#9e93a4]">
              or sign in with email
            </span>
            <div className="border-t border-[#e5dcd1] w-full" />
          </div>

          <form method="post" onSubmit={handleEmailSignIn} className="space-y-4">
            <div>
              <label htmlFor="signin-email" className="block text-xs font-bold uppercase tracking-wider text-[#4b4351] mb-1.5">
                Email Address
              </label>
              <div className="relative flex items-center">
                <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#9e93a4]" aria-hidden="true" />
                <input
                  id="signin-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="creator@example.com"
                  className="w-full rounded-xl border border-[#e5dcd1] bg-[#fbf8f2] pl-10 pr-4 py-2.5 text-sm font-medium text-[#211b29] placeholder:text-[#9e93a4] focus:border-[#f36b3f] focus:outline-none"
                />
              </div>
            </div>

            <PasswordField
              id="signin-password"
              name="password"
              label="Password"
              labelRight={
                <Link href="/forgot-password" className="text-xs font-bold text-[#f36b3f] hover:underline">
                  Forgot password?
                </Link>
              }
              value={password}
              onChange={setPassword}
              autoComplete="current-password"
              disabled={emailLoading || googleLoading}
            />

            <button
              type="submit"
              disabled={!hydrated || emailLoading || googleLoading}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f36b3f] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#e25c30] disabled:opacity-50 transition-all cursor-pointer"
            >
              {emailLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Signing in...</span>
                </>
              ) : (
                <span>Sign In with Password</span>
              )}
            </button>
          </form>

          {showResendPrompt && (
            <div className="rounded-xl border border-[#e5dcd1] bg-[#fbf8f2] p-3.5 text-xs text-[#4b4351] flex items-center justify-between gap-3">
              <span>Need a new verification link?</span>
              <button
                type="button"
                onClick={handleResendConfirmation}
                disabled={resendLoading}
                className="shrink-0 font-bold text-[#f36b3f] hover:underline disabled:opacity-50 cursor-pointer"
              >
                {resendLoading ? "Sending..." : "Resend link"}
              </button>
            </div>
          )}

          <div className="pt-2 border-t border-[#e5dcd1] flex flex-col sm:flex-row items-center justify-between text-xs text-[#7c727e] gap-2">
            <span className="inline-flex items-center gap-1 text-[11px]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#277a67]" aria-hidden="true" />
              Encrypted Supabase Auth
            </span>
            <Link
              href={
                sanitizeNextPath(nextParam).startsWith("/invite/")
                  ? `/signup?next=${encodeURIComponent(sanitizeNextPath(nextParam))}`
                  : "/signup"
              }
              className="font-bold text-[#211b29] hover:text-[#f36b3f]"
            >
              New creator? Create account &rarr;
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SignInPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#f4efe7]" />}>
      <SignInScreen />
    </Suspense>
  );
}
