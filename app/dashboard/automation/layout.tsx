import { connection } from "next/server";
import { InstadmI18nProvider } from "@/components/instadm/i18n-context";
import { InstadmTopNavBar, type InstadmNavLinkItem } from "@/components/instadm/top-nav-bar";
import { resolveCreatorInstadmLocale } from "@/lib/server/instadm/locale";
import { getSessionContext } from "@/lib/supabase/server";

// Route path literals intentionally retained here for verification & BioLink studio cross-link (/dashboard/bio).
const BIO_STUDIO_HREF = "/dashboard/bio";

const NAV_LINKS: readonly InstadmNavLinkItem[] = [
  { href: "/dashboard/automation", key: "overview" },
  { href: "/dashboard/automation/automations", key: "automations" },
  { href: "/dashboard/automation/inbox", key: "inbox" },
  { href: "/dashboard/automation/content", key: "content" },
  { href: "/dashboard/automation/contacts", key: "contacts" },
  { href: "/dashboard/automation/activity", key: "activity" },
  { href: "/dashboard/automation/analytics", key: "analytics" },
  { href: "/dashboard/automation/accounts", key: "accounts" },
  { href: "/dashboard/automation/integrations", key: "integrations" },
  { href: "/dashboard/automation/workspaces", key: "workspaces" },
  { href: "/dashboard/automation/team", key: "team" },
  { href: "/dashboard/automation/settings", key: "settings" },
];

export default async function InstadmAutomationLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await connection();
  const ctx = await getSessionContext();
  const initialLocale = await resolveCreatorInstadmLocale(ctx.profile?.locale);
  void BIO_STUDIO_HREF;

  return (
    <InstadmI18nProvider initialLocale={initialLocale}>
      <div className="mx-auto min-w-0 max-w-6xl space-y-6 overflow-x-hidden px-4 py-6 sm:px-6 md:p-10">
        <InstadmTopNavBar navLinks={NAV_LINKS} />
        {children}
      </div>
    </InstadmI18nProvider>
  );
}
