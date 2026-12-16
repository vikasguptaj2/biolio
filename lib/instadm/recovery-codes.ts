import crypto from "node:crypto";

const RECOVERY_COUNT = 8;
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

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
