import "server-only";

import { NextRequest } from "next/server";
import { sha256Hex, type AdminSession } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";

interface CountQuery {
  eq(column: string, value: unknown): CountQuery;
  gte(column: string, value: string): Promise<{ count: number | null; error: unknown }>;
}

export function adminRequestIpHash(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const address = request.headers.get("x-real-ip") || forwarded || "unknown";
  return sha256Hex(address);
}

export async function checkAdminMfaRateLimit(request: NextRequest, session: AdminSession): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const adminDb = createAdminClient();
  const query = (adminDb.from("admin_login_attempts" as never) as unknown as {
    select: (columns: string, options: { count: "exact"; head: true }) => CountQuery;
  }).select("id", { count: "exact", head: true })
    .eq("ip_hash", adminRequestIpHash(request))
    .eq("email_hash", session.emailHash)
    .eq("success", false);
  const start = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const { count, error } = await query.gte("attempted_at", start);
  if (error) throw new Error("Admin MFA rate limiting is unavailable.");
  const failures = count || 0;
  return { allowed: failures < 5, retryAfterSeconds: failures < 5 ? 0 : 900 };
}

export async function recordAdminMfaAttempt(request: NextRequest, session: AdminSession, success: boolean, endpoint: string, eventType = "admin_mfa_verification_failed"): Promise<void> {
  const adminDb = createAdminClient();
  const ipHash = adminRequestIpHash(request);
  const { error: attemptError } = await adminDb.from("admin_login_attempts" as never).insert({
    email_hash: session.emailHash,
    ip_hash: ipHash,
    success,
  } as never);
  if (attemptError) throw new Error("Admin MFA attempt could not be recorded.");
  if (success) return;
  const { error: securityError } = await adminDb.from("security_events" as never).insert({
    event_type: eventType,
    actor_user_id: session.userId,
    ip_hmac: ipHash,
    endpoint,
    severity: "medium",
    details: { session_role: session.roleId },
  } as never);
  if (securityError) throw new Error("Admin MFA security event could not be recorded.");
}
