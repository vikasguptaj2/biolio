import { requireAdminPagePermission } from "@/lib/admin-auth";
import { getAdminInstadmControlOverview } from "@/lib/server/admin/instadm-control";
import { AdminInstadmClient } from "@/components/admin/admin-instadm-client";

export const instant = false;

export default async function AdminInstadmPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const actor = await requireAdminPagePermission("automation.read");
  const sp = await searchParams;
  const q = (sp.q || "").trim().slice(0, 100);

  const overview = await getAdminInstadmControlOverview(
    {
      userId: actor.userId,
      roleId: actor.roleId,
      permissions: actor.permissions,
    },
    { workspaceQuery: q || undefined }
  );

  return (
    <AdminInstadmClient
      initialOverview={overview}
      initialQuery={q}
      capabilities={{
        canOperate: actor.permissions.includes("automation.ops"),
        canManageFlags: actor.permissions.includes("flags.manage"),
        canPauseWorkspaces: actor.permissions.includes("workspaces.suspend"),
      }}
    />
  );
}
