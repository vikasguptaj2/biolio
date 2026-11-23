import { requireAdminPagePermission } from "@/lib/admin-auth";
import { AdminIdentityManager } from "@/components/admin/admin-identity-manager";

export const instant = false;

export default async function AdminIdentitiesPage() {
  await requireAdminPagePermission("admin_team.manage");
  return (
    <div className="space-y-6">
      <div>
        <div className="text-[10px] font-bold uppercase tracking-[1.7px] text-[#f36b3f]">Access governance</div>
        <h1 className="mt-1 font-editorial text-3xl font-semibold text-[#211b29]">Administrator identities</h1>
        <p className="mt-2 max-w-3xl text-sm text-[#6b626d]">Assign least-privilege roles to existing admin-only Biolio accounts. Creator accounts cannot be assigned admin roles. Every change requires fresh password and authenticator verification and is recorded in the audit trail.</p>
      </div>
      <AdminIdentityManager />
    </div>
  );
}
