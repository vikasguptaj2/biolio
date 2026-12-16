import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { MfaChallengeForm } from "@/components/auth/mfa-challenge-form";
import { creatorDestination, sanitizeNextPath } from "@/lib/creator-navigation";
import { getSessionContext } from "@/lib/supabase/server";

export const instant = false;

async function MfaChallengeGate({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  await connection();
  const [ctx, params] = await Promise.all([getSessionContext(), searchParams]);
  const safeNext = sanitizeNextPath(params?.next || "/dashboard");

  if (ctx.authState === "anonymous" || !ctx.user) {
    redirect("/signin?next=" + encodeURIComponent(safeNext));
  }
  if (ctx.authState === "unverified" || !ctx.user.email_confirmed_at) {
    redirect("/signin?error=unverified");
  }
  if (ctx.authState === "suspended" || ctx.authState === "inconsistent_state") {
    redirect("/dashboard");
  }
  if (!ctx.mfaRequired) {
    const nonMfaNext =
      safeNext.split(/[?#]/, 1)[0] === "/auth/mfa" ? "/dashboard" : safeNext;
    redirect(
      creatorDestination(
        nonMfaNext,
        Boolean(ctx.bioWorkspace || ctx.authorizedWorkspaces.length > 0)
      )
    );
  }

  const providers = Array.isArray(ctx.user.app_metadata?.providers)
    ? ctx.user.app_metadata.providers
    : (ctx.user.identities || []).map((i) => i.provider);
  const hasPasswordLogin = providers.includes("email");

  return (
    <MfaChallengeForm
      email={ctx.user.email || ctx.profile?.email || "creator"}
      hasPasswordLogin={hasPasswordLogin}
      nextPath={safeNext}
    />
  );
}

export default function CreatorMfaPage(props: {
  searchParams: Promise<{ next?: string }>;
}) {
  return (
    <Suspense fallback={<main className="min-h-screen bg-[#f4efe7] p-8" aria-busy="true">Checking security challenge…</main>}>
      <MfaChallengeGate {...props} />
    </Suspense>
  );
}
