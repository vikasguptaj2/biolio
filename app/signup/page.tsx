"use client";

import { useState, useSyncExternalStore, Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { sanitizeNextPath } from "@/lib/creator-navigation";
import { continuationPath } from "@/lib/creator-auth-flow";
import { validatePasswordPolicy } from "@/lib/password-policy";
import { createClient } from "@/lib/supabase/client";
import { PasswordField } from "@/components/auth/password-field";
import { PasswordRequirements } from "@/components/auth/password-requirements";
import {
  CREATOR_HANDLE_REGEX,
  useHandleAvailability,
} from "@/components/auth/use-handle-availability";
import {
  Sparkles,
  ShieldCheck,
  AlertCircle,
  CheckCircle2,
  User,
  Mail,
  Loader2,
} from "lucide-react";

const emptySubscribe = () => () => {};

function mapSignUpError(message: string | undefined): string {
  const normalized = (message || "").toLowerCase();
  if (normalized.includes("rate limit") || normalized.includes("too many")) {
    return "Too many sign-up attempts right now. Please wait a few minutes and try again.";
  }
  if (normalized.includes("password")) {
    return "Please choose a password that meets all security requirements.";
  }
  return "Could not create your Biolio account right now. Please verify your details and try again.";
}

function SignUpScreen() {
  const hydrated = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const searchParams = useSearchParams();
  const desiredHandle = (searchParams?.get("handle") || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");

  const [handleInput, setHandleInput] = useState(desiredHandle);
  const { cleanHandle, status: handleStatus } = useHandleAvailability(
    handleInput.toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 30)
  );
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const [googleLoading, setGoogleLoading] = useState(false);
  const [emailLoading, setEmailLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [resendMsg, setResendMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const requestedTemplate = searchParams?.get("template");
  const requestedNext = sanitizeNextPath(
    searchParams?.get("next") || searchParams?.get("redirectTo")
  );
  const onboardingParams = new URLSearchParams();
  if (cleanHandle) onboardingParams.set("handle", cleanHandle);
  if (requestedTemplate) onboardingParams.set("template", resolveBioTemplate(requestedTemplate).id);
  const onboardingPath = onboardingParams.size ? `/onboarding?${onboardingParams}` : "/onboarding";
  const postAuthPath = requestedNext.startsWith("/invite/") ? requestedNext : onboardingPath;

  async function handleContinueWithGoogle(e: React.FormEvent) {
    e.preventDefault();
    if (googleLoading || emailLoading) return;
    setGoogleLoading(true);
    setError(null);
    setSuccessMsg(null);
    setResendMsg(null);

    try {
      const supabase = createClient();

      const { error: oauthErr } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(
            postAuthPath
          )}`,
          queryParams: {
            prompt: "select_account",
          },
        },
      });

      if (oauthErr) {
        setError(oauthErr.message);
        setGoogleLoading(false);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to start Google sign-up."
      );
      setGoogleLoading(false);
    }
  }

  async function handleEmailSignUp(e: React.FormEvent) {
    e.preventDefault();
    if (emailLoading || googleLoading) return;
    setError(null);
    setSuccessMsg(null);
    setResendMsg(null);

    if (cleanHandle && !CREATOR_HANDLE_REGEX.test(cleanHandle)) {
      setError("Desired handle must be 3–30 characters starting with a letter or number.");
      return;
    }

    const policy = validatePasswordPolicy(password, { email: email.trim() });
    if (!policy.valid) {
      setError(policy.message || "Choose a stronger password.");
      return;
    }

    setEmailLoading(true);

    try {
      const supabase = createClient();
      const { data, error: signUpErr } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: {
            full_name: fullName.trim() || undefined,
            preferred_handle: CREATOR_HANDLE_REGEX.test(cleanHandle) ? cleanHandle : undefined,
          },
          emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(
            postAuthPath
          )}`,
        },
      });

      if (signUpErr) {
        setError(mapSignUpError(signUpErr.message));
        setEmailLoading(false);
        return;
      }

      if (data?.session && data.user) {
        window.location.replace(continuationPath(postAuthPath));
        return;
      }

      // Guard against duplicate signup enumeration: empty `identities` happens on existing confirmed accounts.
      const existingObfuscated =
        data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0;
      setSuccessMsg(
        existingObfuscated
          ? "Check your inbox — if this email is new to Biolio, an activation link is on the way. Already registered? Sign in with your password or reset it."
          : `Verification email sent to ${email.trim()}. Click the activation link in your inbox to finish opening your Biolio workspace.`
      );
      setEmailLoading(false);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to create Biolio account."
      );
      setEmailLoading(false);
    }
  }

  async function handleResend() {
    const cleanEmail = email.trim();
    if (!cleanEmail || resendLoading) return;
    setResendLoading(true);
    setError(null);
    setResendMsg(null);
    try {
      const res = await fetch("/api/auth/resend-confirmation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail, next: postAuthPath }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message || "Could not resend confirmation right now.");
      } else {
        setResendMsg(data?.message || "Fresh verification email requested.");
      }
    } catch {
      setError("Could not reach the confirmation service. Please try again.");
    } finally {
      setResendLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-between bg-[#fbf8f2] px-6 py-12">
      <div className="mx-auto w-full max-w-md text-center pt-6">
        <Link href="/" className="inline-flex items-center gap-2 mb-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#f36b3f] text-white font-display font-extrabold text-xl shadow-sm">
            B
          </div>
          <span className="font-display font-extrabold text-2xl tracking-tighter text-[#211b29]">
            Biolio<span className="text-[#f36b3f]">.</span>
          </span>
        </Link>
      </div>

      <div className="mx-auto w-full max-w-md rounded-3xl border border-[#e5dcd1] bg-[#fffdf8] p-8 md:p-10 shadow-xl space-y-6">
        <div className="text-center">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-[#f36b3f]/10 border border-[#f36b3f]/25 px-3 py-1 text-[11px] font-bold uppercase tracking-widest text-[#d44d22] mb-3">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Claim Your Creator Handle
          </div>
          <h1 className="font-display text-3xl font-extrabold text-[#211b29] tracking-tight mb-2">
            Create Your Account
          </h1>
          <p className="text-xs text-[#7c727e]">
            Choose Google 1-Click or create with Email &amp; Password.
          </p>
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-[#f5c2c7] bg-[#f8d7da] p-3.5 text-xs text-[#842029] flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div role="status" className="rounded-xl border border-[#badbcc] bg-[#d1e7dd] p-4 text-xs text-[#0f5132] space-y-3">
            <div className="flex items-start gap-2.5">
              <CheckCircle2 className="h-5 w-5 shrink-0 mt-0.5 text-[#0f5132]" aria-hidden="true" />
              <div>
                <p className="font-bold mb-1">Check your inbox</p>
                <p>{successMsg}</p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#badbcc]">
              <button
                type="button"
                onClick={handleResend}
                disabled={resendLoading}
                className="font-bold underline disabled:opacity-50 cursor-pointer"
              >
                {resendLoading ? "Sending..." : "Resend confirmation email"}
              </button>
              <Link href="/signin" className="font-bold underline">
                Go to sign in
              </Link>
            </div>
            {resendMsg && <p className="text-[11px] font-semibold">{resendMsg}</p>}
          </div>
        )}

        <form method="post" onSubmit={handleContinueWithGoogle} className="space-y-3">
          <div>
            <label htmlFor="signup-handle" className="block text-xs font-bold uppercase tracking-wider text-[#4b4351] mb-1.5">
              Desired Handle (Optional)
            </label>
            <div className="flex items-center rounded-xl border border-[#e5dcd1] bg-[#fbf8f2] px-3.5 py-2.5 focus-within:border-[#f36b3f]">
              <span className="text-xs font-bold text-[#7c727e] select-none">
                biolio.site/
              </span>
              <input
                id="signup-handle"
                name="handle"
                type="text"
                maxLength={30}
                value={handleInput}
                onChange={(e) =>
                  setHandleInput(
                    e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "")
                  )
                }
                placeholder="aria_studio"
                className="w-full bg-transparent text-sm font-bold text-[#211b29] focus:outline-none"
              />
            </div>
            {handleStatus !== "idle" && (
              <p
                className={`mt-1.5 text-[11px] font-medium ${
                  handleStatus === "available"
                    ? "text-[#277a67]"
                    : handleStatus === "checking" || handleStatus === "unavailable"
                      ? "text-[#7c727e]"
                      : "text-[#c45a3a]"
                }`}
              >
                {handleStatus === "checking" && "Checking availability..."}
                {handleStatus === "available" && `@${cleanHandle} is available — you can claim it in onboarding.`}
                {handleStatus === "taken" && `@${cleanHandle} is already taken. You can pick another handle in onboarding.`}
                {handleStatus === "reserved" && `@${cleanHandle} is a reserved address. Pick a different handle.`}
                {handleStatus === "invalid" && "Use 3–30 characters starting with a letter or number (a–z, 0–9, _, -)."}
                {handleStatus === "unavailable" && "Handle availability will be checked again during onboarding."}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={!hydrated || googleLoading || emailLoading}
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
        </form>

        <div className="relative flex items-center justify-center">
          <div className="border-t border-[#e5dcd1] w-full" />
          <span className="bg-[#fffdf8] px-3 text-[11px] font-bold uppercase tracking-wider text-[#9e93a4]">
            or sign up with email
          </span>
          <div className="border-t border-[#e5dcd1] w-full" />
        </div>

        <form method="post" onSubmit={handleEmailSignUp} className="space-y-3.5">
          <div>
            <label htmlFor="signup-full-name" className="block text-xs font-bold uppercase tracking-wider text-[#4b4351] mb-1">
              Full Name
            </label>
            <div className="relative flex items-center">
              <User className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#9e93a4]" aria-hidden="true" />
              <input
                id="signup-full-name"
                name="fullName"
                type="text"
                autoComplete="name"
                maxLength={100}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Aria Jenkins"
                className="w-full rounded-xl border border-[#e5dcd1] bg-[#fbf8f2] pl-10 pr-4 py-2.5 text-sm font-medium text-[#211b29] placeholder:text-[#9e93a4] focus:border-[#f36b3f] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="signup-email" className="block text-xs font-bold uppercase tracking-wider text-[#4b4351] mb-1">
              Email Address
            </label>
            <div className="relative flex items-center">
              <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-[#9e93a4]" aria-hidden="true" />
              <input
                id="signup-email"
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

          <div>
            <PasswordField
              id="signup-password"
              name="password"
              label="Password"
              value={password}
              onChange={setPassword}
              autoComplete="new-password"
              minLength={8}
              describedBy="signup-password-rules"
              disabled={emailLoading || googleLoading}
            />
            <PasswordRequirements id="signup-password-rules" password={password} email={email} />
          </div>

          <button
            type="submit"
            disabled={!hydrated || emailLoading || googleLoading}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f36b3f] py-3 px-5 text-sm font-bold text-white shadow-sm hover:bg-[#e25c30] disabled:opacity-50 transition-all cursor-pointer"
          >
            {emailLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Creating Account...</span>
              </>
            ) : (
              <span>Create Biolio Account</span>
            )}
          </button>
        </form>

        <div className="pt-4 border-t border-[#e5dcd1] flex items-center justify-between text-xs text-[#7c727e]">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="h-3.5 w-3.5 text-[#277a67]" aria-hidden="true" />
            Encrypted Supabase Auth
          </span>
          <Link
            href={
              postAuthPath !== "/onboarding"
                ? `/signin?next=${encodeURIComponent(postAuthPath)}`
                : "/signin"
            }
            className="font-bold text-[#211b29] hover:text-[#f36b3f]"
          >
            Already a creator? Sign in &rarr;
          </Link>
        </div>
      </div>

      <div className="text-center text-xs text-[#7c727e]">
        &copy; {new Date().getFullYear()} Biolio Technologies Inc.
      </div>
    </div>
  );
}

export default function SignUpPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#fbf8f2]" />}>
      <SignUpScreen />
    </Suspense>
  );
}
