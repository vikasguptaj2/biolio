import { getSessionContext } from "@/lib/supabase/server";
import { getDashboardPortfolio } from "@/lib/server/bio/dashboard-portfolio";
import { WorkspaceSettingsForm } from "./settings-form";

export default async function WorkspaceSettingsPage() {
  const { workspace, membership } = await getSessionContext();
  if (!workspace) return null;
  const { profile } = await getDashboardPortfolio(workspace.id);
  return <WorkspaceSettingsForm name={workspace.name} role={workspace.creator_role || "Creator / Influencer"} handle={profile?.handle || null} editable={membership?.role === "owner"} />;
}
