import { getCreatorSecuritySummary } from "@/lib/server/instadm/mfa";
import { getDashboardPortfolio } from "@/lib/server/bio/dashboard-portfolio";
import { getSessionContext } from "@/lib/supabase/server";
import { WorkspaceSettingsForm } from "./settings-form";

export const instant = false;

export default async function WorkspaceSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ email_updated?: string; mfa_reset?: string }>;
}) {
  const [ctx, resolvedSearch] = await Promise.all([
    getSessionContext(),
    searchParams,
  ]);
  const {
    user,
    profile,
    workspace,
    membership,
    bioWorkspace,
    bioMembership,
    authorizedWorkspaces,
    mfaState,
  } = ctx;

  if (!user) return null;
  const fallbackEntry = authorizedWorkspaces[0] ?? null;
  const targetWs = bioWorkspace ?? workspace ?? fallbackEntry?.workspace ?? null;
  const targetMembership = bioMembership ?? membership ?? fallbackEntry?.membership ?? null;
  if (!targetWs) return null;

  const [{ profile: bioProfile }, security] = await Promise.all([
    targetWs.workspace_kind === "team"
      ? Promise.resolve({ profile: null })
      : getDashboardPortfolio(targetWs.id),
    getCreatorSecuritySummary(user.id),
  ]);

  const providers = Array.isArray(user.app_metadata?.providers)
    ? user.app_metadata.providers
    : (user.identities || []).map((identity) => identity.provider);
  const hasPasswordLogin = providers.includes("email");
  const hasGoogleLogin = providers.includes("google");

  return (
    <WorkspaceSettingsForm
      workspaceId={targetWs.id}
      name={targetWs.name}
      role={targetWs.creator_role || "Creator / Influencer"}
      handle={bioProfile?.handle || targetWs.slug}
      editable={targetMembership?.role === "owner"}
      accountEmail={user.email || profile?.email || ""}
      memberRole={targetMembership?.role || "owner"}
      hasPasswordLogin={hasPasswordLogin}
      hasGoogleLogin={hasGoogleLogin}
      emailUpdated={resolvedSearch?.email_updated === "1"}
      mfaEnabled={mfaState === "verified" || security.mfaEnabled}
      mfaEnabledAt={security.mfaEnabledAt}
      mfaRemainingRecoveryCodes={security.remainingRecoveryCodes}
      mfaJustReset={resolvedSearch?.mfa_reset === "1"}
    />
  );
}
