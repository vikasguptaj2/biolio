import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import {
  BarChart3,
  BookOpen,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  Inbox,
  LayoutDashboard,
  LogOut,
  Settings,
  ShieldAlert,
} from "lucide-react";
import { CreatorSidebar } from "@/components/dashboard/creator-sidebar";
import { DashboardNavLink } from "@/components/dashboard/nav-link";
import { getDashboardPortfolio } from "@/lib/server/bio/dashboard-portfolio";
import { resolveInstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { resolveCreatorInstadmLocale } from "@/lib/server/instadm/locale";
import { getSessionContext } from "@/lib/supabase/server";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <DashboardSessionLayout>{children}</DashboardSessionLayout>
    </Suspense>
  );
}

function DashboardLoadingState() {
  return (
    <main
      className="flex min-h-screen items-center justify-center bg-[#f4efe7] px-6 text-[#211b29]"
      aria-busy="true"
      aria-label="Loading creator workspace"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[#e7ded3] bg-[#fffdf8] p-8 text-center shadow-sm">
        <p className="font-display text-3xl font-extrabold tracking-tight">
          biolio<span className="text-[#f36b3f]">.</span>
        </p>
        <p className="mt-3 text-sm text-[#7c727e]">Loading your creator workspace…</p>
        <div className="mx-auto mt-5 h-1.5 w-32 overflow-hidden rounded-full bg-[#eee6dc]">
          <div className="h-full w-1/2 animate-pulse rounded-full bg-[#f36b3f]" />
        </div>
      </div>
    </main>
  );
}

async function DashboardSessionLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  const ctx = await getSessionContext();
  const {
    authState,
    inconsistentReason,
    user,
    profile,
    workspace,
    resolvedWorkspace,
    bioWorkspace,
    authorizedWorkspaces,
    entitlements: sessionEntitlements,
    isSuspended,
    isAccessUnavailable,
    mfaRequired,
  } = ctx;

  if (authState === "suspended" || authState === "workspace_unavailable" || isSuspended) {
    const isClosed = resolvedWorkspace?.status === "closed_anonymized";
    return (
      <main className="min-h-screen bg-[#211b29] text-white flex items-center justify-center p-6">
        <section className="max-w-md w-full rounded-2xl border border-red-500/30 bg-red-950/20 p-8 text-center space-y-4">
          <ShieldAlert className="h-12 w-12 text-red-400 mx-auto" />
          <h1 className="text-xl font-bold text-white">
            {isClosed ? "Account Closed" : "Account Suspended"}
          </h1>
          <p className="text-xs text-[#b9aebb] leading-relaxed">
            {isClosed
              ? "This creator workspace has been permanently closed and anonymized. Contact support@biolio.site for compliance records."
              : "Your creator account or workspace has been suspended due to a moderation or policy action. Please reach out to support@biolio.site if you believe this is in error."}
          </p>
          <form action="/auth/signout" method="POST">
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-white/10 px-4 py-2 text-xs font-semibold text-white hover:bg-white/20 transition-all"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </form>
        </section>
      </main>
    );
  }

  if (authState === "service_unavailable" || isAccessUnavailable) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f4efe7] px-6 text-[#211b29]">
        <section className="w-full max-w-md rounded-2xl border border-[#e7ded3] bg-[#fffdf8] p-8 text-center shadow-sm">
          <ShieldAlert className="mx-auto h-10 w-10 text-[#f36b3f]" />
          <h1 className="mt-4 text-xl font-bold">Workspace access unavailable</h1>
          <p className="mt-2 text-sm text-[#7c727e]">
            Biolio could not verify your workspace access. Please retry shortly or contact support if this continues.
          </p>
          <Link href="/dashboard" prefetch={false} className="mt-5 inline-flex rounded-lg bg-[#211b29] px-4 py-2 text-sm font-bold text-white">
            Try again
          </Link>
        </section>
      </main>
    );
  }

  if (authState === "inconsistent_state") {
    const isAdminIdentity = inconsistentReason === "ADMIN_IDENTITY_CANNOT_BE_CREATOR";
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f4efe7] px-6 text-[#211b29]">
        <section className="w-full max-w-md rounded-2xl border border-[#e7ded3] bg-[#fffdf8] p-8 text-center shadow-sm space-y-4">
          <ShieldAlert className="mx-auto h-10 w-10 text-[#f36b3f]" />
          <h1 className="text-xl font-bold">
            {isAdminIdentity ? "Administrator session isolated" : "Account setup needs attention"}
          </h1>
          <p className="text-sm text-[#7c727e] leading-relaxed">
            {isAdminIdentity
              ? "Platform administrator accounts cannot provision or manage creator workspaces. Sign out to continue with a creator account."
              : `Your creator workspace state could not be resolved cleanly (${inconsistentReason || "ACCOUNT_STATE_INCONSISTENT"}). Contact support@biolio.site before making changes.`}
          </p>
          <form action="/auth/signout" method="POST">
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] transition-all"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </form>
        </section>
      </main>
    );
  }

  if (authState === "anonymous" || !user) redirect("/signin");
  if (authState === "unverified" || !user.email_confirmed_at) redirect("/signin?error=unverified");
  if (mfaRequired) redirect("/auth/mfa");
  if (authState === "active_no_workspace" || !authorizedWorkspaces.length) {
    redirect("/onboarding");
  }

  const targetBioWs = bioWorkspace;
  const [portfolio, instadmSnapshot, initialInstadmLocale] = await Promise.all([
    targetBioWs ? getDashboardPortfolio(targetBioWs.id) : Promise.resolve({ liveHandle: null, profile: null, unavailable: false }),
    resolveInstadmAccessSnapshot({ sessionContext: ctx }),
    resolveCreatorInstadmLocale(profile?.locale),
  ]);

  const workspaceDisplayName =
    portfolio.profile?.display_name ||
    targetBioWs?.name ||
    instadmSnapshot.activeWorkspace?.name ||
    workspace?.name ||
    "Creator workspace";

  const nav = [
    { href: "/dashboard", title: "Overview", Icon: LayoutDashboard },
    { href: "/dashboard/bio", title: "Website studio", Icon: Globe },
    { href: "/dashboard/content", title: "Articles", Icon: BookOpen },
    { href: "/dashboard/media", title: "Media library", Icon: ImageIcon },
    { href: "/dashboard/inquiries", title: "Inquiry inbox", Icon: Inbox },
    { href: "/dashboard/analytics", title: "Analytics", Icon: BarChart3 },
    { href: "/dashboard/settings", title: "Settings", Icon: Settings },
  ];

  const bioNavNodes = (
    <nav
      aria-label="Creator navigation"
      className="flex gap-1 overflow-x-auto pb-3 md:flex-col md:overflow-visible md:pb-0"
    >
      {nav.map(({ href, title, Icon }) => (
        <DashboardNavLink key={href} href={href}>
          <Icon size={16} aria-hidden="true" />
          {title}
        </DashboardNavLink>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#f4efe7] text-[#211b29] md:grid md:grid-cols-[240px_minmax(0,1fr)]">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-[#211b29] focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
      >
        Skip to content
      </a>
      <CreatorSidebar
        workspaceDisplayName={workspaceDisplayName}
        bioHandle={portfolio.profile?.handle || targetBioWs?.slug || null}
        liveHandle={portfolio.liveHandle}
        hasBioWorkspace={Boolean(targetBioWs)}
        instadmSnapshot={instadmSnapshot}
        bioNavNodes={bioNavNodes}
        initialInstadmLocale={initialInstadmLocale}
      />
      <div className="min-w-0">
        <header className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-[#e2d9cd] px-4 py-3 text-xs md:px-8">
          <span className="truncate font-semibold">{profile?.full_name || user.email || "Creator workspace"}</span>
          <div className="flex shrink-0 items-center gap-2.5">
            {portfolio.liveHandle && (
              <Link
                href={`/${portfolio.liveHandle}`}
                target="_blank"
                rel="noopener"
                className="inline-flex min-h-9 items-center gap-1 rounded-md border border-[#d6ccbe] bg-[#fffdf8] px-2.5 py-1 font-semibold text-[#211b29] md:hidden"
              >
                <span>Live site</span>
                <ExternalLink size={13} aria-hidden="true" />
              </Link>
            )}
            <span className="shrink-0 text-[#615767]">{sessionEntitlements?.activePlanLabel || "Biolio Creator"}</span>
          </div>
        </header>
        <main id="main-content" className="min-w-0">{children}</main>
      </div>
    </div>
  );
}
