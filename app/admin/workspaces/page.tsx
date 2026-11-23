import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireAdminPagePermission } from "@/lib/admin-auth";
import { WorkspaceStatusControl } from "@/components/admin/admin-controls";
import { ExternalLink, Globe2, UserRound, Users } from "lucide-react";

interface WorkspaceRow {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  status: string;
  created_at: string;
}

interface ProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  account_status: string;
}

interface BioRow {
  workspace_id: string;
  handle: string;
  is_published: boolean;
  moderation_state: string;
}

export const instant = false;

export default async function AdminWorkspacesPage() {
  const actor = await requireAdminPagePermission("workspaces.read");
  const adminDb = createAdminClient();
  const { data, error } = await adminDb
    .from("workspaces")
    .select("id,owner_id,name,slug,status,created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  const workspaces = (data || []) as unknown as WorkspaceRow[];
  const ownerIds = [...new Set(workspaces.map((workspace) => workspace.owner_id))];
  const workspaceIds = workspaces.map((workspace) => workspace.id);

  let profiles: ProfileRow[] = [];
  let bios: BioRow[] = [];
  let relatedDataError = false;
  if (ownerIds.length) {
    const profileQuery = adminDb.from("user_profiles" as never) as unknown as {
      select: (columns: string) => {
        in: (column: string, ids: string[]) => Promise<{ data: ProfileRow[] | null; error: unknown }>;
      };
    };
    const result = await profileQuery.select("id,email,full_name,account_status").in("id", ownerIds);
    profiles = result.data || [];
    relatedDataError ||= Boolean(result.error);
  }
  if (workspaceIds.length) {
    const bioQuery = adminDb.from("bio_profiles" as never) as unknown as {
      select: (columns: string) => {
        in: (column: string, ids: string[]) => Promise<{ data: BioRow[] | null; error: unknown }>;
      };
    };
    const result = await bioQuery.select("workspace_id,handle,is_published,moderation_state").in("workspace_id", workspaceIds);
    bios = result.data || [];
    relatedDataError ||= Boolean(result.error);
  }

  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  const bioByWorkspaceId = new Map(bios.map((bio) => [bio.workspace_id, bio]));

  return (
    <div className="space-y-6">
      <header>
        <div className="mb-2 inline-flex items-center gap-2 rounded-full border border-[#f36b3f]/30 bg-[#f36b3f]/10 px-3 py-1 text-[10px] font-bold uppercase tracking-widest text-[#b84a27]"><Users className="h-3.5 w-3.5" />Creator workspaces</div>
        <h1 className="font-editorial text-3xl font-semibold text-[#211b29]">Workspace management</h1>
        <p className="mt-1 text-xs text-[#7c727e]">Review workspace ownership, public Bio state, and account status. Suspension changes are audited and require recent step-up verification.</p>
      </header>

      {error || relatedDataError ? <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">Some workspace records could not be loaded. Review the database connection before taking action.</div> : null}

      <div className="overflow-hidden rounded-lg border border-[#e5dcd1] bg-[#fffdf8] shadow-[0_8px_28px_rgba(33,27,41,0.055)]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead><tr className="border-b border-[#e5dcd1] bg-[#faf6f0] text-[9px] font-bold uppercase tracking-wider text-[#7c727e]"><th className="px-4 py-3">Workspace</th><th className="px-4 py-3">Creator</th><th className="px-4 py-3">Public website</th><th className="px-4 py-3">Created</th><th className="px-4 py-3 text-right">Status</th></tr></thead>
            <tbody className="divide-y divide-[#eee8e0]">
              {error ? <tr><td colSpan={5} className="px-4 py-10 text-center text-[#7c727e]">Workspace data is unavailable because the database query failed.</td></tr> : workspaces.length ? workspaces.map((workspace) => {
                const profile = profileById.get(workspace.owner_id);
                const bio = bioByWorkspaceId.get(workspace.id);
                const publicBio = Boolean(bio?.is_published && bio.moderation_state === "normal");
                return <tr key={workspace.id} className="hover:bg-[#fff8f2]">
                  <td className="px-4 py-3"><div className="font-bold text-[#211b29]">{workspace.name}</div><div className="mt-0.5 font-mono text-[10px] text-[#7c727e]">@{workspace.slug}</div><div className="mt-1 font-mono text-[9px] text-[#aaa0ad]">{workspace.id}</div></td>
                  <td className="px-4 py-3"><div className="flex items-center gap-1.5 font-semibold text-[#514754]"><UserRound className="h-3 w-3" />{profile?.full_name || "Creator"}</div><div className="mt-0.5 text-[10px] text-[#7c727e]">{profile?.email || "Profile unavailable"}</div><div className="mt-1 text-[9px] uppercase text-[#7c727e]">Account {profile?.account_status || "unknown"}</div></td>
                  <td className="px-4 py-3">{bio ? <div className="space-y-1"><div className="flex items-center gap-1.5 text-[#514754]"><Globe2 className="h-3 w-3" />/{bio.handle}</div><span className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase ${publicBio ? "bg-emerald-100 text-emerald-800" : "bg-[#f0eafa] text-[#655574]"}`}>{publicBio ? "Published" : bio.moderation_state !== "normal" ? bio.moderation_state : "Draft"}</span>{publicBio ? <Link href={`/${bio.handle}`} target="_blank" className="ml-2 inline-flex items-center gap-1 text-[10px] font-bold text-[#c45a3a] hover:underline">Open <ExternalLink className="h-2.5 w-2.5" /></Link> : null}</div> : <span className="text-[#7c727e]">No Bio profile</span>}</td>
                  <td className="px-4 py-3 text-[#7c727e]">{new Date(workspace.created_at).toLocaleDateString()}</td>
                  <td className="px-4 py-3"><WorkspaceStatusControl workspaceId={workspace.id} currentStatus={workspace.status} canManage={actor.permissions.includes("workspaces.suspend")} /></td>
                </tr>;
              }) : <tr><td colSpan={5} className="px-4 py-10 text-center text-[#7c727e]">No creator workspaces found.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="border-t border-[#eee8e0] px-4 py-3 text-[10px] text-[#7c727e]">Showing at most 100 recently created workspaces.</div>
      </div>
    </div>
  );
}
