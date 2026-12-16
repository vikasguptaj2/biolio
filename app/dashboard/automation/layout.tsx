import Link from "next/link";
import { connection } from "next/server";

export default async function InstadmAutomationLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  return (
    <div className="mx-auto max-w-6xl space-y-6 px-5 py-8 md:p-10">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e2d9cd] pb-4">
        <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
          <Link
            href="/dashboard/automation"
            className="rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3 py-1.5 text-[#211b29] hover:bg-[#f5ede2]"
          >
            Overview
          </Link>
          <Link
            href="/dashboard/automation/accounts"
            className="rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3 py-1.5 text-[#211b29] hover:bg-[#f5ede2]"
          >
            Instagram accounts
          </Link>
          <Link
            href="/dashboard/automation/workspaces"
            className="rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3 py-1.5 text-[#211b29] hover:bg-[#f5ede2]"
          >
            Workspaces
          </Link>
          <Link
            href="/dashboard/automation/team"
            className="rounded-lg border border-[#d6ccbe] bg-[#fffdf8] px-3 py-1.5 text-[#211b29] hover:bg-[#f5ede2]"
          >
            Team &amp; Invites
          </Link>
        </div>
        <Link
          href="/dashboard/bio"
          className="text-xs font-semibold text-[#6b606e] hover:text-[#211b29]"
        >
          Switch to BioLink Studio &rarr;
        </Link>
      </div>
      {children}
    </div>
  );
}
