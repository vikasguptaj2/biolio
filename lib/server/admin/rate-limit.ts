import "server-only";

import { NextRequest } from "next/server";
import { resolveClientIp, sha256Hex, type AdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";

export function adminRequestIpHash(request: NextRequest): string {
  return sha256Hex(resolveClientIp(request.headers));
}

function adminStepUpBucketKey(ipHash: string, emailHash: string): string {
  return `admin_step_up:${ipHash}:${emailHash}`;
}

export async function checkAdminStepUpRateLimit(
  request: NextRequest,
  session: AdminSession
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const adminDb = createAdminClient();
  const ipHash = adminRequestIpHash(request);
  const start = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const [bucketRes, attemptsRes] = await Promise.all([
    adminDb.rpc("consume_rate_limit", {
      p_bucket_key: adminStepUpBucketKey(ipHash, session.emailHash),
      p_window_seconds: 900,
      p_max_hits: 8,
    }),
    adminDb
      .from("admin_login_attempts")
      .select("id", { count: "exact", head: true })
      .eq("ip_hash", ipHash)
      .eq("email_hash", session.emailHash)
      .eq("success", false)
      .gte("attempted_at", start),
  ]);
  if (bucketRes.error || attemptsRes.error) {
    throw new Error("Admin step-up rate limiting is unavailable.");
  }
  const failures = attemptsRes.count || 0;
  const allowed = bucketRes.data === true && failures < 5;
  return { allowed, retryAfterSeconds: allowed ? 0 : 900 };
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
  if (success) {
    await adminDb.from("rate_limits").delete().eq("bucket_key", adminStepUpBucketKey(ipHash, session.emailHash));
    return;
  }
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
