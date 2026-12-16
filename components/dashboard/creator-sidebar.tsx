"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  AtSign,
  Settings,
  LogOut,
  Send,
  Layers,
  Users,
  Sparkles,
  ExternalLink,
} from "lucide-react";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";

interface CreatorSidebarProps {
  workspaceDisplayName: string;
  bioHandle: string | null;
  liveHandle: string | null;
  hasBioWorkspace: boolean;
  instadmSnapshot: InstadmAccessSnapshot;
  bioNavNodes: React.ReactNode;
}

function getModeLabel(snapshot: InstadmAccessSnapshot): {
  text: string;
  tone: string;
} {
  if (snapshot.killswitchActive) {
    return { text: "Kill switch active", tone: "bg-red-500/20 text-red-200 border-red-400/30" };
  }
  if (snapshot.activeWorkspace?.instadmPaused) {
    return { text: "Workspace paused", tone: "bg-amber-500/20 text-amber-100 border-amber-400/30" };
  }
  if (snapshot.mode === "LIVE") {
    return { text: "Live mode", tone: "bg-emerald-500/20 text-emerald-200 border-emerald-400/30" };
  }
  if (snapshot.mode === "SANDBOX") {
    return { text: "Sandbox mode", tone: "bg-amber-500/20 text-amber-100 border-amber-300/30" };
  }
  return { text: "Automation locked", tone: "bg-white/10 text-[#dfd6e3] border-white/15" };
}

export function CreatorSidebar({
  workspaceDisplayName,
  bioHandle,
  liveHandle,
  hasBioWorkspace,
  instadmSnapshot,
  bioNavNodes,
}: CreatorSidebarProps) {
  const pathname = usePathname() || "";
  const router = useRouter();
  const isInstadmRoute = pathname.startsWith("/dashboard/automation");

  const [switching, setSwitching] = useState(false);
  const [switchErr, setSwitchErr] = useState<string | null>(null);

  const instadmNav = [
    { href: "/dashboard/automation", title: "InstaDM overview", Icon: Send, exact: true },
    { href: "/dashboard/automation/accounts", title: "Instagram accounts", Icon: AtSign, exact: false },
    { href: "/dashboard/automation/workspaces", title: "Workspaces", Icon: Layers, exact: false },
    { href: "/dashboard/automation/team", title: "Team & invites", Icon: Users, exact: false },
    { href: "/dashboard/settings", title: "Security & MFA", Icon: Settings, exact: false },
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
        setSwitchErr(json?.error?.message || "Could not switch workspace.");
        return;
      }
      router.refresh();
    } catch {
      setSwitchErr("Network error while switching workspace.");
    } finally {
      setSwitching(false);
    }
  }

  const modeBadge = getModeLabel(instadmSnapshot);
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
            <LogOut size={15} aria-hidden="true" /> Sign out
          </button>
        </form>
      </div>

      {/* Product Switcher */}
      <div
        role="group"
        aria-label="Product switcher"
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
              Active workspace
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
                Select InstaDM workspace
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
                    Choose workspace…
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
            <p className="text-xs text-[#c6bac9]">No active InstaDM workspace selected.</p>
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
          className="flex gap-1 overflow-x-auto pb-3 md:flex-col md:overflow-visible md:pb-0"
        >
          {instadmNav.map(({ href, title, Icon, exact }) => {
            const isActive = exact
              ? pathname === href
              : pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                aria-current={isActive ? "page" : undefined}
                className={`flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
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
        </nav>
      ) : (
        bioNavNodes
      )}

      {!hasBioWorkspace && (
        <Link
          href="/onboarding"
          className="mt-1 hidden rounded-lg border border-white/20 bg-white/10 px-3 py-2.5 text-xs font-semibold text-[#ffdfb8] hover:bg-white/15 md:block"
        >
          Claim your BioLink handle &rarr;
        </Link>
      )}

      {liveHandle && (
        <Link
          href={`/${liveHandle}`}
          target="_blank"
          rel="noopener"
          className="mt-auto hidden min-h-11 items-center justify-between rounded-lg bg-[#ede9dd] px-4 text-sm font-bold text-[#211b29] md:flex"
        >
          Open published site <ExternalLink size={15} aria-hidden="true" />
        </Link>
      )}
    </aside>
  );
}
