import crypto from "node:crypto";

export interface CloudinaryConfig {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
}

export interface CloudinaryDestroyResult {
  ok: boolean;
  result?: string;
  skipped?: boolean;
  reason?: string;
}

const DEFAULT_CLOUDINARY_FOLDER_PREFIX = "biolio/workspaces";
const SAFE_FOLDER_PREFIX = /^[a-z0-9][a-z0-9/_-]{1,120}$/i;

export const BIO_MEDIA_PURPOSES = [
  "avatar",
  "cover",
  "gallery",
  "blog_cover",
  "collab_logo",
] as const;

export const INSTADM_MEDIA_PURPOSES = [
  "instadm_card",
  "instadm_attachment",
] as const;

export type BioMediaPurpose = (typeof BIO_MEDIA_PURPOSES)[number];
export type InstadmMediaPurpose = (typeof INSTADM_MEDIA_PURPOSES)[number];

export function isBioMediaPurpose(value: string): value is BioMediaPurpose {
  return (BIO_MEDIA_PURPOSES as readonly string[]).includes(value);
}

export function isInstadmMediaPurpose(value: string): value is InstadmMediaPurpose {
  return (INSTADM_MEDIA_PURPOSES as readonly string[]).includes(value);
}

export function resolveCloudinaryFolderPrefix(
  env: Record<string, string | undefined> = process.env,
): string {
  const raw = (env.CLOUDINARY_FOLDER_PREFIX || "").trim().replace(/^\/+|\/+$/g, "");
  if (!raw) return DEFAULT_CLOUDINARY_FOLDER_PREFIX;
  if (!SAFE_FOLDER_PREFIX.test(raw) || raw.includes("..") || raw.includes("//")) {
    throw new Error("Invalid CLOUDINARY_FOLDER_PREFIX configuration.");
  }
  return raw;
}

export function cloudinaryWorkspaceFolder(
  workspaceId: string,
  purpose: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const prefix = resolveCloudinaryFolderPrefix(env);
  if (isInstadmMediaPurpose(purpose)) {
    return `${prefix}/${workspaceId}/instadm/${purpose}`;
  }
  return `${prefix}/${workspaceId}/${purpose}`;
}

export function cloudinaryAssetPublicId(
  workspaceId: string,
  purpose: string,
  assetId: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return `${cloudinaryWorkspaceFolder(workspaceId, purpose, env)}/asset_${assetId.replaceAll("-", "")}`;
}

export function getCloudinaryConfig(
  env: Record<string, string | undefined> = process.env,
): CloudinaryConfig | null {
  const cloudName = (env.CLOUDINARY_CLOUD_NAME || env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (env.CLOUDINARY_API_SECRET || "").trim();
  if (!cloudName || !apiKey || !apiSecret) return null;
  return { cloudName, apiKey, apiSecret };
}

export function signCloudinaryParams(
  params: Record<string, string | number | boolean>,
  apiSecret: string,
): string {
  const serialized = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return crypto.createHash("sha1").update(`${serialized}${apiSecret}`).digest("hex");
}

export function buildCloudinaryAuthenticatedDeliveryUrl(
  cloudName: string,
  apiSecret: string,
  publicId: string,
  format: string,
): string {
  const path = `${publicId}.${format}`;
  const signature = crypto
    .createHash("sha1")
    .update(path + apiSecret)
    .digest("base64url")
    .slice(0, 8);
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  return `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/image/authenticated/s--${signature}--/${encodedPath}`;
}

export async function destroyCloudinaryAuthenticatedAsset(
  publicId: string,
  options: {
    fetchImpl?: typeof fetch;
    env?: Record<string, string | undefined>;
    timeoutMs?: number;
    nowSeconds?: number;
    maxAttempts?: number;
    retryDelayMs?: number;
    deadlineMs?: number;
  } = {},
): Promise<CloudinaryDestroyResult> {
  const config = getCloudinaryConfig(options.env);
  if (!config) {
    return { ok: false, skipped: true, reason: "CLOUDINARY_NOT_CONFIGURED" };
  }
  const cleanPublicId = publicId.trim();
  if (!cleanPublicId || cleanPublicId.includes("..")) {
    return { ok: false, reason: "INVALID_PUBLIC_ID" };
  }

  const timestamp = String(options.nowSeconds ?? Math.floor(Date.now() / 1000));
  const signature = signCloudinaryParams(
    {
      invalidate: "true",
      public_id: cleanPublicId,
      timestamp,
      type: "authenticated",
    },
    config.apiSecret,
  );

  const form = new URLSearchParams({
    public_id: cleanPublicId,
    type: "authenticated",
    invalidate: "true",
    timestamp,
    api_key: config.apiKey,
    signature,
  });

  const fetchImpl = options.fetchImpl ?? fetch;
  const maxAttempts = Math.max(1, options.maxAttempts ?? (options.fetchImpl ? 1 : 4));
  const baseDelayMs = Math.max(0, options.retryDelayMs ?? (options.fetchImpl ? 0 : 350));
  let lastFailure: CloudinaryDestroyResult = { ok: false, reason: "CLOUDINARY_NETWORK_ERROR" };

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const perAttemptTimeoutMs = options.timeoutMs ?? 8_000;
    const remainingBeforeAttemptMs =
      options.deadlineMs !== undefined ? options.deadlineMs - Date.now() : undefined;
    if (remainingBeforeAttemptMs !== undefined && remainingBeforeAttemptMs <= 0) {
      return { ok: false, reason: "DEADLINE_EXCEEDED" };
    }
    const effectiveTimeoutMs =
      remainingBeforeAttemptMs !== undefined
        ? Math.max(1, Math.min(perAttemptTimeoutMs, remainingBeforeAttemptMs))
        : perAttemptTimeoutMs;

    try {
      const response = await fetchImpl(
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/image/destroy`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: form.toString(),
          cache: "no-store",
          signal: AbortSignal.timeout(effectiveTimeoutMs),
        },
      );
      const payload = await response.json().catch(() => null) as { result?: unknown } | null;
      const outcome = typeof payload?.result === "string" ? payload.result : "";
      if (response.ok && (outcome === "ok" || outcome === "not found")) {
        return { ok: true, result: outcome };
      }

      lastFailure = {
        ok: false,
        result: outcome || `http_${response.status}`,
        reason: "CLOUDINARY_DESTROY_REJECTED",
      };
      const isTransientStatus =
        response.status === 420 || response.status === 429 || response.status >= 500;
      if (!isTransientStatus || attempt >= maxAttempts) {
        if (!options.fetchImpl) {
          console.warn("[cloudinary] destroy rejected", { status: response.status, attempt });
        }
        return lastFailure;
      }
    } catch (error) {
      const abortedByDeadline =
        options.deadlineMs !== undefined &&
        (Date.now() >= options.deadlineMs - 5 ||
          (remainingBeforeAttemptMs !== undefined &&
            remainingBeforeAttemptMs <= perAttemptTimeoutMs &&
            error instanceof Error &&
            (error.name === "TimeoutError" || error.name === "AbortError")));
      if (abortedByDeadline) {
        return { ok: false, reason: "DEADLINE_EXCEEDED" };
      }

      lastFailure = { ok: false, reason: "CLOUDINARY_NETWORK_ERROR" };
      if (attempt >= maxAttempts) {
        if (!options.fetchImpl) {
          const errName = error instanceof Error ? error.name : "UnknownError";
          const causeCode =
            error instanceof Error &&
            error.cause &&
            typeof error.cause === "object" &&
            "code" in error.cause
              ? String((error.cause as { code?: unknown }).code || "")
              : "";
          console.warn("[cloudinary] destroy network failure", {
            attempt,
            errName,
            ...(causeCode ? { causeCode } : {}),
          });
        }
        return lastFailure;
      }
    }

    if (attempt < maxAttempts) {
      const delayMs = baseDelayMs * attempt;
      if (options.deadlineMs !== undefined) {
        const remainingAfterFailureMs = options.deadlineMs - Date.now();
        if (remainingAfterFailureMs <= 0 || remainingAfterFailureMs <= delayMs) {
          return { ok: false, reason: "DEADLINE_EXCEEDED" };
        }
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  return lastFailure;
}
