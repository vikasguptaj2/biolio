import Link from "next/link";
import { connection } from "next/server";

const NAV_LINKS = [
  { href: "/dashboard/automation", label: "Overview" },
  { href: "/dashboard/automation/automations", label: "Automations" },
  { href: "/dashboard/automation/contacts", label: "Contacts" },
  { href: "/dashboard/automation/activity", label: "Activity" },
  { href: "/dashboard/automation/accounts", label: "Instagram accounts" },
  { href: "/dashboard/automation/integrations", label: "Integrations" },
  { href: "/dashboard/automation/workspaces", label: "Workspaces" },
  { href: "/dashboard/automation/team", label: "Team & Invites" },
] as const;

export default async function InstadmAutomationLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-5 py-8 md:p-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2d9cd] pb-4">
        <nav
          aria-label="InstaDM workspace sections"
          className="flex flex-wrap items-center gap-2 text-xs font-bold"
        >
          {NAV_LINKS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className="rounded-lg border border-[#dfd5c7] bg-[#fffdf8] px-3 py-1.5 text-[#211b29] hover:bg-[#f5ede2]"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <Link
          href="/dashboard/bio"
          className="rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-semibold text-[#5b506b] hover:text-[#211b29]"
        >
          Switch to BioLink Studio &rarr;
        </Link>
      </div>
      {children}
    </div>
  );
}
