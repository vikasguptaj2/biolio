import { requireAdminPagePermission } from "@/lib/admin-auth";
import { AdminUsersTable } from "@/components/admin/admin-users-table";

export const instant = false;

export default async function AdminUsersPage() {
  const actor = await requireAdminPagePermission("users.read");
  return <div className="space-y-6">
    <header>
      <div className="mb-2 text-[9px] font-bold uppercase tracking-[1.8px] text-[#f36b3f]">ACCOUNT GOVERNANCE</div>
      <h1 className="font-editorial text-3xl font-semibold text-[#211b29]">User accounts</h1>
      <p className="mt-1 text-xs text-[#7c727e]">Search creator accounts, review their workspaces, and suspend or reactivate access with an audited reason.</p>
    </header>
    <AdminUsersTable canSuspend={actor.permissions.includes("users.suspend")} canReactivate={actor.permissions.includes("users.reactivate")} />
  </div>;
}
