import crypto from "node:crypto";
import type { WEBHOOK_MAX_BODY_BYTES } from "./types";

const DEFAULT_MAX_BODY_BYTES: typeof WEBHOOK_MAX_BODY_BYTES = 256 * 1024;
const SHA256_HEADER_RE = /^sha256=([0-9a-f]{64})$/i;

export type SignatureFailureReason =
  | "ok"
  | "missing_secret"
  | "missing_header"
  | "invalid_header_format"
  | "signature_mismatch";

export interface WebhookSignatureCheckResult {
  valid: boolean;
  reason: SignatureFailureReason;
}

/**
 * Verifies Meta `X-Hub-Signature-256` against the exact unparsed HTTP payload bytes.
 * Uses constant-time byte comparison on raw 32-byte SHA-256 digests so timing cannot
 * leak expected signature hex characters and uppercase/lowercase hex behave uniformly.
 */
export function verifyMetaWebhookSignature(
  rawBody: Buffer | Uint8Array | string,
  signatureHeader: string | null | undefined,
  appSecret: string | null | undefined
): WebhookSignatureCheckResult {
  const secret = (appSecret || "").trim();
  if (!secret) {
    return { valid: false, reason: "missing_secret" };
  }

  const trimmedHeader = (signatureHeader || "").trim();
  if (!trimmedHeader) {
    return { valid: false, reason: "missing_header" };
  }

  const match = SHA256_HEADER_RE.exec(trimmedHeader);
  if (!match) {
    return { valid: false, reason: "invalid_header_format" };
  }

  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : rawBody instanceof Uint8Array
      ? Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
      : Buffer.from(rawBody, "utf8");

  const expectedDigest = crypto
    .createHmac("sha256", secret)
    .update(bodyBuffer)
    .digest();
  const actualDigest = Buffer.from(match[1], "hex");

  if (
    actualDigest.length !== expectedDigest.length ||
    !crypto.timingSafeEqual(actualDigest, expectedDigest)
  ) {
    return { valid: false, reason: "signature_mismatch" };
  }

  return { valid: true, reason: "ok" };
}

/**
 * Computes a Meta-compatible `X-Hub-Signature-256` header (`sha256=<hex>`) for
 * internal tests and signed fixture generators without duplicating HMAC logic.
 */
export function signMetaWebhookPayload(
  rawBody: Buffer | Uint8Array | string,
  appSecret: string
): string {
  const bodyBuffer = Buffer.isBuffer(rawBody)
    ? rawBody
    : rawBody instanceof Uint8Array
      ? Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
      : Buffer.from(rawBody, "utf8");
  const digest = crypto
    .createHmac("sha256", appSecret)
    .update(bodyBuffer)
    .digest("hex");
  return `sha256=${digest}`;
}

export type BoundedRawWebhookBodyResult =
  | { ok: true; rawBytes: Buffer; rawText: string }
  | {
      ok: false;
      status: 413;
      code: "PAYLOAD_TOO_LARGE";
      message: string;
    };

/**
 * Reads the exact HTTP request body bytes while enforcing a strict maximum size
 * both upfront via Content-Length and dynamically on streamed chunks.
 */
export async function readBoundedRawWebhookBody(
  request: Request,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES
): Promise<BoundedRawWebhookBodyResult> {
  const declaredLenHeader = request.headers.get("content-length");
  if (declaredLenHeader !== null) {
    const declaredLen = Number(declaredLenHeader);
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return {
        ok: false,
        status: 413,
        code: "PAYLOAD_TOO_LARGE",
        message: "Webhook payload exceeds size limit.",
      };
    }
  }

  const reader = request.body?.getReader();
  if (!reader) {
    const empty = Buffer.alloc(0);
    return { ok: true, rawBytes: empty, rawText: "" };
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        const rawBytes = Buffer.concat(chunks, totalBytes);
        return {
          ok: true,
          rawBytes,
          rawText: rawBytes.toString("utf8"),
        };
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return {
          ok: false,
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          message: "Webhook payload exceeds size limit.",
        };
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    reader.releaseLock();
  }
}
