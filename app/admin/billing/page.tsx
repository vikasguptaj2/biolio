import { requireAdminPagePermission } from "@/lib/admin-auth";
import { AdminBillingDashboard } from "@/components/admin/admin-billing-dashboard";

export const instant = false;

export default async function AdminBillingPage() {
  const actor = await requireAdminPagePermission("billing.read");
  return <div className="space-y-6">
    <header>
      <div className="mb-2 text-[9px] font-bold uppercase tracking-[1.8px] text-[#f36b3f]">BILLING OPERATIONS</div>
      <h1 className="font-editorial text-3xl font-semibold text-[#211b29]">Payments, subscriptions &amp; refunds</h1>
      <p className="mt-1 text-xs text-[#7c727e]">Ledger records come from Supabase. Refund requests are sent to Razorpay and remain pending until the signed provider event reconciles them.</p>
    </header>
    <AdminBillingDashboard canRefund={actor.permissions.includes("billing.refund")} actorId={actor.userId} />
  </div>;
}
