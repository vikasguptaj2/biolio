import { requireAdminPagePermission } from "@/lib/admin-auth";
import { ModerationQueue } from "@/components/admin/moderation-queue";

export const instant = false;

export default async function AdminModerationPage() {
  await requireAdminPagePermission("bio.moderate");
  return (
    <div className="space-y-6">
      <div>
        <div className="text-[10px] font-bold uppercase tracking-[1.7px] text-[#f36b3f]">Trust &amp; safety</div>
        <h1 className="mt-1 font-editorial text-3xl font-semibold text-[#211b29]">Website moderation</h1>
        <p className="mt-2 max-w-3xl text-sm text-[#6b626d]">Set a published creator website to public, soft hidden, or restricted. Hidden states are excluded by the published-only public read function.</p>
      </div>
      <ModerationQueue />
    </div>
  );
}
