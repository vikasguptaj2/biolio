"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import { InstadmLocaleSwitcher } from "@/components/instadm/primitives";

export interface InstadmNavLinkItem {
  readonly href: string;
  readonly key:
    | "overview"
    | "automations"
    | "inbox"
    | "content"
    | "contacts"
    | "activity"
    | "analytics"
    | "accounts"
    | "integrations"
    | "workspaces"
    | "team"
    | "settings";
}

export function InstadmTopNavBar({
  navLinks,
}: {
  navLinks: readonly InstadmNavLinkItem[];
}) {
  const pathname = usePathname() || "";
  const { messages } = useInstadmI18n();

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2d9cd] pb-4">
      <nav
        aria-label="InstaDM workspace sections"
        className="flex flex-wrap items-center gap-1.5 text-xs font-bold"
      >
        {navLinks.map((item) => {
          const isExact = item.href === "/dashboard/automation";
          const isActive = isExact
            ? pathname === item.href
            : pathname === item.href || pathname.startsWith(`${item.href}/`);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={isActive ? "page" : undefined}
              className={`inline-flex min-h-9 items-center rounded-lg border px-3 py-1.5 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] ${
                isActive
                  ? "border-[#211b29] bg-[#211b29] text-white"
                  : "border-[#dfd5c7] bg-[#fffdf8] text-[#211b29] hover:bg-[#f5ede2]"
              }`}
            >
              {messages.nav[item.key]}
            </Link>
          );
        })}
      </nav>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <InstadmLocaleSwitcher />
        <Link
          href="/dashboard/bio"
          className="inline-flex min-h-9 items-center rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-semibold text-[#5b506b] hover:text-[#211b29] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29]"
        >
          {messages.common.switchToBioLink} &rarr;
        </Link>
      </div>
    </div>
  );
}
