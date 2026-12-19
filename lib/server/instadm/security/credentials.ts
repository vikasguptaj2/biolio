import crypto from "node:crypto";

export const DEFAULT_INSTADM_OAUTH_REDIRECT = "/dashboard/automation/accounts";
const SAFE_OAUTH_PATH_REGEX = /^\/dashboard(?:\/[A-Za-z0-9_-]+)*$/;
const SAFE_OAUTH_QUERY_REGEX = /^[A-Za-z0-9._~&=+%-]*$/;
const ENCODED_TRAVERSAL_OR_SLASH_RE = /(^\/\/|:\/\/|%2f|%5c|%2e|%00)/i;

/**
 * Strictly validates an internal post-OAuth destination path inside `/dashboard`.
 * Rejects protocol-relative URLs (`//evil.com`), backslashes (`/\evil.com`),
 * external schemes (`https://`, `javascript:`), whitespace/control bytes, URL
 * fragments, and URL-encoded bypass sequences (`%2f`, `%5c`, `%2e`, `%00`)
 * across iterative decoding. Returns `null` when invalid.
 */
export function validateInstadmOAuthRedirectPath(
  rawPath: string | null | undefined
): string | null {
  if (!rawPath || typeof rawPath !== "string") return null;
  if (rawPath !== rawPath.trim()) return null;
  const trimmed = rawPath;
  if (trimmed.length === 0 || trimmed.length > 512) return null;
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\x00-\x20\x7f\\#]/.test(trimmed) ||
    ENCODED_TRAVERSAL_OR_SLASH_RE.test(trimmed)
  ) {
    return null;
  }

  // Decode iteratively up to 3 rounds so double-encoded bypasses fail closed cleanly.
  let probe = trimmed;
  for (let round = 0; round < 3; round += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(probe);
    } catch {
      return null;
    }
    const decodedPath = decoded.split(/[?#]/, 1)[0];
    if (
      /[\x00-\x20\x7f\\#]/.test(decoded) ||
      decoded.includes("://") ||
      decodedPath.startsWith("//") ||
      decodedPath.split("/").some((segment) => segment === "." || segment === "..")
    ) {
      return null;
    }
    if (decoded === probe) break;
    probe = decoded;
  }

  try {
    const url = new URL(trimmed, "https://biolio.internal");
    if (
      url.origin !== "https://biolio.internal" ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== "" ||
      !SAFE_OAUTH_PATH_REGEX.test(url.pathname)
    ) {
      return null;
    }
    if (url.search) {
      const rawQuery = url.search.slice(1);
      if (
        !SAFE_OAUTH_QUERY_REGEX.test(rawQuery) ||
        ENCODED_TRAVERSAL_OR_SLASH_RE.test(rawQuery)
      ) {
        return null;
      }
    }
    return url.pathname + url.search;
  } catch {
    return null;
  }
}

export function resolveSafeInstadmOAuthRedirectPath(
  rawPath: string | null | undefined,
  options?: { throwOnInvalid?: boolean }
): string {
  if (rawPath === undefined || rawPath === null) {
    return DEFAULT_INSTADM_OAUTH_REDIRECT;
  }
  const trimmed = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!trimmed) {
    return DEFAULT_INSTADM_OAUTH_REDIRECT;
  }
  const validated = validateInstadmOAuthRedirectPath(trimmed);
  if (!validated) {
    if (options?.throwOnInvalid) {
      throw new Error("INVALID_REDIRECT_PATH");
    }
    return DEFAULT_INSTADM_OAUTH_REDIRECT;
  }
  return validated;
}

/**
 * PHASE 4 DEDICATED CREDENTIAL ENCRYPTION, KEY ROTATION & OAUTH STATE CRYPTO
 *
 * Security Invariants:
 * 1. AES-256-GCM authenticated encryption with 96-bit random IV and 128-bit auth tag.
 * 2. Envelope format: `v1.<keyId8Hex>.<base64url(iv12 || tag16 || ciphertext)>`.
 * 3. Supports comma-separated key rotation via `INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS`
 *    plus explicit `needsCredentialReencryption()` detection without dropping active sessions.
 * 4. Strictly rejects fallback to `ADMIN_SESSION_SECRET` or `SUPABASE_SERVICE_ROLE_KEY`.
 * 5. Purpose-bound HKDF-SHA256 key derivation for OAuth state HMAC signatures and SHA-256
 *    hashing for single-use DB OAuth nonces (`private_integrations.oauth_nonces`).
 */

const IV_BYTES = 12;
const TAG_BYTES = 16;
const MIN_SECRET_LENGTH = 32;
const KEY_PURPOSE_OAUTH_STATE = "biolio-instadm-oauth-state-v1";
const CREDENTIAL_VERSION_PREFIX = "v1";
const LEGACY_TOKEN_PREFIX = "enc$v1$";

export interface CredentialKeyMaterial {
  keyId: string;
  key: Buffer;
}

export interface InstagramStoredCredentialsPayload {
  accessToken: string;
  refreshToken?: string | null;
  tokenType?: string | null;
  grantedScopes?: string[];
  obtainedAt?: string;
}

export interface DecryptedCredentialResult {
  payload: InstagramStoredCredentialsPayload;
  keyId: string;
  needsReencryption: boolean;
  wasLegacyFormat: boolean;
}

export interface InstagramOAuthStatePayload {
  workspaceId: string;
  userId: string;
  sessionBindingHash?: string | null;
  channelType?: "instagram";
  operation?: "connect" | "reconnect";
  nonce: string;
  loginProduct: "instagram_login" | "sandbox";
  targetConnectionId?: string | null;
  redirectTo?: string | null;
  exp: number;
}

function deriveKeyMaterial(secretSource: string): CredentialKeyMaterial {
  const cleaned = secretSource.trim();
  if (cleaned.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `Instagram credential encryption key must be at least ${MIN_SECRET_LENGTH} characters.`
    );
  }
  const key = crypto.createHash("sha256").update(cleaned, "utf8").digest();
  const keyId = crypto.createHash("sha256").update(key).digest("hex").slice(0, 8);
  return { keyId, key };
}

function resolveKeyRingFromEnv(
  envMap: NodeJS.ProcessEnv = process.env
): {
  primary: CredentialKeyMaterial;
  byId: Map<string, CredentialKeyMaterial>;
  all: CredentialKeyMaterial[];
} {
  const primarySecret = (
    envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEY ||
    envMap.TOKEN_ENCRYPTION_SECRET ||
    ""
  ).trim();
  if (primarySecret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      "A 32-character INSTAGRAM_TOKEN_ENCRYPTION_KEY or TOKEN_ENCRYPTION_SECRET is required to encrypt Instagram credentials."
    );
  }

  const primary = deriveKeyMaterial(primarySecret);
  const byId = new Map<string, CredentialKeyMaterial>([[primary.keyId, primary]]);
  const all: CredentialKeyMaterial[] = [primary];

  const prevList = (envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  for (const prevSecret of prevList) {
    if (prevSecret.length < MIN_SECRET_LENGTH) continue;
    const mat = deriveKeyMaterial(prevSecret);
    if (!byId.has(mat.keyId)) {
      byId.set(mat.keyId, mat);
      all.push(mat);
    }
  }

  // Also include TOKEN_ENCRYPTION_SECRET in read keyring if different from primary
  // INSTAGRAM_TOKEN_ENCRYPTION_KEY so pre-rotation tokens remain seamlessly readable.
  const sharedTokenSecret = (envMap.TOKEN_ENCRYPTION_SECRET || "").trim();
  if (sharedTokenSecret.length >= MIN_SECRET_LENGTH) {
    const legacyMat = deriveKeyMaterial(sharedTokenSecret);
    if (!byId.has(legacyMat.keyId)) {
      byId.set(legacyMat.keyId, legacyMat);
      all.push(legacyMat);
    }
  }

  return { primary, byId, all };
}

function deriveOAuthStateSubkey(envMap: NodeJS.ProcessEnv = process.env): Buffer {
  const master = (
    envMap.INSTAGRAM_OAUTH_STATE_SECRET ||
    envMap.OAUTH_STATE_SECRET ||
    ""
  ).trim();
  if (master.length < MIN_SECRET_LENGTH) {
    throw new Error(
      "A 32-character INSTAGRAM_OAUTH_STATE_SECRET or OAUTH_STATE_SECRET is required to sign Instagram OAuth state."
    );
  }
  return Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(master, "utf8"),
      Buffer.from("biolio-instadm", "utf8"),
      Buffer.from(KEY_PURPOSE_OAUTH_STATE, "utf8"),
      32
    )
  );
}

export function encryptCredentialEnvelope(
  plaintext: string,
  envMap: NodeJS.ProcessEnv = process.env
): { ciphertext: string; keyId: string; keyVersion: number } {
  const { primary } = resolveKeyRingFromEnv(envMap);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", primary.key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  const combined = Buffer.concat([iv, tag, encrypted]).toString("base64url");
  return {
    ciphertext: `${CREDENTIAL_VERSION_PREFIX}.${primary.keyId}.${combined}`,
    keyId: primary.keyId,
    keyVersion: 1,
  };
}

function decryptLegacyEncV1(
  encoded: string,
  candidates: CredentialKeyMaterial[]
): { plaintext: string; keyId: string } {
  const parts = encoded.split("$");
  if (parts.length !== 5 || parts[0] !== "enc" || parts[1] !== "v1") {
    throw new Error("Malformed legacy encrypted credential envelope.");
  }
  const iv = Buffer.from(parts[2], "hex");
  const tag = Buffer.from(parts[3], "hex");
  const ciphertext = Buffer.from(parts[4], "hex");

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", candidate.key, iv);
      decipher.setAuthTag(tag);
      const out = Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString("utf8");
      return { plaintext: out, keyId: candidate.keyId };
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Unable to decrypt legacy Instagram credential envelope.");
}

export function decryptCredentialEnvelope(
  envelope: string,
  envMap: NodeJS.ProcessEnv = process.env
): { plaintext: string; keyId: string; needsReencryption: boolean; wasLegacyFormat: boolean } {
  const { primary, byId, all } = resolveKeyRingFromEnv(envMap);
  const trimmed = envelope.trim();

  if (trimmed.startsWith(LEGACY_TOKEN_PREFIX)) {
    const legacy = decryptLegacyEncV1(trimmed, all);
    return {
      plaintext: legacy.plaintext,
      keyId: legacy.keyId,
      needsReencryption: true,
      wasLegacyFormat: true,
    };
  }

  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== CREDENTIAL_VERSION_PREFIX) {
    throw new Error("Invalid Instagram credential envelope format.");
  }

  const keyId = parts[1];
  const raw = Buffer.from(parts[2], "base64url");
  if (raw.length <= IV_BYTES + TAG_BYTES) {
    throw new Error("Corrupted Instagram credential payload length.");
  }

  const material = byId.get(keyId);
  if (!material) {
    throw new Error(`Unknown encryption key identifier "${keyId}" for Instagram credential.`);
  }

  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);

  const decipher = crypto.createDecipheriv("aes-256-gcm", material.key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");

  return {
    plaintext,
    keyId: material.keyId,
    needsReencryption: material.keyId !== primary.keyId,
    wasLegacyFormat: false,
  };
}

export function needsCredentialReencryption(
  envelope: string,
  envMap: NodeJS.ProcessEnv = process.env
): boolean {
  const trimmed = envelope.trim();
  if (trimmed.startsWith(LEGACY_TOKEN_PREFIX)) return true;
  const parts = trimmed.split(".");
  if (parts.length !== 3 || parts[0] !== CREDENTIAL_VERSION_PREFIX) return true;
  const { primary } = resolveKeyRingFromEnv(envMap);
  return parts[1] !== primary.keyId;
}

export function getPrimaryCredentialKeyId(
  envMap: NodeJS.ProcessEnv = process.env
): string | null {
  try {
    return resolveKeyRingFromEnv(envMap).primary.keyId;
  } catch {
    return null;
  }
}

export interface CredentialKeyRingHealth {
  configured: boolean;
  primaryKeyId: string | null;
  previousKeyIds: string[];
  hasLegacySharedFallback: boolean;
  totalReadableKeys: number;
  error: string | null;
}

/**
 * Inspects configured credential encryption keyring IDs without exposing any secret material.
 */
export function inspectCredentialKeyRingHealth(
  envMap: NodeJS.ProcessEnv = process.env
): CredentialKeyRingHealth {
  try {
    const ring = resolveKeyRingFromEnv(envMap);
    const previousKeyIds = ring.all
      .map((mat) => mat.keyId)
      .filter((id) => id !== ring.primary.keyId);
    const primarySecret = (
      envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEY ||
      envMap.TOKEN_ENCRYPTION_SECRET ||
      ""
    ).trim();
    const sharedFallback = (envMap.TOKEN_ENCRYPTION_SECRET || "").trim();
    const hasLegacySharedFallback =
      sharedFallback.length >= MIN_SECRET_LENGTH && sharedFallback !== primarySecret;

    return {
      configured: true,
      primaryKeyId: ring.primary.keyId,
      previousKeyIds,
      hasLegacySharedFallback,
      totalReadableKeys: ring.all.length,
      error: null,
    };
  } catch (err) {
    return {
      configured: false,
      primaryKeyId: null,
      previousKeyIds: [],
      hasLegacySharedFallback: false,
      totalReadableKeys: 0,
      error: err instanceof Error ? err.message : "Keyring configuration invalid.",
    };
  }
}

export function encryptInstagramCredentials(
  payload: InstagramStoredCredentialsPayload,
  envMap: NodeJS.ProcessEnv = process.env
): { ciphertext: string; keyId: string; keyVersion: number } {
  const cleanAccessToken = (payload.accessToken || "").trim();
  if (!cleanAccessToken) {
    throw new Error("Cannot encrypt empty Instagram access token.");
  }
  const normalized: InstagramStoredCredentialsPayload = {
    accessToken: cleanAccessToken,
    ...(payload.refreshToken ? { refreshToken: payload.refreshToken.trim() } : {}),
    ...(payload.tokenType ? { tokenType: payload.tokenType } : {}),
    ...(Array.isArray(payload.grantedScopes)
      ? { grantedScopes: payload.grantedScopes }
      : {}),
    obtainedAt: payload.obtainedAt || new Date().toISOString(),
  };
  return encryptCredentialEnvelope(JSON.stringify(normalized), envMap);
}

/**
 * Unwraps either modern `v1.<keyId>.<payload>` JSON envelopes or legacy `enc$v1$...`
 * UTF-8 / base64-wrapped strings produced by earlier Biolio versions.
 */
export function decryptInstagramCredentials(
  input: {
    credentialsCiphertext?: string | null;
    legacyEncryptedBase64?: string | null;
  },
  envMap: NodeJS.ProcessEnv = process.env
): DecryptedCredentialResult {
  let rawEnvelope = (input.credentialsCiphertext || "").trim();
  if (!rawEnvelope && input.legacyEncryptedBase64) {
    const candidate = input.legacyEncryptedBase64.trim();
    if (
      candidate.startsWith(CREDENTIAL_VERSION_PREFIX + ".") ||
      candidate.startsWith(LEGACY_TOKEN_PREFIX)
    ) {
      rawEnvelope = candidate;
    } else {
      rawEnvelope = Buffer.from(candidate, "base64").toString("utf8").trim();
    }
  }

  if (!rawEnvelope) {
    throw new Error("Instagram credentials are missing or empty.");
  }

  const decrypted = decryptCredentialEnvelope(rawEnvelope, envMap);
  if (decrypted.wasLegacyFormat) {
    return {
      payload: { accessToken: decrypted.plaintext },
      keyId: decrypted.keyId,
      needsReencryption: true,
      wasLegacyFormat: true,
    };
  }

  const parsed = JSON.parse(decrypted.plaintext) as Partial<InstagramStoredCredentialsPayload>;
  if (!parsed || typeof parsed.accessToken !== "string" || !parsed.accessToken.trim()) {
    throw new Error("Decrypted Instagram credentials payload is missing accessToken.");
  }

  return {
    payload: {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken ?? null,
      tokenType: parsed.tokenType ?? null,
      grantedScopes: Array.isArray(parsed.grantedScopes)
        ? parsed.grantedScopes
        : undefined,
      obtainedAt: parsed.obtainedAt,
    },
    keyId: decrypted.keyId,
    needsReencryption: decrypted.needsReencryption,
    wasLegacyFormat: false,
  };
}

export function generateOAuthNonce(): { rawNonce: string; nonceHash: string } {
  const rawNonce = crypto.randomBytes(24).toString("base64url");
  return { rawNonce, nonceHash: hashOAuthNonce(rawNonce) };
}

export function hashOAuthNonce(rawNonce: string): string {
  return crypto
    .createHash("sha256")
    .update(`biolio:instadm:oauth-nonce:v1:${rawNonce.trim()}`, "utf8")
    .digest("hex");
}

export function signInstagramOAuthState(
  input: Omit<InstagramOAuthStatePayload, "exp"> & { ttlSeconds?: number },
  envMap: NodeJS.ProcessEnv = process.env
): string {
  if (input.loginProduct !== "sandbox" && input.loginProduct !== "instagram_login") {
    throw new Error(`Invalid Instagram OAuth loginProduct "${String(input.loginProduct)}".`);
  }
  const channelType = input.channelType ?? "instagram";
  if (channelType !== "instagram") {
    throw new Error(`Unsupported OAuth channelType "${String(channelType)}".`);
  }
  const operation =
    input.operation ?? (input.targetConnectionId ? "reconnect" : "connect");
  if (operation !== "connect" && operation !== "reconnect") {
    throw new Error(`Invalid OAuth operation "${String(operation)}".`);
  }
  if (operation === "connect" && input.targetConnectionId) {
    throw new Error("Connect operation cannot specify targetConnectionId.");
  }
  if (operation === "reconnect" && !input.targetConnectionId) {
    throw new Error("Reconnect operation requires targetConnectionId.");
  }
  if (
    input.sessionBindingHash !== undefined &&
    input.sessionBindingHash !== null &&
    !/^[0-9a-f]{64}$/i.test(input.sessionBindingHash)
  ) {
    throw new Error("Invalid sessionBindingHash for OAuth state.");
  }

  let validatedRedirect: string | null = null;
  if (input.redirectTo !== undefined && input.redirectTo !== null) {
    validatedRedirect = validateInstadmOAuthRedirectPath(input.redirectTo);
    if (!validatedRedirect) {
      throw new Error("INVALID_REDIRECT_PATH");
    }
  }

  const key = deriveOAuthStateSubkey(envMap);
  const ttlMs = Math.min(Math.max(input.ttlSeconds ?? 600, 60), 1800) * 1000;
  const payloadObj: Record<string, unknown> = {
    v: 2,
    w: input.workspaceId,
    u: input.userId,
    ch: channelType,
    op: operation,
    n: input.nonce,
    p: input.loginProduct,
    exp: Date.now() + ttlMs,
  };
  if (input.sessionBindingHash) payloadObj.s = input.sessionBindingHash;
  if (input.targetConnectionId) payloadObj.c = input.targetConnectionId;
  if (validatedRedirect) payloadObj.r = validatedRedirect;

  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", key)
    .update(payloadB64, "utf8")
    .digest("base64url");
  return `${payloadB64}.${sig}`;
}

export function verifyInstagramOAuthState(
  stateToken: string,
  envMap: NodeJS.ProcessEnv = process.env
): InstagramOAuthStatePayload | null {
  try {
    if (!stateToken || typeof stateToken !== "string") return null;
    const dotIdx = stateToken.indexOf(".");
    if (dotIdx <= 0 || dotIdx !== stateToken.lastIndexOf(".")) return null;
    const payloadB64 = stateToken.slice(0, dotIdx);
    const sig = stateToken.slice(dotIdx + 1);
    if (!payloadB64 || !sig) return null;

    const key = deriveOAuthStateSubkey(envMap);
    const expectedSig = crypto
      .createHmac("sha256", key)
      .update(payloadB64, "utf8")
      .digest("base64url");

    const bufActual = Buffer.from(sig, "utf8");
    const bufExpected = Buffer.from(expectedSig, "utf8");
    if (
      bufActual.length !== bufExpected.length ||
      !crypto.timingSafeEqual(bufActual, bufExpected)
    ) {
      return null;
    }

    const parsed = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as Record<string, unknown>;
    if (
      typeof parsed.w !== "string" ||
      !parsed.w ||
      typeof parsed.u !== "string" ||
      !parsed.u ||
      typeof parsed.n !== "string" ||
      !parsed.n ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp) ||
      Date.now() > parsed.exp
    ) {
      return null;
    }

    if (parsed.p !== "sandbox" && parsed.p !== "instagram_login") {
      return null;
    }
    const loginProduct = parsed.p;

    if (parsed.ch !== undefined && parsed.ch !== "instagram") {
      return null;
    }
    const channelType = "instagram" as const;

    const targetConnectionId =
      typeof parsed.c === "string" && parsed.c ? parsed.c : null;

    let operation: "connect" | "reconnect" | undefined;
    if (parsed.op !== undefined) {
      if (parsed.op !== "connect" && parsed.op !== "reconnect") return null;
      if (parsed.op === "connect" && targetConnectionId) return null;
      if (parsed.op === "reconnect" && !targetConnectionId) return null;
      operation = parsed.op;
    }

    let sessionBindingHash: string | null = null;
    if (parsed.s !== undefined) {
      if (typeof parsed.s !== "string" || !/^[0-9a-f]{64}$/i.test(parsed.s)) {
        return null;
      }
      sessionBindingHash = parsed.s;
    }

    let redirectTo: string | null = null;
    if (parsed.r !== undefined && parsed.r !== null) {
      if (typeof parsed.r !== "string") return null;
      redirectTo = validateInstadmOAuthRedirectPath(parsed.r);
      if (!redirectTo) return null;
    }

    return {
      workspaceId: parsed.w,
      userId: parsed.u,
      sessionBindingHash,
      channelType,
      operation,
      nonce: parsed.n,
      loginProduct,
      targetConnectionId,
      redirectTo,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function redactSensitiveText(input: string): string {
  return String(input || "")
    .replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]")
    .replace(/client_secret=[^&\s"']+/gi, "client_secret=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .slice(0, 500);
}
