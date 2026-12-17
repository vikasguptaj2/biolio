import crypto from "node:crypto";

/**
 * Cryptographic tokens for Phase 6 InstaDM automation engine:
 * - Signed interactive button postback tokens (`cv1.<deliveryId>.<sig22>`, or
 *   compact `c1.<deliveryId>.<sig11>` when platform payload length caps require it).
 * - Signed tracked link references (`<deliveryId>.<sig16>`) attached to `/l/[slug]?r=...`
 *   so link clicks attribute safely back to the owning delivery without trusting query IDs.
 * - Tracked link slug generator (9-char ambiguous-character-free base57 alphabet).
 * - Privacy-preserving HMAC visitor hash (`visitor_hash`) using dedicated salt/HKDF subkey.
 *
 * Security invariants:
 * - Domain-separated HKDF-SHA256 subkeys for every purpose.
 * - Never falls back to `ADMIN_SESSION_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, or hardcoded keys.
 * - Supports non-breaking verification against rotated `INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS`.
 */

const PREFIX = "cv1";
const SIGNATURE_LENGTH = 22;
const COMPACT_PREFIX = "c1";
const COMPACT_SIGNATURE_LENGTH = 11;

const LINK_REF_SIGNATURE_LENGTH = 16;
const VISITOR_HASH_LENGTH = 32;

const MIN_SECRET_LENGTH = 32;
const MIN_VISITOR_SALT_LENGTH = 16;

const SAFE_DELIVERY_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TRACKED_LINK_SLUG_RE = /^[A-Za-z0-9]{6,24}$/;

export const TRACKED_LINK_SLUG_ALPHABET =
  "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const TRACKED_LINK_SLUG_LENGTH = 9;

type HmacPurpose = "postback" | "link-ref" | "visitor";

const PURPOSE_HKDF_INFO: Record<HmacPurpose, string> = {
  postback: "biolio:instadm:postback-token:v1",
  "link-ref": "biolio:instadm:tracked-link-ref:v1",
  visitor: "biolio:instadm:tracked-link-visitor:v1",
};

function resolveTokenSecrets(envMap: NodeJS.ProcessEnv = process.env): {
  primary: string;
  all: string[];
} {
  const candidatesRaw = [
    envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEY,
    envMap.TOKEN_ENCRYPTION_SECRET,
    envMap.INSTAGRAM_OAUTH_STATE_SECRET,
    envMap.OAUTH_STATE_SECRET,
    ...(envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS || "")
      .split(",")
      .map((s) => s.trim()),
  ];

  const unique: string[] = [];
  for (const raw of candidatesRaw) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (trimmed.length >= MIN_SECRET_LENGTH && !unique.includes(trimmed)) {
      unique.push(trimmed);
    }
  }

  if (unique.length === 0) {
    throw new Error(
      "A 32-character INSTAGRAM_TOKEN_ENCRYPTION_KEY, TOKEN_ENCRYPTION_SECRET, INSTAGRAM_OAUTH_STATE_SECRET, or OAUTH_STATE_SECRET is required for InstaDM tokens."
    );
  }

  return { primary: unique[0], all: unique };
}

function derivePurposeKey(secret: string, purpose: HmacPurpose): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      Buffer.from("biolio-instadm", "utf8"),
      Buffer.from(PURPOSE_HKDF_INFO[purpose], "utf8"),
      32
    )
  );
}

function hmacBase64Url(
  secret: string,
  purpose: HmacPurpose,
  value: string
): string {
  const subkey = derivePurposeKey(secret, purpose);
  return crypto
    .createHmac("sha256", subkey)
    .update(value, "utf8")
    .digest("base64url");
}

function hmacHex(
  secret: string,
  purpose: HmacPurpose,
  value: string
): string {
  const subkey = derivePurposeKey(secret, purpose);
  return crypto
    .createHmac("sha256", subkey)
    .update(value, "utf8")
    .digest("hex");
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function assertValidDeliveryId(deliveryId: string): string {
  if (typeof deliveryId !== "string" || !SAFE_DELIVERY_ID_RE.test(deliveryId)) {
    throw new Error("INVALID_DELIVERY_ID_FOR_TOKEN");
  }
  return deliveryId;
}

export function isValidTrackedLinkSlug(slug: string): boolean {
  return typeof slug === "string" && TRACKED_LINK_SLUG_RE.test(slug);
}

export function generateTrackedLinkSlug(): string {
  let out = "";
  for (let i = 0; i < TRACKED_LINK_SLUG_LENGTH; i += 1) {
    out +=
      TRACKED_LINK_SLUG_ALPHABET[
        crypto.randomInt(TRACKED_LINK_SLUG_ALPHABET.length)
      ];
  }
  return out;
}

/**
 * Signs an interactive button payload:
 * `cv1.<deliveryId>.<signature22>` (or `c1.<deliveryId>.<signature11>` when maxLength is tighter).
 */
export function createPostbackToken(
  deliveryId: string,
  maxLength = Number.POSITIVE_INFINITY,
  envMap: NodeJS.ProcessEnv = process.env
): string {
  const id = assertValidDeliveryId(deliveryId);
  const { primary } = resolveTokenSecrets(envMap);
  const fullSig = hmacBase64Url(primary, "postback", id).slice(
    0,
    SIGNATURE_LENGTH
  );
  const token = `${PREFIX}.${id}.${fullSig}`;
  if (token.length <= maxLength) {
    return token;
  }
  const compact = `${COMPACT_PREFIX}.${id}.${fullSig.slice(0, COMPACT_SIGNATURE_LENGTH)}`;
  if (compact.length > maxLength) {
    throw new Error("POSTBACK_TOKEN_EXCEEDS_MAX_LENGTH");
  }
  return compact;
}

/**
 * Verifies a postback payload returned in a webhook/tap event.
 * Rejects tampered, cross-purpose, whitespace-padded, or malformed payloads.
 */
export function readPostbackToken(
  payload: string | null | undefined,
  envMap: NodeJS.ProcessEnv = process.env
): string | null {
  if (typeof payload !== "string" || !payload) return null;
  if (payload !== payload.trim() || payload.length > 256) return null;

  const parts = payload.split(".");
  if (parts.length !== 3) return null;
  const [prefix, deliveryId, signature] = parts;

  if (!SAFE_DELIVERY_ID_RE.test(deliveryId) || !signature) return null;
  const expectedLength =
    prefix === PREFIX
      ? SIGNATURE_LENGTH
      : prefix === COMPACT_PREFIX
        ? COMPACT_SIGNATURE_LENGTH
        : null;
  if (expectedLength === null || signature.length !== expectedLength) {
    return null;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(signature)) {
    return null;
  }

  let secrets: string[];
  try {
    secrets = resolveTokenSecrets(envMap).all;
  } catch {
    return null;
  }

  for (const secret of secrets) {
    const expectedSig = hmacBase64Url(secret, "postback", deliveryId).slice(
      0,
      expectedLength
    );
    if (safeEqualStrings(signature, expectedSig)) {
      return deliveryId;
    }
  }
  return null;
}

/**
 * Signs the `r` delivery attribution parameter carried on `/l/[slug]?r=<ref>`.
 */
export function createTrackedLinkRef(
  deliveryId: string,
  envMap: NodeJS.ProcessEnv = process.env
): string {
  const id = assertValidDeliveryId(deliveryId);
  const { primary } = resolveTokenSecrets(envMap);
  const sig = hmacBase64Url(primary, "link-ref", id).slice(
    0,
    LINK_REF_SIGNATURE_LENGTH
  );
  return `${id}.${sig}`;
}

export function readTrackedLinkRef(
  ref: string | null | undefined,
  envMap: NodeJS.ProcessEnv = process.env
): string | null {
  if (typeof ref !== "string" || !ref) return null;
  if (ref !== ref.trim() || ref.length > 256) return null;

  const parts = ref.split(".");
  if (parts.length !== 2) return null;
  const [deliveryId, signature] = parts;

  if (
    !SAFE_DELIVERY_ID_RE.test(deliveryId) ||
    signature.length !== LINK_REF_SIGNATURE_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(signature)
  ) {
    return null;
  }

  let secrets: string[];
  try {
    secrets = resolveTokenSecrets(envMap).all;
  } catch {
    return null;
  }

  for (const secret of secrets) {
    const expectedSig = hmacBase64Url(secret, "link-ref", deliveryId).slice(
      0,
      LINK_REF_SIGNATURE_LENGTH
    );
    if (safeEqualStrings(signature, expectedSig)) {
      return deliveryId;
    }
  }
  return null;
}

export function buildTrackedLinkUrl(
  params: { origin: string; slug: string; deliveryId: string },
  envMap: NodeJS.ProcessEnv = process.env
): string {
  if (!isValidTrackedLinkSlug(params.slug)) {
    throw new Error("INVALID_TRACKED_LINK_SLUG");
  }
  const cleanOrigin = params.origin.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s?#]+$/i.test(cleanOrigin)) {
    throw new Error("INVALID_ORIGIN_FOR_TRACKED_LINK");
  }
  const ref = createTrackedLinkRef(params.deliveryId, envMap);
  return `${cleanOrigin}/l/${params.slug}?r=${encodeURIComponent(ref)}`;
}

/**
 * Privacy-preserving visitor hash scoped per tracked link without persisting raw IPs.
 */
export function hashTrackedLinkVisitor(
  linkId: string,
  clientIp: string | null | undefined,
  envMap: NodeJS.ProcessEnv = process.env
): string {
  if (!linkId || typeof linkId !== "string") {
    throw new Error("INVALID_LINK_ID_FOR_VISITOR_HASH");
  }
  const normalizedIp =
    (typeof clientIp === "string" ? clientIp.trim().slice(0, 128) : "") ||
    "unknown";

  const dedicatedSalt =
    typeof envMap.VISITOR_HASH_SALT === "string"
      ? envMap.VISITOR_HASH_SALT.trim()
      : "";

  if (dedicatedSalt.length >= MIN_VISITOR_SALT_LENGTH) {
    return hmacHex(dedicatedSalt, "visitor", `${linkId}:${normalizedIp}`).slice(
      0,
      VISITOR_HASH_LENGTH
    );
  }

  const { primary } = resolveTokenSecrets(envMap);
  return hmacHex(primary, "visitor", `${linkId}:${normalizedIp}`).slice(
    0,
    VISITOR_HASH_LENGTH
  );
}
