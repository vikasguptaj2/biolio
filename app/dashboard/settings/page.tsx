import { getSessionContext } from "@/lib/supabase/server";
import { getDashboardPortfolio } from "@/lib/server/bio/dashboard-portfolio";
import { WorkspaceSettingsForm } from "./settings-form";

export const instant = false;

export default async function WorkspaceSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ email_updated?: string }>;
}) {
  const [{ user, profile, workspace, membership }, resolvedSearch] = await Promise.all([
    getSessionContext(),
    searchParams,
  ]);
  if (!workspace || !user) return null;
  const { profile: bioProfile } = await getDashboardPortfolio(workspace.id);

  const providers = (user.identities || []).map((identity) => identity.provider);
  const hasPasswordLogin = providers.includes("email");
  const hasGoogleLogin = providers.includes("google");

  return (
    <WorkspaceSettingsForm
      name={workspace.name}
      role={workspace.creator_role || "Creator / Influencer"}
      handle={bioProfile?.handle || workspace.slug}
      editable={membership?.role === "owner"}
      accountEmail={user.email || profile?.email || ""}
      memberRole={membership?.role || "owner"}
      hasPasswordLogin={hasPasswordLogin}
      hasGoogleLogin={hasGoogleLogin}
      emailUpdated={resolvedSearch?.email_updated === "1"}
    />
  );
}
