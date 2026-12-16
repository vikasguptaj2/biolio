import { Suspense } from "react";
import { redirect } from "next/navigation";
import { creatorDestination } from "@/lib/creator-navigation";
import { getSessionContext } from "@/lib/supabase/server";
import { OnboardingForm } from "./onboarding-form";

type PageProps = { searchParams: Promise<{ handle?: string; template?: string }> };

async function VerifiedOnboarding({ searchParams }: PageProps) {
  const [ctx, params] = await Promise.all([getSessionContext(), searchParams]);
  const query = new URLSearchParams();
  for (const key of ["handle", "template"] as const) {
    if (typeof params[key] === "string") query.set(key, params[key].slice(0, 60));
  }
  const path = query.size ? "/onboarding?" + query : "/onboarding";
  if (ctx.authState === "service_unavailable" || ctx.isAccessUnavailable) {
    return <main role="alert" className="mx-auto max-w-lg p-8"><h1>Workspace access is temporarily unavailable</h1><a href={path} className="underline">Try again</a></main>;
  }
  if (ctx.authState === "anonymous" || !ctx.user) redirect("/signin?next=" + encodeURIComponent(path));
  if (ctx.authState === "unverified" || !ctx.user.email_confirmed_at) redirect("/signin?error=unverified");
  if (
    ctx.authState === "suspended" ||
    ctx.authState === "workspace_unavailable" ||
    ctx.authState === "inconsistent_state" ||
    ctx.isSuspended
  ) {
    redirect("/dashboard");
  }
  if (ctx.mfaRequired) redirect("/auth/mfa?next=" + encodeURIComponent(path));
  if (ctx.bioWorkspace) redirect(creatorDestination(path, true));
  const preferred = ctx.user.user_metadata?.preferred_handle;
  return <OnboardingForm name={ctx.profile?.full_name || ""} preferredHandle={typeof preferred === "string" ? preferred.slice(0, 30) : ""} />;
}

export default function OnboardingPage(props: PageProps) {
  return <Suspense fallback={<main className="p-8" aria-busy="true">Opening your workspace…</main>}><VerifiedOnboarding {...props} /></Suspense>;
}
