import { NextRequest, NextResponse } from "next/server";
import { confirmAdminMfaFactor, getAdminMfaFactor, verifyTotp } from "@/lib/server/admin/mfa";
import { getVerifiedAdminSession, updateAdminSessionStepUp } from "@/lib/admin-auth";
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
    if (raw.length > 2_048) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
    const body = JSON.parse(raw || "{}") as { code?: unknown };
    const code = typeof body.code === "string" ? body.code : "";
    const factor = await getAdminMfaFactor(session.userId);
    if (!factor || !verifyTotp(factor.secret, code)) {
      await recordAdminMfaAttempt(request, session, false, "/api/admin/mfa/verify");
      return NextResponse.json({ error: "Enter the current 6-digit authenticator code." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    if (!factor.confirmedAt) await confirmAdminMfaFactor(session.userId);
    const verifiedAt = Date.now();
    await updateAdminSessionStepUp(session.sessionId, verifiedAt);

    const adminDb = createAdminClient();
    const { error } = await adminDb.from("admin_audit_logs").insert({
      actor_user_id: session.userId,
      actor_role: session.roleId,
      permission_used: "admin.mfa.verify",
      action: "ADMIN_MFA_VERIFIED",
      target_type: "admin_identity",
      target_id: session.userId,
      reason: "Administrator verified an authenticator code.",
      result_status: "success",
    });
    if (error) return NextResponse.json({ error: "MFA verification could not be recorded." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    await recordAdminMfaAttempt(request, session, true, "/api/admin/mfa/verify");
    return NextResponse.json({ verified: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not verify the authenticator code." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
