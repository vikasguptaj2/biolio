"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/**
 * Highlights the active creator dashboard route using the current client pathname.
 */
export function DashboardNavLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname() || "";
  const isOverview = href === "/dashboard";
  const isActive = isOverview
    ? pathname === "/dashboard"
    : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <Link
      href={href}
      aria-current={isActive ? "page" : undefined}
      className={`flex min-h-11 shrink-0 items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
        isActive
          ? "bg-[#ede9dd] font-semibold text-[#211b29]"
          : "text-[#e7dfe9] hover:bg-white/10 hover:text-white"
      }`}
    >
      {children}
    </Link>
  );
}
