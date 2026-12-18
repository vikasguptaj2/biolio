"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  AtSign,
  BarChart3,
  ExternalLink,
  Layers,
  LayoutGrid,
  LogOut,
  MessageSquare,
  Plug,
  Send,
  Settings,
  Sparkles,
  Users,
  Zap,
} from "lucide-react";
import { getInstadmMessages, type InstadmLocale } from "@/lib/instadm/i18n";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";

interface CreatorSidebarProps {
  workspaceDisplayName: string;
  bioHandle: string | null;
  liveHandle: string | null;
  hasBioWorkspace: boolean;
  instadmSnapshot: InstadmAccessSnapshot;
  bioNavNodes: React.ReactNode;
  initialInstadmLocale?: InstadmLocale;
}

function getModeLabel(
  snapshot: InstadmAccessSnapshot,
  locale: InstadmLocale
): {
  text: string;
  tone: string;
} {
  const m = getInstadmMessages(locale);
  if (snapshot.killswitchActive) {
    return {
      text: m.shell.modeKillswitchLabel,
      tone: "bg-red-500/20 text-red-200 border-red-400/30",
    };
  }
  if (snapshot.activeWorkspace?.instadmPaused) {
    return {
      text: m.shell.modePausedLabel,
      tone: "bg-amber-500/20 text-amber-100 border-amber-400/30",
    };
  }
  if (snapshot.mode === "LIVE") {
    return {
      text: m.shell.modeLiveLabel,
      tone: "bg-emerald-500/20 text-emerald-200 border-emerald-400/30",
    };
  }
  if (snapshot.mode === "SANDBOX") {
    return {
      text: m.shell.modeSandboxLabel,
      tone: "bg-amber-500/20 text-amber-100 border-amber-300/30",
    };
  }
  return {
    text: m.shell.modeDisabledLabel,
    tone: "bg-white/10 text-[#dfd6e3] border-white/15",
  };
}

export function CreatorSidebar({
  workspaceDisplayName,
  bioHandle,
  liveHandle,
  hasBioWorkspace,
  instadmSnapshot,
  bioNavNodes,
  initialInstadmLocale = "en",
}: CreatorSidebarProps) {
  const pathname = usePathname() || "";
  const router = useRouter();
  const isInstadmRoute = pathname.startsWith("/dashboard/automation");
  const messages = getInstadmMessages(initialInstadmLocale);

  const [switching, setSwitching] = useState(false);
  const [switchErr, setSwitchErr] = useState<string | null>(null);

  const instadmGroups = [
    {
      heading: messages.nav.sectionEngage,
      items: [
        { href: "/dashboard/automation", title: messages.nav.overview, Icon: Send, exact: true },
        { href: "/dashboard/automation/automations", title: messages.nav.automations, Icon: Zap, exact: false },
        { href: "/dashboard/automation/inbox", title: messages.nav.inbox, Icon: MessageSquare, exact: false },
        { href: "/dashboard/automation/content", title: messages.nav.content, Icon: LayoutGrid, exact: false },
      ],
    },
    {
      heading: messages.nav.sectionAudience,
      items: [
        { href: "/dashboard/automation/contacts", title: messages.nav.contacts, Icon: Users, exact: false },
        { href: "/dashboard/automation/activity", title: messages.nav.activity, Icon: Activity, exact: false },
        { href: "/dashboard/automation/analytics", title: messages.nav.analytics, Icon: BarChart3, exact: false },
      ],
    },
    {
      heading: messages.nav.sectionWorkspace,
      items: [
        { href: "/dashboard/automation/accounts", title: messages.nav.accounts, Icon: AtSign, exact: false },
        { href: "/dashboard/automation/integrations", title: messages.nav.integrations, Icon: Plug, exact: false },
        { href: "/dashboard/automation/workspaces", title: messages.nav.workspaces, Icon: Layers, exact: false },
        { href: "/dashboard/automation/team", title: messages.nav.team, Icon: Users, exact: false },
        { href: "/dashboard/automation/settings", title: messages.nav.settings, Icon: Settings, exact: false },
        { href: "/dashboard/settings", title: messages.nav.securityMfa, Icon: Settings, exact: false },
      ],
    },
  ];

  async function handleWorkspaceSwitch(targetWorkspaceId: string) {
    if (!targetWorkspaceId || switching) return;
    setSwitching(true);
    setSwitchErr(null);
    try {
      const res = await fetch("/api/instadm/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: targetWorkspaceId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSwitchErr(json?.error?.message || messages.shell.switchWorkspaceError);
        return;
      }
      router.refresh();
    } catch {
      setSwitchErr(messages.errors.network);
    } finally {
      setSwitching(false);
    }
  }

  const modeBadge = getModeLabel(instadmSnapshot, initialInstadmLocale);
  const activeWs = instadmSnapshot.activeWorkspace;

  return (
    <aside className="flex min-w-0 flex-col gap-4 bg-[#211b29] px-4 pt-4 text-white md:sticky md:top-0 md:h-dvh md:gap-5 md:overflow-y-auto md:px-5 md:py-6">
      <div className="flex items-center justify-between gap-3">
        <Link
          href={isInstadmRoute ? "/dashboard/automation" : "/dashboard"}
          aria-label="Biolio dashboard"
          className="font-display text-3xl font-extrabold tracking-tight"
        >
          biolio<span className="text-[#ff936c]">.</span>
        </Link>
        <form action="/auth/signout" method="post">
          <button
            type="submit"
            className="inline-flex min-h-10 items-center gap-1.5 text-xs font-semibold text-[#f1d9cf] hover:text-white cursor-pointer"
          >
            <LogOut size={15} aria-hidden="true" />{" "}
            {isInstadmRoute ? messages.common.signOut : "Sign out"}
          </button>
        </form>
      </div>

      {/* Product Switcher */}
      <div
        role="group"
        aria-label={isInstadmRoute ? messages.common.productSwitcherLabel : "Product switcher"}
        className="grid grid-cols-2 gap-1 rounded-xl bg-white/10 p-1 text-xs font-bold"
      >
        <Link
          href="/dashboard"
          aria-current={!isInstadmRoute ? "true" : undefined}
          className={`flex min-h-9 items-center justify-center rounded-lg px-2 py-1.5 transition-colors ${
            !isInstadmRoute
              ? "bg-[#ede9dd] text-[#211b29] shadow-xs"
              : "text-[#dfd6e3] hover:text-white"
          }`}
        >
          BioLink
        </Link>
        <Link
          href="/dashboard/automation"
          aria-current={isInstadmRoute ? "true" : undefined}
          className={`flex min-h-9 items-center justify-center gap-1 rounded-lg px-2 py-1.5 transition-colors ${
            isInstadmRoute
              ? "bg-[#ede9dd] text-[#211b29] shadow-xs"
              : "text-[#dfd6e3] hover:text-white"
          }`}
        >
          <span>InstaDM</span>
        </Link>
      </div>

      {/* Active Context Box */}
      {isInstadmRoute ? (
        <div className="space-y-2.5 border-y border-white/15 py-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#c6bac9]">
              {messages.shell.activeWorkspace}
            </span>
            {activeWs && (
              <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-bold text-[#ffdfb8]">
                {activeWs.displayRole}
              </span>
            )}
          </div>
          {instadmSnapshot.workspaces.length > 0 ? (
            <div>
              <label htmlFor="instadm-sidebar-workspace-select" className="sr-only">
                {messages.shell.activeWorkspace}
              </label>
              <select
                id="instadm-sidebar-workspace-select"
                value={activeWs?.id || ""}
                disabled={switching}
                onChange={(e) => void handleWorkspaceSwitch(e.target.value)}
                className="w-full rounded-lg border border-white/20 bg-[#2f273a] px-2.5 py-2 text-xs font-semibold text-white outline-none focus:border-[#ff936c]"
              >
                {!activeWs && (
                  <option value="" disabled>
                    {messages.shell.selectWorkspacePrompt}
                  </option>
                )}
                {instadmSnapshot.workspaces.map((ws) => (
                  <option key={ws.id} value={ws.id}>
                    {ws.name} ({ws.displayRole})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="text-xs text-[#c6bac9]">{messages.shell.noWorkspaceSelected}</p>
          )}
          <div
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-bold ${modeBadge.tone}`}
          >
            <Sparkles size={11} aria-hidden="true" />
            <span>{modeBadge.text}</span>
          </div>
          {switchErr && (
            <p role="alert" className="text-[11px] text-red-300">
              {switchErr}
            </p>
          )}
        </div>
      ) : (
        <div className="hidden border-y border-white/15 py-4 md:block">
          <div className="truncate text-sm font-semibold">{workspaceDisplayName}</div>
          {bioHandle ? (
            <div className="mt-1 truncate text-xs text-[#c6bac9]">@{bioHandle}</div>
          ) : (
            <div className="mt-1 text-xs text-[#c6bac9]">InstaDM team workspace member</div>
          )}
        </div>
      )}

      {/* Navigation */}
      {isInstadmRoute ? (
        <nav
          aria-label="Creator navigation"
          className="flex flex-col gap-4 pb-3 md:pb-0"
        >
          {instadmGroups.map((group) => (
            <div key={group.heading} className="space-y-1">
              <p className="hidden px-3 text-[10px] font-bold uppercase tracking-wider text-[#b6a9bc] md:block">
                {group.heading}
              </p>
              <div className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
                {group.items.map(({ href, title, Icon, exact }) => {
                  const isActive = exact
                    ? pathname === href
                    : pathname === href || pathname.startsWith(`${href}/`);
                  return (
                    <Link
                      key={href}
                      href={href}
                      aria-current={isActive ? "page" : undefined}
                      className={`flex min-h-10 shrink-0 items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                        isActive
                          ? "bg-[#ede9dd] font-semibold text-[#211b29]"
                          : "text-[#e7dfe9] hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <Icon size={16} aria-hidden="true" />
                      {title}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      ) : (
        bioNavNodes
      )}

      {!hasBioWorkspace && (
        <Link
          href="/onboarding"
          className="mt-1 hidden rounded-lg border border-white/20 bg-white/10 px-3 py-2.5 text-xs font-semibold text-[#ffdfb8] hover:bg-white/15 md:block"
        >
          {isInstadmRoute ? messages.common.claimBioHandle : "Claim your BioLink handle"} &rarr;
        </Link>
      )}

      {liveHandle && (
        <Link
          href={`/${liveHandle}`}
          target="_blank"
          rel="noopener"
          className="mt-auto hidden min-h-11 items-center justify-between rounded-lg bg-[#ede9dd] px-4 text-sm font-bold text-[#211b29] md:flex"
        >
          {isInstadmRoute ? messages.common.openPublishedSite : "Open published site"}{" "}
          <ExternalLink size={15} aria-hidden="true" />
        </Link>
      )}
    </aside>
  );
}
