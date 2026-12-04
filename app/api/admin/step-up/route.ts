import { NextRequest, NextResponse } from "next/server";
import {
  getVerifiedAdminSession,
  resolveClientIp,
  updateAdminSessionStepUp,
  verifyAdminReauthentication,
} from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";
import { checkAdminStepUpRateLimit, recordAdminStepUpAttempt } from "@/lib/server/admin/rate-limit";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const clientIp = resolveClientIp(request.headers);
    const env = getServerEnv();
    if (env.ADMIN_IP_ALLOWLIST.length > 0 && !env.ADMIN_IP_ALLOWLIST.includes(clientIp)) {
      return NextResponse.json({ error: "Client IP not allowed." }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }

    const session = await getVerifiedAdminSession();
    if (!session) return NextResponse.json({ error: "Admin authentication is required." }, { status: 401, headers: { "Cache-Control": "no-store" } });

    const rate = await checkAdminStepUpRateLimit(request, session);
    if (!rate.allowed) return NextResponse.json({ error: "Too many step-up attempts. Try again in 15 minutes." }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(rate.retryAfterSeconds) } });

    const raw = await request.text();
    if (raw.length > 4_096) return NextResponse.json({ error: "Request is too large." }, { status: 413 });
    const body = JSON.parse(raw || "{}") as { password?: unknown };
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || password.length > 512 || !(await verifyAdminReauthentication(session.userId, session.email, password))) {
      await recordAdminStepUpAttempt(request, session, false, "/api/admin/step-up", "admin_step_up_failed");
      return NextResponse.json({ error: "Password verification failed." }, { status: 401, headers: { "Cache-Control": "no-store" } });
    }

    const verifiedAt = Date.now();
    await updateAdminSessionStepUp(session.sessionId);
    const adminDb = createAdminClient();
    const { error } = await adminDb.from("admin_audit_logs").insert({
      actor_user_id: session.userId,
      actor_role: session.roleId,
      permission_used: "admin.step_up",
      action: "ADMIN_STEP_UP_VERIFIED",
      target_type: "admin_session",
      target_id: session.sessionId,
      reason: "Administrator reauthenticated for privileged actions.",
      result_status: "success",
    });
    if (error) return NextResponse.json({ error: "Step-up verification could not be recorded." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    await recordAdminStepUpAttempt(request, session, true, "/api/admin/step-up");
    return NextResponse.json({ verified: true, expiresAt: verifiedAt + 15 * 60 * 1000 }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Could not verify administrator step-up." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
