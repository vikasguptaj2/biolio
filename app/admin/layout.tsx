import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};
import { getVerifiedAdminSession } from "@/lib/admin-auth";
import { AdminSignOutButton, AdminStepUpButton } from "@/components/admin/admin-controls";
import {
  Activity,
  BadgeDollarSign,
  BookOpenCheck,
  Bot,
  FileSearch,
  Flag,
  KeyRound,
  LayoutDashboard,
  Settings2,
  Shield,
  TicketPercent,
  Users,
} from "lucide-react";

export const instant = false;

const coreAdminNavigation = [
  { href: "/admin", label: "Overview", permission: "admin.dashboard.read", icon: LayoutDashboard },
  { href: "/admin/workspaces", label: "Creator workspaces", permission: "workspaces.read", icon: Users },
  { href: "/admin/users", label: "User accounts", permission: "users.read", icon: Shield },
  { href: "/admin/moderation", label: "Website moderation", permission: "bio.moderate", icon: BookOpenCheck },
  { href: "/admin/flags", label: "Feature flags", permission: "flags.manage", icon: Flag },
  { href: "/admin/settings", label: "Platform settings", permission: "settings.manage", icon: Settings2 },
  { href: "/admin/instadm", label: "InstaDM control", permission: "automation.read", icon: Bot },
  { href: "/admin/health", label: "System health", permission: "system.health.read", icon: Activity },
  { href: "/admin/audit", label: "Audit & security", permission: "audit.read", icon: FileSearch },
];

const archiveAdminNavigation = [
  { href: "/admin/billing", label: "Payments & refunds", permission: "billing.read", icon: BadgeDollarSign },
  { href: "/admin/coupons", label: "Promotions ledger", permission: "promotions.manage", icon: TicketPercent },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const headerList = await headers();
  const pathname = headerList.get("x-pathname") || "";
  const isLoginRoute = pathname.startsWith("/admin/login");
  const adminSession = await getVerifiedAdminSession();

  if (isLoginRoute && adminSession) redirect("/admin");
  if (!adminSession) {
    if (isLoginRoute) return <>{children}</>;
    redirect("/admin/login");
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#f4efe7] text-[#211b29] md:flex-row">
      <aside className="flex w-full shrink-0 flex-col justify-between bg-[#211b29] text-[#f8f3ec] md:sticky md:top-0 md:h-screen md:w-[258px]">
        <div className="overflow-y-auto">
          <div className="border-b border-white/10 p-6 pb-5">
            <Link href="/admin" className="block font-display text-[27px] font-extrabold leading-none tracking-[-1.6px] text-white">biolio<span className="text-[#f36b3f]">.</span></Link>
            <small className="mt-1.5 block text-[9px] uppercase tracking-[1.7px] text-[#b9aebb]">Admin Control Center</small>
          </div>

          <div className="mx-3.5 my-3.5 rounded-[6px] bg-[#473b4b] px-3 py-2 text-[10px]">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5"><KeyRound className="h-3 w-3 text-[#f7c47f]" />Single Admin</span>
              <strong className="text-[9px] uppercase text-[#f7c47f]">Epoch {adminSession.epoch}</strong>
            </div>
            <div className="mt-1 truncate pl-[18px] text-[#d7d0d9]">{adminSession.roleName}</div>
          </div>

          <nav aria-label="Admin navigation" className="space-y-4 px-3 py-2">
            <div className="space-y-1">
              {coreAdminNavigation.filter((item) => adminSession.permissions.includes(item.permission)).map((item) => (
                <Link key={item.href} href={item.href} className="flex items-center gap-2.5 rounded-[6px] px-2.5 py-2 text-[11px] font-semibold text-[#d7d0d9] transition-colors hover:bg-white/10 hover:text-white">
                  <item.icon className="h-4 w-4 text-[#cdb9d5]" />{item.label}
                </Link>
              ))}
            </div>
            {archiveAdminNavigation.some((item) => adminSession.permissions.includes(item.permission)) ? (
              <div className="space-y-1 border-t border-white/10 pt-3">
                <div className="px-2.5 pb-1 text-[9px] font-bold uppercase tracking-[1.4px] text-[#9e93a4]">Commercial records</div>
                {archiveAdminNavigation.filter((item) => adminSession.permissions.includes(item.permission)).map((item) => (
                  <Link key={item.href} href={item.href} className="flex items-center gap-2.5 rounded-[6px] px-2.5 py-1.5 text-[11px] font-medium text-[#b9aebb] transition-colors hover:bg-white/10 hover:text-white">
                    <item.icon className="h-3.5 w-3.5 text-[#a99ca7]" />{item.label}
                  </Link>
                ))}
              </div>
            ) : null}
          </nav>
        </div>

        <div className="space-y-2.5 border-t border-white/10 p-4 text-[10px] text-[#aaa0ad]">
          <div className="flex items-center gap-2.5 text-white">
            <div className="flex h-7 w-7 items-center justify-center rounded-full bg-[#d8caed] text-xs font-extrabold text-[#211b29]">{adminSession.roleName.slice(0, 1).toUpperCase()}</div>
            <div className="min-w-0"><div className="truncate text-xs font-bold">{adminSession.email}</div><div className="truncate text-[10px] text-[#bdb2c1]">{adminSession.roleName}</div></div>
          </div>
          <AdminStepUpButton />
          <AdminSignOutButton />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-[68px] items-center justify-between border-b border-[#e5dcd1] bg-[#f8f4ed] px-5 lg:px-8">
          <div className="text-xs text-[#7c727e]">Biolio <span className="px-1.5">/</span><strong className="text-[#211b29]">Admin Control Center</strong></div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-[#f0eafa] px-3 py-1.5 text-[10px] font-extrabold uppercase tracking-wider text-[#211b29]">{adminSession.roleName}</span>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1600px] flex-1 p-5 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
