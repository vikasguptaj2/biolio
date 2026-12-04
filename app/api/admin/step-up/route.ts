import { NextRequest, NextResponse } from "next/server";
import {
  getVerifiedAdminSession,
  resolveClientIp,
  updateAdminSessionStepUp,
  verifyAdminReauthentication,
} from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { verifySameOrigin } from "@/lib/server/http/guard";
import { checkAdminStepUpRateLimit, recordAdminStepUpAttempt } from "@/lib/server/admin/rate-limit";

function stepUpError(status: number, code: string, message: string, headers?: Record<string, string>) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store", ...headers } }
  );
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const clientIp = resolveClientIp(request.headers);
    const env = getServerEnv();
    if (env.ADMIN_IP_ALLOWLIST.length > 0 && !env.ADMIN_IP_ALLOWLIST.includes(clientIp)) {
      return stepUpError(403, "FORBIDDEN", "Client IP not allowed.");
    }

    const session = await getVerifiedAdminSession();
    if (!session) return stepUpError(401, "ADMIN_UNAUTHENTICATED", "Admin authentication is required.");

    const rate = await checkAdminStepUpRateLimit(request, session);
    if (!rate.allowed) {
      return stepUpError(429, "RATE_LIMITED", "Too many step-up attempts. Try again in 15 minutes.", {
        "Retry-After": String(rate.retryAfterSeconds),
      });
    }

    const body = await readAdminJson(request, 4_096);
    const password = typeof body.password === "string" ? body.password : "";
    if (!password || password.length > 512 || !(await verifyAdminReauthentication(session.userId, session.email, password))) {
      await recordAdminStepUpAttempt(request, session, false, "/api/admin/step-up", "admin_step_up_failed");
      return stepUpError(401, "INVALID_CREDENTIALS", "Password verification failed.");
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
    if (error) return stepUpError(503, "PROVIDER_NOT_READY", "Step-up verification could not be recorded.");
    await recordAdminStepUpAttempt(request, session, true, "/api/admin/step-up");
    return NextResponse.json({ verified: true, expiresAt: verifiedAt + 15 * 60 * 1000 }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof Error && (error.name === "RouteAccessError" || error.name === "AdminRequestError")) {
      return adminErrorResponse(error);
    }
    return stepUpError(500, "ADMIN_OPERATION_FAILED", "Could not verify administrator step-up.");
  }
}
