import { NextRequest, NextResponse } from "next/server";
import { getVerifiedAdminSession, verifyAdminReauthentication } from "@/lib/admin-auth";
import { createTotpSecret, createTotpUri, getAdminMfaFactor, savePendingAdminMfaFactor } from "@/lib/server/admin/mfa";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";
import { checkAdminMfaRateLimit, recordAdminMfaAttempt } from "@/lib/server/admin/rate-limit";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const session = await getVerifiedAdminSession();
    if (!session) return NextResponse.json({ error: "Admin authentication is required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    const rate = await checkAdminMfaRateLimit(request, session);
    if (!rate.allowed) return NextResponse.json({ error: "Too many MFA attempts. Try again in 15 minutes." }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rate.retryAfterSeconds) } });
    const raw = await request.text();
    if (raw.length > 4_096) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
    const body = JSON.parse(raw || "{}") as { password?: unknown };
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || password.length > 512 || !(await verifyAdminReauthentication(session.userId, session.email, password))) {
      await recordAdminMfaAttempt(request, session, false, "/api/admin/mfa/setup", "admin_mfa_setup_reauth_failed");
      return NextResponse.json({ error: "Password verification failed." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const existing = await getAdminMfaFactor(session.userId);
    if (existing?.confirmedAt) return NextResponse.json({ error: "An authenticator is already enrolled. Use step-up verification to continue." }, { status: 409, headers: { "Cache-Control": "no-store" } });

    const secret = createTotpSecret();
    await savePendingAdminMfaFactor(session.userId, secret);
    const adminDb = createAdminClient();
    const { error } = await adminDb.from("admin_audit_logs").insert({
      actor_user_id: session.userId,
      actor_role: session.roleId,
      permission_used: "admin.mfa.setup",
      action: "ADMIN_MFA_SETUP_STARTED",
      target_type: "admin_identity",
      target_id: session.userId,
      reason: "Administrator reauthenticated to start authenticator setup.",
      result_status: "success",
    });
    if (error) return NextResponse.json({ error: "MFA setup could not be recorded." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    await recordAdminMfaAttempt(request, session, true, "/api/admin/mfa/setup");
    return NextResponse.json({ secret, otpauthUrl: createTotpUri(secret, session.email) }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not start authenticator setup." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
