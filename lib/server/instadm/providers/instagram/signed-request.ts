import crypto from "node:crypto";

export interface MetaSignedRequestPayload {
  user_id?: string;
  issued_at?: number;
  algorithm?: string;
  [key: string]: unknown;
}

/**
 * Verifies and decodes a Meta `signed_request` (`<sig_b64url>.<payload_b64url>`)
 * using constant-time HMAC-SHA256 verification against the Instagram/Meta app secret.
 * Returns null if malformed, algorithm != HMAC-SHA256, or signature mismatches.
 */
export function parseMetaSignedRequest(
  signedRequest: string,
  appSecret: string
): MetaSignedRequestPayload | null {
  if (!signedRequest || !appSecret || typeof signedRequest !== "string") {
    return null;
  }

  const trimmed = signedRequest.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf(".")) {
    return null;
  }

  const encodedSig = trimmed.slice(0, dotIdx);
  const encodedPayload = trimmed.slice(dotIdx + 1);
  if (!encodedSig || !encodedPayload) {
    return null;
  }

  try {
    const expectedSig = crypto
      .createHmac("sha256", appSecret)
      .update(encodedPayload, "utf8")
      .digest("base64url");

    const actualBuf = Buffer.from(encodedSig.replace(/=+$/g, ""), "utf8");
    const expectedBuf = Buffer.from(expectedSig.replace(/=+$/g, ""), "utf8");
    if (
      actualBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(actualBuf, expectedBuf)
    ) {
      return null;
    }

    const decodedJson = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const parsed = JSON.parse(decodedJson) as MetaSignedRequestPayload;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }

    if (
      parsed.algorithm &&
      String(parsed.algorithm).toUpperCase() !== "HMAC-SHA256"
    ) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function generateDeletionConfirmationCode(): string {
  return `biolio_del_${crypto.randomBytes(10).toString("hex")}`;
}

export function hashExternalAccountId(externalUserId: string): string {
  return crypto
    .createHash("sha256")
    .update(`biolio:meta-deletion:${externalUserId.trim()}`, "utf8")
    .digest("hex");
}
