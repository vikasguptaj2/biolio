import crypto from "node:crypto";

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

export function constantTimeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

export function verifyScryptHash(password: string, formattedHash: string): boolean {
  const parts = formattedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], "hex");
  const expected = Buffer.from(parts[5], "hex");
  if (
    !Number.isSafeInteger(N) ||
    N < 8192 ||
    N > 262144 ||
    (N & (N - 1)) !== 0 ||
    !Number.isSafeInteger(r) ||
    r < 1 ||
    r > 16 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > 4 ||
    salt.length < 16 ||
    expected.length !== 64
  ) {
    return false;
  }

  const derived = crypto.scryptSync(password, salt, expected.length, { N, r, p });
  return crypto.timingSafeEqual(derived, expected);
}

export function createScryptPasswordHash(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, SCRYPT_PARAMS);
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function isValidScryptHashFormat(formattedHash: string): boolean {
  const parts = (formattedHash || "").trim().split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  return (
    Number.isSafeInteger(N) &&
    N >= 8192 &&
    N <= 262144 &&
    (N & (N - 1)) === 0 &&
    Number.isSafeInteger(r) &&
    r >= 1 &&
    r <= 16 &&
    Number.isSafeInteger(p) &&
    p >= 1 &&
    p <= 4 &&
    /^[0-9a-f]{32,}$/i.test(parts[4]) &&
    /^[0-9a-f]{128}$/i.test(parts[5])
  );
}

/**
 * Escapes `$` characters for Next.js `@next/env` (`dotenv-expand`) `.env*` files.
 * Raw host environment variables (e.g., Vercel Dashboard) must use the unescaped hash.
 */
export function escapeDollarsForNextDotenv(value: string): string {
  return value.replace(/\$/g, "\\$");
}

export function formatAdminPasswordHashForDotenv(rawHash: string): string {
  const normalized = (rawHash || "").trim();
  if (!isValidScryptHashFormat(normalized)) {
    throw new Error("Invalid scrypt admin password hash format.");
  }
  return `ADMIN_PASSWORD_HASH="${escapeDollarsForNextDotenv(normalized)}"`;
}

export function verifyAdminCredentialsFromEnv(
  env: { ADMIN_EMAIL?: string; ADMIN_PASSWORD_HASH?: string },
  inputEmail: string,
  inputPassword: string
): { ok: boolean; configured: boolean } {
  const email = (env.ADMIN_EMAIL || "").trim().toLowerCase();
  const passwordHash = (env.ADMIN_PASSWORD_HASH || "").trim();
  const configured = Boolean(email && isValidScryptHashFormat(passwordHash));

  let passwordMatch = false;
  try {
    passwordMatch = configured
      ? verifyScryptHash(inputPassword || "", passwordHash)
      : verifyScryptHash(
          inputPassword || "",
          "scrypt$16384$8$1$62696f6c696f2d64756d6d792d73616c74$" + "00".repeat(64)
        );
  } catch {
    passwordMatch = false;
  }

  const emailMatch = constantTimeCompare(
    (inputEmail || "").trim().toLowerCase(),
    email || "operator-not-configured"
  );
  return { ok: configured && emailMatch && passwordMatch, configured };
}
