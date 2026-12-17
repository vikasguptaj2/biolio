import crypto from "node:crypto";

export const RECOVERY_TTL_SECONDS = 15 * 60;

export interface VerifiedRecoveryMarker {
  valid: true;
  nonce: string;
  exp: number;
}

export interface InvalidRecoveryMarker {
  valid: false;
}

export function extractJwtPayload(accessToken: string | undefined): Record<string, unknown> | null {
  if (!accessToken) return null;
  const parts = accessToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    );
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface JwtAmrEntry {
  method: string;
  timestamp: number;
}

export interface VerifiedSessionClaimsResult {
  valid: boolean;
  sessionId: string | null;
  sessionAmr: JwtAmrEntry[];
  reason:
    | "ok"
    | "missing_claims"
    | "subject_mismatch"
    | "expired"
    | "missing_session_id";
}

function parseJwtAmrList(amr: unknown): JwtAmrEntry[] {
  if (!Array.isArray(amr)) return [];
  const entries: JwtAmrEntry[] = [];
  for (const entry of amr) {
    if (
      entry &&
      typeof entry === "object" &&
      "method" in entry &&
      "timestamp" in entry &&
      typeof (entry as { method?: unknown }).method === "string" &&
      typeof (entry as { timestamp?: unknown }).timestamp === "number" &&
      Number.isFinite((entry as { timestamp: number }).timestamp) &&
      (entry as { timestamp: number }).timestamp > 0
    ) {
      const method = (entry as { method: string }).method.trim().toLowerCase();
      if (method) {
        entries.push({
          method,
          timestamp: (entry as { timestamp: number }).timestamp,
        });
      }
    }
  }
  return entries;
}

export function extractVerifiedSessionFromClaims(
  claims: Record<string, unknown> | null | undefined,
  expectedUserId: string,
  nowSec = Math.floor(Date.now() / 1000)
): VerifiedSessionClaimsResult {
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) {
    return {
      valid: false,
      sessionId: null,
      sessionAmr: [],
      reason: "missing_claims",
    };
  }

  const sub =
    typeof claims.sub === "string" && claims.sub.trim()
      ? claims.sub.trim()
      : null;
  if (!sub || sub !== expectedUserId) {
    return {
      valid: false,
      sessionId: null,
      sessionAmr: [],
      reason: "subject_mismatch",
    };
  }

  const exp = claims.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= nowSec) {
    return {
      valid: false,
      sessionId: null,
      sessionAmr: [],
      reason: "expired",
    };
  }

  const sessionId =
    typeof claims.session_id === "string" && claims.session_id.trim()
      ? claims.session_id.trim()
      : null;
  if (!sessionId) {
    return {
      valid: false,
      sessionId: null,
      sessionAmr: [],
      reason: "missing_session_id",
    };
  }

  return {
    valid: true,
    sessionId,
    sessionAmr: parseJwtAmrList(claims.amr),
    reason: "ok",
  };
}

export function extractJwtAmrEntries(accessToken: string | undefined): JwtAmrEntry[] {
  const payload = extractJwtPayload(accessToken);
  return parseJwtAmrList(payload?.amr);
}

export function extractJwtAmrMethods(accessToken: string | undefined): string[] {
  const payload = extractJwtPayload(accessToken);
  const amr = payload?.amr;
  if (!Array.isArray(amr)) return [];
  return amr
    .map((entry) =>
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object" && "method" in entry && typeof (entry as { method?: unknown }).method === "string"
          ? (entry as { method: string }).method
          : ""
    )
    .filter(Boolean);
}

export function extractJwtSessionId(accessToken: string | undefined): string | null {
  const payload = extractJwtPayload(accessToken);
  const sessionId = payload?.session_id;
  return typeof sessionId === "string" && sessionId.trim().length > 0
    ? sessionId.trim()
    : null;
}

export function extractJwtSubject(accessToken: string | undefined): string | null {
  const payload = extractJwtPayload(accessToken);
  return typeof payload?.sub === "string" && payload.sub.trim().length > 0
    ? payload.sub.trim()
    : null;
}

export function recoveryReplayBucketKey(sessionId: string, nonce: string): string {
  return `pw_recovery_used:${sessionId}:${nonce}`;
}

export function deriveRecoveryHmacKey(secret: string): Buffer | null {
  if (!secret || secret.length < 32) return null;
  return crypto
    .createHmac("sha256", secret)
    .update("biolio:password-recovery-cookie:v2")
    .digest();
}

function timingSafeCompareStrings(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) {
    crypto.timingSafeEqual(a, a);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export function signRecoveryMarker(input: {
  userId: string;
  sessionId: string;
  secret: string;
  nonce?: string;
  nowMs?: number;
}): string | null {
  const key = deriveRecoveryHmacKey(input.secret);
  if (!key || !input.userId || !input.sessionId) return null;
  const nowMs = input.nowMs ?? Date.now();
  const exp = nowMs + RECOVERY_TTL_SECONDS * 1000;
  const nonce = input.nonce || crypto.randomBytes(12).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      u: input.userId,
      sid: input.sessionId,
      n: nonce,
      exp,
      p: "recovery",
    }),
    "utf8"
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", key)
    .update(payload, "utf8")
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyRecoveryMarker(
  token: string | undefined,
  expected: { userId: string; sessionId: string },
  secret: string,
  nowMs = Date.now()
): VerifiedRecoveryMarker | InvalidRecoveryMarker {
  if (!token || !expected.userId || !expected.sessionId) {
    return { valid: false };
  }
  const key = deriveRecoveryHmacKey(secret);
  if (!key) return { valid: false };

  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return { valid: false };
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto
    .createHmac("sha256", key)
    .update(payload, "utf8")
    .digest("base64url");
  if (!timingSafeCompareStrings(sig, expectedSig)) return { valid: false };

  try {
    const parsed = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    ) as {
      u?: unknown;
      sid?: unknown;
      n?: unknown;
      exp?: unknown;
      p?: unknown;
    };
    if (
      parsed.p !== "recovery" ||
      parsed.u !== expected.userId ||
      parsed.sid !== expected.sessionId ||
      typeof parsed.n !== "string" ||
      parsed.n.length < 8 ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowMs
    ) {
      return { valid: false };
    }
    return { valid: true, nonce: parsed.n, exp: parsed.exp };
  } catch {
    return { valid: false };
  }
}

/**
 * Distinguishes trustworthy provider recovery evidence from user-controlled query parameters:
 * - PKCE `code` exchanges MUST present `amr` containing `"recovery"` from GoTrue's signed JWT.
 * - Direct OTP verification (`!code && token_hash`) relies on GoTrue's server check of `type === "recovery"`.
 * In both paths, a validated `session_id` and `sub` matching the verified user are mandatory.
 */
export function isVerifiedRecoveryCallbackGrant(input: {
  flow: "code" | "otp";
  type: string | null;
  accessToken: string | undefined;
  sessionUserId: string | undefined;
}): { verified: boolean; sessionId: string | null } {
  const sub = extractJwtSubject(input.accessToken);
  const sessionId = extractJwtSessionId(input.accessToken);
  if (!input.sessionUserId || !sessionId || (sub && sub !== input.sessionUserId)) {
    return { verified: false, sessionId: null };
  }
  if (input.flow === "otp") {
    return { verified: input.type === "recovery", sessionId };
  }
  const amrMethods = extractJwtAmrMethods(input.accessToken);
  return { verified: amrMethods.includes("recovery"), sessionId };
}
