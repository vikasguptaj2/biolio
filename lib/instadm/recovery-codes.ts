import crypto from "node:crypto";

const RECOVERY_COUNT = 8;
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const MIN_RECOVERY_SECRET_LENGTH = 32;
export const OAUTH_REAUTH_WINDOW_MS = 10 * 60 * 1000;

const INTERACTIVE_SESSION_AMR_METHODS = new Set([
  "oauth",
  "oidc",
  "sso",
  "sso/saml",
  "otp",
  "magiclink",
  "password",
  "oauth_provider/authorization_code",
]);

export function normalizeRecoveryCode(rawCode: string): string {
  return rawCode.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function hashCreatorRecoveryCodeWithSecret(
  userId: string,
  rawCode: string,
  secret: string
): string {
  const normalized = normalizeRecoveryCode(rawCode);
  return crypto
    .createHmac("sha256", secret)
    .update(`biolio:creator-mfa-recovery:v1:${userId}:${normalized}`, "utf8")
    .digest("hex");
}

export function generateCreatorRecoveryCodesWithSecret(
  userId: string,
  secret: string
): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: RECOVERY_COUNT }, () => {
    const chars = Array.from(
      { length: 10 },
      () => RECOVERY_ALPHABET[crypto.randomInt(RECOVERY_ALPHABET.length)]
    );
    return `${chars.slice(0, 5).join("")}-${chars.slice(5).join("")}`;
  });
  const hashes = codes.map((code) =>
    hashCreatorRecoveryCodeWithSecret(userId, code, secret)
  );
  return { codes, hashes };
}

/**
 * Resolves the dedicated creator MFA recovery HMAC secret (`CREATOR_MFA_RECOVERY_SECRET`)
 * and previous rotation / legacy keys for read verification.
 * Strictly forbids falling back to `ADMIN_SESSION_SECRET` or `SUPABASE_SERVICE_ROLE_KEY`.
 */
export function resolveCreatorRecoverySecretsFromEnv(
  envMap: Record<string, string | undefined> = process.env
): {
  primary: string;
  verificationSecrets: string[];
} {
  const primary = (envMap.CREATOR_MFA_RECOVERY_SECRET || "").trim();
  const adminSecret = (envMap.ADMIN_SESSION_SECRET || "").trim();
  const serviceKey = (envMap.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  if (primary.length < MIN_RECOVERY_SECRET_LENGTH) {
    throw new Error(
      `CREATOR_MFA_RECOVERY_SECRET must contain at least ${MIN_RECOVERY_SECRET_LENGTH} characters.`
    );
  }
  if (
    (adminSecret && primary === adminSecret) ||
    (serviceKey && primary === serviceKey)
  ) {
    throw new Error(
      "CREATOR_MFA_RECOVERY_SECRET must not reuse ADMIN_SESSION_SECRET or SUPABASE_SERVICE_ROLE_KEY."
    );
  }

  const verificationSet = new Set<string>([primary]);

  const previousRaw = (envMap.CREATOR_MFA_RECOVERY_KEYS_PREVIOUS || "").trim();
  if (previousRaw) {
    for (const part of previousRaw.split(",")) {
      const candidate = part.trim();
      if (
        candidate.length >= MIN_RECOVERY_SECRET_LENGTH &&
        candidate !== adminSecret &&
        candidate !== serviceKey
      ) {
        verificationSet.add(candidate);
      }
    }
  }

  // Compatibility ONLY for verifying recovery codes created before the dedicated secret split;
  // new codes always hash strictly with `CREATOR_MFA_RECOVERY_SECRET`.
  const legacyTokenSecret = (envMap.TOKEN_ENCRYPTION_SECRET || "").trim();
  if (
    legacyTokenSecret.length >= MIN_RECOVERY_SECRET_LENGTH &&
    legacyTokenSecret !== adminSecret &&
    legacyTokenSecret !== serviceKey
  ) {
    verificationSet.add(legacyTokenSecret);
  }

  return {
    primary,
    verificationSecrets: [...verificationSet],
  };
}

export function buildCreatorRecoveryHashCandidates(
  userId: string,
  rawCode: string,
  envMap: Record<string, string | undefined> = process.env
): string[] {
  const { verificationSecrets } = resolveCreatorRecoverySecretsFromEnv(envMap);
  const hashes = new Set<string>();
  for (const secret of verificationSecrets) {
    hashes.add(hashCreatorRecoveryCodeWithSecret(userId, rawCode, secret));
  }
  return [...hashes];
}

export function verifyOAuthCurrentSessionReauth(input: {
  sessionId: string | null | undefined;
  amrEntries: Array<{ method: string; timestamp: number }> | undefined;
  nowMs?: number;
  maxAgeMs?: number;
}):
  | { ok: true; method: string; authenticatedAtMs: number }
  | { ok: false; reason: "MISSING_SESSION" | "MISSING_AMR" | "REAUTH_EXPIRED" } {
  if (!input.sessionId || typeof input.sessionId !== "string" || !input.sessionId.trim()) {
    return { ok: false, reason: "MISSING_SESSION" };
  }
  const nowMs = input.nowMs ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? OAUTH_REAUTH_WINDOW_MS;

  let best: { method: string; timestampMs: number } | null = null;
  for (const entry of input.amrEntries || []) {
    if (!entry || typeof entry.method !== "string") continue;
    const method = entry.method.trim().toLowerCase();
    if (!INTERACTIVE_SESSION_AMR_METHODS.has(method)) continue;
    if (typeof entry.timestamp !== "number" || !Number.isFinite(entry.timestamp) || entry.timestamp <= 0) {
      continue;
    }
    const timestampMs = entry.timestamp * 1000;
    if (timestampMs > nowMs + 60_000) continue;
    if (!best || timestampMs > best.timestampMs) {
      best = { method, timestampMs };
    }
  }

  if (!best) {
    return { ok: false, reason: "MISSING_AMR" };
  }
  if (nowMs - best.timestampMs > maxAgeMs) {
    return { ok: false, reason: "REAUTH_EXPIRED" };
  }
  return {
    ok: true,
    method: best.method,
    authenticatedAtMs: best.timestampMs,
  };
}
