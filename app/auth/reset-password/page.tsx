import { Suspense } from "react";
import { connection } from "next/server";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import { resolveVerifiedRecoverySession } from "@/lib/server/auth/recovery-token";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { ResetPasswordForm, type ResetPasswordMode } from "./reset-password-form";

async function VerifiedResetPasswordScreen() {
  await connection();

  let mode: ResetPasswordMode = "expired";
  let email: string | null = null;

  try {
    const supabase = await createClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (authTemporarilyUnavailable(error)) {
      mode = "unavailable";
    } else if (user) {
      email = user.email ?? null;
      const adminDb = createAdminClient();
      const recoveryResolution = await resolveVerifiedRecoverySession(
        supabase,
        adminDb,
        user
      );

      if (recoveryResolution.status === "unavailable") {
        mode = "unavailable";
      } else if (recoveryResolution.status !== "verified") {
        mode = "signed_in_needs_settings";
      } else {
        const { data: profile, error: profileError } = await adminDb
          .from("user_profiles")
          .select("account_status")
          .eq("id", user.id)
          .maybeSingle();

        if (profileError) {
          mode = "unavailable";
        } else if (profile && profile.account_status !== "active") {
          mode = "suspended";
        } else {
          mode = "ready";
        }
      }
    }
  } catch {
    mode = "unavailable";
  }

  return <ResetPasswordForm mode={mode} email={email} />;
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#f4efe7]" />}>
      <VerifiedResetPasswordScreen />
    </Suspense>
  );
}
