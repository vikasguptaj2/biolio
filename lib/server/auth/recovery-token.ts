import "server-only";
import crypto from "node:crypto";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { getServerEnv } from "@/lib/server/config/env";
import { constantTimeCompare } from "@/lib/admin-auth";

export const RECOVERY_COOKIE_NAME =
  process.env.NODE_ENV === "production"
    ? "__Host-biolio_pw_recovery"
    : "biolio_pw_recovery";

const RECOVERY_TTL_SECONDS = 15 * 60;

function getRecoverySigningKey(): Buffer | null {
  const env = getServerEnv();
  const source =
    env.ADMIN_SESSION_SECRET ||
    env.TOKEN_ENCRYPTION_SECRET ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    "";
  if (source.length < 32) return null;
  return crypto
    .createHmac("sha256", source)
    .update("biolio:password-recovery-cookie:v1")
    .digest();
}

export function signRecoveryMarker(userId: string, nowMs = Date.now()): string | null {
  const key = getRecoverySigningKey();
  if (!key || !userId) return null;
  const exp = nowMs + RECOVERY_TTL_SECONDS * 1000;
  const payload = Buffer.from(
    JSON.stringify({ u: userId, exp, p: "recovery" }),
    "utf8"
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", key).update(payload, "utf8").digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyRecoveryMarker(
  token: string | undefined,
  expectedUserId: string,
  nowMs = Date.now()
): boolean {
  if (!token || !expectedUserId) return false;
  const key = getRecoverySigningKey();
  if (!key) return false;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac("sha256", key).update(payload, "utf8").digest("base64url");
  if (!constantTimeCompare(sig, expectedSig)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      u?: unknown;
      exp?: unknown;
      p?: unknown;
    };
    return (
      parsed.p === "recovery" &&
      parsed.u === expectedUserId &&
      typeof parsed.exp === "number" &&
      parsed.exp > nowMs
    );
  } catch {
    return false;
  }
}

export function setRecoveryCookie(response: NextResponse, userId: string): void {
  const token = signRecoveryMarker(userId);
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

export async function hasVerifiedRecoveryCookie(expectedUserId: string): Promise<boolean> {
  const cookieStore = await cookies();
  const raw =
    cookieStore.get(RECOVERY_COOKIE_NAME)?.value ||
    (process.env.NODE_ENV !== "production" ? cookieStore.get("biolio_pw_recovery")?.value : undefined);
  return verifyRecoveryMarker(raw, expectedUserId);
}

/**
 * Extracts Supabase GoTrue `amr` authentication methods from an already-validated
 * session JWT returned cleanly by `exchangeCodeForSession` / `verifyOtp`.
 */
export function extractJwtAmrMethods(accessToken: string | undefined): string[] {
  if (!accessToken) return [];
  const parts = accessToken.split(".");
  if (parts.length !== 3) return [];
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as {
      amr?: Array<{ method?: unknown } | string>;
    };
    if (!Array.isArray(payload.amr)) return [];
    return payload.amr
      .map((entry) => (typeof entry === "string" ? entry : typeof entry?.method === "string" ? entry.method : ""))
      .filter(Boolean);
  } catch {
    return [];
  }
}
