import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import {
  RECOVERY_TTL_SECONDS,
  extractJwtAmrMethods,
  extractJwtSessionId,
  extractJwtSubject,
  extractVerifiedSessionFromClaims,
  isVerifiedRecoveryCallbackGrant,
  recoveryReplayBucketKey,
  signRecoveryMarker,
  verifyRecoveryMarker,
} from "@/lib/recovery-marker";
import { getServerEnv } from "@/lib/server/config/env";
import type { Database } from "@/src/types/database.types";

export const RECOVERY_COOKIE_NAME =
  process.env.NODE_ENV === "production"
    ? "__Host-biolio_pw_recovery"
    : "biolio_pw_recovery";

export {
  RECOVERY_TTL_SECONDS,
  extractJwtAmrMethods,
  extractJwtSessionId,
  extractJwtSubject,
  isVerifiedRecoveryCallbackGrant,
  recoveryReplayBucketKey,
};

function getRecoverySigningSecret(): string {
  const env = getServerEnv();
  return (
    env.ADMIN_SESSION_SECRET ||
    env.TOKEN_ENCRYPTION_SECRET ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  );
}

export function setRecoveryCookie(
  response: NextResponse,
  grant: { userId: string; sessionId: string }
): void {
  const token = signRecoveryMarker({
    userId: grant.userId,
    sessionId: grant.sessionId,
    secret: getRecoverySigningSecret(),
  });
  if (!token) return;
  response.cookies.set(RECOVERY_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: RECOVERY_TTL_SECONDS,
  });
}

export function clearRecoveryCookie(response: NextResponse): void {
  response.cookies.delete(RECOVERY_COOKIE_NAME);
  response.cookies.delete("biolio_pw_recovery");
}

export type VerifiedRecoveryResolution =
  | { status: "verified"; sessionId: string; nonce: string }
  | { status: "missing_or_invalid" }
  | { status: "replayed" }
  | { status: "unavailable" };

/**
 * Verifies that the browser holds a session-bound recovery cookie issued for the
 * exact authenticated user and Supabase session ID, and that this recovery nonce
 * has not already been consumed to update a password.
 */
export async function resolveVerifiedRecoverySession(
  supabase: SupabaseClient<Database>,
  adminDb: SupabaseClient<Database>,
  user: User
): Promise<VerifiedRecoveryResolution> {
  let claimsResult: Awaited<
    ReturnType<SupabaseClient<Database>["auth"]["getClaims"]>
  >;
  try {
    claimsResult = await supabase.auth.getClaims();
  } catch {
    return { status: "unavailable" };
  }

  if (claimsResult.error) {
    return authTemporarilyUnavailable(claimsResult.error)
      ? { status: "unavailable" }
      : { status: "missing_or_invalid" };
  }

  const verifiedClaims = extractVerifiedSessionFromClaims(
    claimsResult.data?.claims as Record<string, unknown> | undefined,
    user.id
  );
  if (!verifiedClaims.valid || !verifiedClaims.sessionId) {
    return { status: "missing_or_invalid" };
  }
  const sessionId = verifiedClaims.sessionId;

  const cookieStore = await cookies();
  const raw =
    cookieStore.get(RECOVERY_COOKIE_NAME)?.value ||
    (process.env.NODE_ENV !== "production"
      ? cookieStore.get("biolio_pw_recovery")?.value
      : undefined);

  const verified = verifyRecoveryMarker(
    raw,
    { userId: user.id, sessionId },
    getRecoverySigningSecret()
  );
  if (!verified.valid) {
    return { status: "missing_or_invalid" };
  }

  const { data: replayRow, error: replayErr } = await adminDb
    .from("rate_limits")
    .select("hit_count, reset_at")
    .eq("bucket_key", recoveryReplayBucketKey(sessionId, verified.nonce))
    .maybeSingle();

  if (replayErr) {
    return { status: "unavailable" };
  }
  if (
    replayRow &&
    replayRow.hit_count >= 1 &&
    new Date(replayRow.reset_at).getTime() > Date.now()
  ) {
    return { status: "replayed" };
  }

  return { status: "verified", sessionId, nonce: verified.nonce };
}
