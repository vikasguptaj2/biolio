import crypto from "node:crypto";

const CHALLENGE_RE = /^[A-Za-z0-9._-]{1,256}$/;

export interface MetaWebhookVerificationInput {
  mode: string | null;
  verifyToken: string | null;
  challenge: string | null;
}

export type MetaWebhookVerificationResult =
  | {
      ok: true;
      challenge: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 500;
      code:
        | "WEBHOOK_VERIFY_TOKEN_NOT_CONFIGURED"
        | "INVALID_VERIFICATION_QUERY"
        | "INVALID_VERIFY_MODE"
        | "VERIFY_TOKEN_MISMATCH"
        | "INVALID_CHALLENGE";
      message: string;
    };

function sha256Digest(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

/**
 * Validates Meta webhook GET handshake challenges cleanly and independently from
 * `CREATOR_PILOT.automationPaused` so Meta App Dashboard webhook registration
 * can be completed safely before live automation is enabled.
 */
export function verifyMetaWebhookChallenge(
  input: MetaWebhookVerificationInput,
  configuredVerifyToken: string | null | undefined
): MetaWebhookVerificationResult {
  const expectedToken = (configuredVerifyToken || "").trim();
  if (!expectedToken) {
    return {
      ok: false,
      status: 500,
      code: "WEBHOOK_VERIFY_TOKEN_NOT_CONFIGURED",
      message: "Instagram webhook verify token is not configured.",
    };
  }

  const mode = input.mode?.trim() || "";
  const verifyToken = input.verifyToken ?? "";
  const challenge = input.challenge ?? "";

  if (!mode || !verifyToken || !challenge) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_VERIFICATION_QUERY",
      message: "Missing hub.mode, hub.verify_token, or hub.challenge query parameters.",
    };
  }

  if (mode !== "subscribe") {
    return {
      ok: false,
      status: 403,
      code: "INVALID_VERIFY_MODE",
      message: "Webhook verification mode must equal 'subscribe'.",
    };
  }

  // Hash both sides before timingSafeEqual so differing token lengths do not short-circuit.
  const actualHash = sha256Digest(verifyToken);
  const expectedHash = sha256Digest(expectedToken);
  if (!crypto.timingSafeEqual(actualHash, expectedHash)) {
    return {
      ok: false,
      status: 403,
      code: "VERIFY_TOKEN_MISMATCH",
      message: "Webhook verify token mismatch.",
    };
  }

  if (!CHALLENGE_RE.test(challenge)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_CHALLENGE",
      message: "Webhook verification challenge format is invalid.",
    };
  }

  return {
    ok: true,
    challenge,
  };
}
