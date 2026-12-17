/**
 * Pure server environment parsing & Instadm configuration validation helpers.
 * Imported by `lib/server/config/env.ts` (which adds the `server-only` guard)
 * and tested directly under `node --test`.
 */

export interface PublicEnvConfig {
  NEXT_PUBLIC_SITE_URL: string;
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY: string;
}

export interface ServerEnvConfig extends PublicEnvConfig {
  SUPABASE_SERVICE_ROLE_KEY: string;
  ADMIN_EMAIL: string;
  ADMIN_PASSWORD_HASH: string;
  ADMIN_SESSION_SECRET: string;
  ADMIN_SESSION_EPOCH: number;
  ADMIN_IP_ALLOWLIST: string[];
  TOKEN_ENCRYPTION_SECRET: string;
  OAUTH_STATE_SECRET: string;
  CREATOR_MFA_RECOVERY_SECRET: string;
  CREATOR_MFA_RECOVERY_KEYS_PREVIOUS: string[];
  INSTAGRAM_TOKEN_ENCRYPTION_KEY: string;
  INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS: string[];
  INSTAGRAM_OAUTH_STATE_SECRET: string;
  COUPON_HASH_PEPPER: string;
  INSTAGRAM_APP_ID: string;
  INSTAGRAM_APP_SECRET: string;
  INSTAGRAM_REDIRECT_URI: string;
  META_APP_ID: string;
  META_APP_SECRET: string;
  META_GRAPH_API_VERSION: string;
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: string;
  INSTAGRAM_SANDBOX: boolean;
  INSTADM_MODE: string;
  LIVE_AUTOMATION_ENABLED: boolean;
  RAZORPAY_KEY_ID: string;
  RAZORPAY_KEY_SECRET: string;
  RAZORPAY_WEBHOOK_SECRET: string;
  CLOUDINARY_CLOUD_NAME: string;
  CLOUDINARY_API_KEY: string;
  CLOUDINARY_API_SECRET: string;
  CRON_SECRET: string;
  VISITOR_HASH_SALT: string;
}

export interface InstadmProviderEnvConfig {
  nodeEnv: string;
  instagramAppId: string;
  instagramAppSecret: string;
  instagramRedirectUri: string | null;
  webhookVerifyToken: string;
  graphApiVersion: string;
  tokenEncryptionKey: string;
  previousTokenEncryptionKeys: string[];
  oauthStateSecret: string;
  sandboxFlagRequested: boolean;
  instadmModeRaw: string;
  liveAutomationEnabled: boolean;
  hasInstagramAppConfig: boolean;
}

const GRAPH_VERSION_RE = /^v\d+\.\d+$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function getPublicEnv(envMap: NodeJS.ProcessEnv = process.env): PublicEnvConfig {
  return {
    NEXT_PUBLIC_SITE_URL: (
      envMap.NEXT_PUBLIC_SITE_URL || "https://biolio.site"
    ).replace(/\/+$/, ""),
    NEXT_PUBLIC_SUPABASE_URL: envMap.NEXT_PUBLIC_SUPABASE_URL || "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      envMap.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      envMap.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      "",
  };
}

export function normalizeGraphApiVersion(rawVersion?: string): string {
  const cleaned = (rawVersion || "v24.0").trim();
  if (!GRAPH_VERSION_RE.test(cleaned)) {
    throw new Error(
      `Invalid META_GRAPH_API_VERSION "${cleaned}". Expected format v<major>.<minor> (e.g. v24.0).`
    );
  }
  return cleaned;
}

function parseCsvList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function parseValidatedRedirectUri(
  rawUri: string | undefined,
  nodeEnv: string | undefined
): string | null {
  const cleaned = (rawUri || "").trim();
  if (!cleaned) return null;
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error("INSTAGRAM_REDIRECT_URI must be a valid URL.");
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw new Error("INSTAGRAM_REDIRECT_URI must not include credentials or fragments.");
  }
  if (parsed.protocol === "https:") {
    return parsed.toString();
  }
  if (
    parsed.protocol === "http:" &&
    nodeEnv !== "production" &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  ) {
    return parsed.toString();
  }
  throw new Error(
    "INSTAGRAM_REDIRECT_URI must use HTTPS (loopback HTTP allowed only outside production)."
  );
}

export function getInstadmProviderEnv(
  envMap: NodeJS.ProcessEnv = process.env
): InstadmProviderEnvConfig {
  const nodeEnv = (envMap.NODE_ENV || "development").trim().toLowerCase();
  const sandboxRaw = (envMap.INSTAGRAM_SANDBOX || "").trim().toLowerCase();
  const sandboxFlagRequested = sandboxRaw === "true" || sandboxRaw === "1";

  if (nodeEnv === "production" && sandboxFlagRequested) {
    throw new Error(
      "CONFIGURATION_ERROR: INSTAGRAM_SANDBOX cannot be enabled when NODE_ENV=production."
    );
  }

  // Instagram API with Instagram Login requires the Instagram App ID & Secret;
  // check INSTAGRAM_APP_* before general META_APP_* to prevent Facebook App ID mismatch.
  const instagramAppId = (
    envMap.INSTAGRAM_APP_ID ||
    envMap.META_APP_ID ||
    ""
  ).trim();
  const instagramAppSecret = (
    envMap.INSTAGRAM_APP_SECRET ||
    envMap.META_APP_SECRET ||
    ""
  ).trim();

  const tokenEncryptionKey = (
    envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEY ||
    envMap.TOKEN_ENCRYPTION_SECRET ||
    ""
  ).trim();

  const oauthStateSecret = (
    envMap.INSTAGRAM_OAUTH_STATE_SECRET ||
    envMap.OAUTH_STATE_SECRET ||
    ""
  ).trim();

  const graphApiVersion = normalizeGraphApiVersion(
    envMap.META_GRAPH_API_VERSION || envMap.META_GRAPH_VERSION
  );
  const instagramRedirectUri = parseValidatedRedirectUri(
    envMap.INSTAGRAM_REDIRECT_URI,
    nodeEnv
  );

  return {
    nodeEnv,
    instagramAppId,
    instagramAppSecret,
    instagramRedirectUri,
    webhookVerifyToken: (envMap.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || "").trim(),
    graphApiVersion,
    tokenEncryptionKey,
    previousTokenEncryptionKeys: parseCsvList(
      envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS
    ),
    oauthStateSecret,
    sandboxFlagRequested,
    instadmModeRaw: (envMap.INSTADM_MODE || "").trim().toLowerCase(),
    liveAutomationEnabled:
      (envMap.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    hasInstagramAppConfig: Boolean(instagramAppId && instagramAppSecret),
  };
}

export function getServerEnv(envMap: NodeJS.ProcessEnv = process.env): ServerEnvConfig {
  const pub = getPublicEnv(envMap);
  const rawAllowlist = envMap.ADMIN_IP_ALLOWLIST || "";
  const instagramAppId = (envMap.INSTAGRAM_APP_ID || envMap.META_APP_ID || "").trim();
  const instagramAppSecret = (
    envMap.INSTAGRAM_APP_SECRET ||
    envMap.META_APP_SECRET ||
    ""
  ).trim();

  return {
    ...pub,
    SUPABASE_SERVICE_ROLE_KEY: envMap.SUPABASE_SERVICE_ROLE_KEY || "",
    ADMIN_EMAIL: (envMap.ADMIN_EMAIL || "").trim().toLowerCase(),
    ADMIN_PASSWORD_HASH: (envMap.ADMIN_PASSWORD_HASH || "").trim(),
    ADMIN_SESSION_SECRET: envMap.ADMIN_SESSION_SECRET || "",
    ADMIN_SESSION_EPOCH: Number(envMap.ADMIN_SESSION_EPOCH || "1") || 1,
    ADMIN_IP_ALLOWLIST: parseCsvList(rawAllowlist),
    TOKEN_ENCRYPTION_SECRET: envMap.TOKEN_ENCRYPTION_SECRET || "",
    OAUTH_STATE_SECRET: envMap.OAUTH_STATE_SECRET || "",
    CREATOR_MFA_RECOVERY_SECRET: (
      envMap.CREATOR_MFA_RECOVERY_SECRET || ""
    ).trim(),
    CREATOR_MFA_RECOVERY_KEYS_PREVIOUS: parseCsvList(
      envMap.CREATOR_MFA_RECOVERY_KEYS_PREVIOUS
    ),
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: (
      envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEY ||
      envMap.TOKEN_ENCRYPTION_SECRET ||
      ""
    ).trim(),
    INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS: parseCsvList(
      envMap.INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS
    ),
    INSTAGRAM_OAUTH_STATE_SECRET: (
      envMap.INSTAGRAM_OAUTH_STATE_SECRET ||
      envMap.OAUTH_STATE_SECRET ||
      ""
    ).trim(),
    COUPON_HASH_PEPPER: envMap.COUPON_HASH_PEPPER || "",
    INSTAGRAM_APP_ID: instagramAppId,
    INSTAGRAM_APP_SECRET: instagramAppSecret,
    INSTAGRAM_REDIRECT_URI: (envMap.INSTAGRAM_REDIRECT_URI || "").trim(),
    META_APP_ID: instagramAppId,
    META_APP_SECRET: instagramAppSecret,
    META_GRAPH_API_VERSION: GRAPH_VERSION_RE.test(
      (envMap.META_GRAPH_API_VERSION || "v24.0").trim()
    )
      ? (envMap.META_GRAPH_API_VERSION || "v24.0").trim()
      : "v24.0",
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: (
      envMap.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || ""
    ).trim(),
    INSTAGRAM_SANDBOX:
      (envMap.INSTAGRAM_SANDBOX || "").trim().toLowerCase() === "true",
    INSTADM_MODE: (envMap.INSTADM_MODE || "").trim().toLowerCase(),
    LIVE_AUTOMATION_ENABLED:
      (envMap.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
    RAZORPAY_KEY_ID: envMap.RAZORPAY_KEY_ID || "",
    RAZORPAY_KEY_SECRET: envMap.RAZORPAY_KEY_SECRET || "",
    RAZORPAY_WEBHOOK_SECRET: envMap.RAZORPAY_WEBHOOK_SECRET || "",
    CLOUDINARY_CLOUD_NAME:
      envMap.CLOUDINARY_CLOUD_NAME ||
      envMap.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME ||
      "",
    CLOUDINARY_API_KEY: envMap.CLOUDINARY_API_KEY || "",
    CLOUDINARY_API_SECRET: envMap.CLOUDINARY_API_SECRET || "",
    CRON_SECRET: envMap.CRON_SECRET || "",
    VISITOR_HASH_SALT: envMap.VISITOR_HASH_SALT || "",
  };
}
