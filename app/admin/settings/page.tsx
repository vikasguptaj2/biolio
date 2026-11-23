import { requireAdminPagePermission } from "@/lib/admin-auth";
import { AdminPlatformSettings } from "@/components/admin/admin-platform-settings";

export const instant = false;

export default async function AdminSettingsPage() {
  await requireAdminPagePermission("settings.manage");
  return <div className="space-y-6">
    <header>
      <div className="mb-2 text-[9px] font-bold uppercase tracking-[1.8px] text-[#f36b3f]">PLATFORM CONTROLS</div>
      <h1 className="font-editorial text-3xl font-semibold text-[#211b29]">Platform settings</h1>
      <p className="mt-1 text-xs text-[#7c727e]">Only approved public settings are editable here. Every change requires recent step-up verification and an audit reason.</p>
    </header>
    <AdminPlatformSettings />
  </div>;
}
