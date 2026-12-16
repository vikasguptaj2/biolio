"use client";

import Link from "next/link";
import {
  AlertTriangle,
  CheckCircle2,
  Layers,
  Lock,
  Send,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";

function OperatingModeBanner({ snapshot }: { snapshot: InstadmAccessSnapshot }) {
  if (snapshot.killswitchActive) {
    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900"
      >
        <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
        <div>
          <p className="font-bold">InstaDM global kill switch is active</p>
          <p className="mt-1 text-xs">
            {snapshot.denialReason ||
              "InstaDM automation operations are paused globally. Workspace administration remains accessible while execution stays disabled."}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.activeWorkspace?.instadmPaused) {
    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
      >
        <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-amber-700" aria-hidden="true" />
        <div>
          <p className="font-bold">InstaDM paused for this workspace</p>
          <p className="mt-1 text-xs">
            {snapshot.activeWorkspace.instadmPausedReason ||
              "An administrator paused InstaDM operations for this workspace."}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.mode === "SANDBOX") {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-[#e3c78d] bg-[#fdf4df] p-4 text-sm text-[#573e09]"
      >
        <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5 text-[#8a5d0a]" aria-hidden="true" />
        <div>
          <p className="font-bold">Sandbox mode enabled · Live Meta dispatch locked</p>
          <p className="mt-1 text-xs">
            Workspaces, multi-role team permissions, invitations, and account security are live. Live Meta Instagram OAuth and production webhook dispatch remain disabled until sandbox verification completes.
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.mode === "DISABLED") {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-[#ddd4c8] bg-[#fffdf8] p-4 text-sm text-[#3d3440]"
      >
        <Lock className="h-5 w-5 shrink-0 mt-0.5 text-[#6b606e]" aria-hidden="true" />
        <div>
          <p className="font-bold">InstaDM automation mode is currently disabled</p>
          <p className="mt-1 text-xs">
            {snapshot.denialReason ||
              "Automated Instagram execution is turned off by environment or feature configuration."}
          </p>
        </div>
      </div>
    );
  }

  return null;
}

export function InstadmOverviewClient({
  snapshot,
  connectedAccountCount = 0,
}: {
  snapshot: InstadmAccessSnapshot;
  connectedAccountCount?: number;
}) {
  const activeWs = snapshot.activeWorkspace;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-[#d44d22] mb-2">
            <Send className="h-3.5 w-3.5" aria-hidden="true" />
            Biolio InstaDM · Phase 4
          </div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[#211b29]">
            {activeWs ? activeWs.name : "Select an InstaDM workspace"}
          </h1>
          <p className="mt-1 text-xs text-[#6b606e]">
            Multi-workspace Instagram automation platform sharing Biolio creator identity and two-factor security.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            href="/dashboard/automation/accounts"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31]"
          >
            Instagram accounts ({connectedAccountCount})
          </Link>
          <Link
            href="/dashboard/automation/workspaces"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040]"
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            Manage workspaces
          </Link>
          <Link
            href="/dashboard/automation/team"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
          >
            <Users className="h-3.5 w-3.5" aria-hidden="true" />
            Team &amp; invites
          </Link>
        </div>
      </header>

      <OperatingModeBanner snapshot={snapshot} />

      {snapshot.workspaceSelectionRequired && (
        <div
          role="alert"
          className="rounded-2xl border border-[#e3c78d] bg-[#fdf4df] p-5 text-xs text-[#573e09]"
        >
          <p className="font-bold">Choose an active InstaDM workspace</p>
          <p className="mt-1">
            You belong to {snapshot.workspaces.length} workspaces. Select your active InstaDM workspace in the sidebar or on the{" "}
            <Link href="/dashboard/automation/workspaces" className="underline font-bold">
              Workspaces page
            </Link>
            .
          </p>
        </div>
      )}

      {activeWs && (
        <section className="grid gap-5 md:grid-cols-2">
          <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              Active workspace context
            </h2>
            <dl className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Workspace type</dt>
                <dd className="mt-1 font-bold capitalize text-[#211b29]">
                  {activeWs.workspaceKind}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Your RBAC role</dt>
                <dd className="mt-1 font-bold text-[#211b29]">
                  {activeWs.displayRole}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Operating mode</dt>
                <dd className="mt-1 font-bold text-[#211b29]">
                  {snapshot.mode}
                </dd>
              </div>
              <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3">
                <dt className="text-[#7c727e] font-semibold">Live IG link</dt>
                <dd className="mt-1 font-bold uppercase text-[#211b29]">
                  {activeWs.igState}
                </dd>
              </div>
            </dl>
          </div>

          <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-3">
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              Granted permissions ({activeWs.displayRole})
            </h2>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[#3a313d]">
              {activeWs.permissions.map((perm) => (
                <li
                  key={perm}
                  className="flex items-center gap-1.5 rounded-lg border border-[#eee6dc] bg-[#faf7f2] px-2.5 py-1.5 font-mono text-[11px]"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#277a67]" aria-hidden="true" />
                  <span>{perm}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
