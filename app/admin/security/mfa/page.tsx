import { redirect } from "next/navigation";
import { getVerifiedAdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { AdminMfaEnrollment } from "@/components/admin/admin-mfa-enrollment";

export const instant = false;

export default async function AdminMfaPage() {
  const session = await getVerifiedAdminSession();
  if (!session) redirect("/admin/login");
  const query = createAdminClient().from("admin_mfa_factors" as never) as unknown as {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => Promise<{ data: { confirmed_at: string | null } | null; error: unknown }>;
      };
    };
  };
  const { data, error } = await query.select("confirmed_at").eq("user_id", session.userId).maybeSingle();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <div className="text-[10px] font-bold uppercase tracking-[1.7px] text-[#f36b3f]">Security</div>
        <h1 className="mt-1 font-editorial text-3xl font-semibold text-[#211b29]">Authenticator verification</h1>
        <p className="mt-2 text-sm text-[#6b626d]">Admin roles require a time-based authenticator code. High-risk changes also require fresh password verification within the last 15 minutes.</p>
      </div>
      {error ? <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">Authenticator status is unavailable. Retry when the database is healthy.</div> : <AdminMfaEnrollment email={session.email} enrolled={Boolean(data?.confirmed_at)} />}
    </div>
  );
}
