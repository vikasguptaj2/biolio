import "server-only";

import { NextRequest } from "next/server";
import { resolveClientIp, sha256Hex, type AdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";

export function adminRequestIpHash(request: NextRequest): string {
  return sha256Hex(resolveClientIp(request.headers));
}

export async function checkAdminStepUpRateLimit(
  request: NextRequest,
  session: AdminSession
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const adminDb = createAdminClient();
  const start = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { count, error } = await adminDb
    .from("admin_login_attempts")
    .select("id", { count: "exact", head: true })
    .eq("ip_hash", adminRequestIpHash(request))
    .eq("email_hash", session.emailHash)
    .eq("success", false)
    .gte("attempted_at", start);
  if (error) throw new Error("Admin step-up rate limiting is unavailable.");
  const failures = count || 0;
  return { allowed: failures < 5, retryAfterSeconds: failures < 5 ? 0 : 900 };
}

export async function recordAdminStepUpAttempt(
  request: NextRequest,
  session: AdminSession,
  success: boolean,
  endpoint: string,
  eventType = "admin_step_up_failed"
): Promise<void> {
  const adminDb = createAdminClient();
  const ipHash = adminRequestIpHash(request);
  const { error: attemptError } = await adminDb.from("admin_login_attempts").insert({
    email_hash: session.emailHash,
    ip_hash: ipHash,
    success,
  });
  if (attemptError) throw new Error("Admin step-up attempt could not be recorded.");
  if (success) return;
  const { error: securityError } = await adminDb.from("security_events").insert({
    event_type: eventType,
    actor_user_id: session.userId,
    ip_hmac: ipHash,
    endpoint,
    severity: "medium",
    details: { session_role: session.roleId },
  });
  if (securityError) throw new Error("Admin step-up security event could not be recorded.");
}
