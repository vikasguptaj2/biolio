/**
 * Pure per-account token refresh & key-rotation execution logic (`node --test` safe).
 * Zero `server-only` or runtime `.ts` imports so both Next/TypeScript and Node 24
 * strip-types load it identically.
 */

import type {
  ChannelProvider,
  InstadmProviderMode,
} from "../providers/types";

export const DEFAULT_TOKEN_EXPIRING_SOON_MS = 10 * 24 * 60 * 60 * 1000;

export interface TokenRefreshCandidateInput {
  id: string;
  workspaceId: string;
  providerMode: string;
  status: string;
  disconnectedAt: string | null;
  hasCredentials: boolean;
  credentialsCiphertext: string | null;
  legacyEncryptedBase64: string | null;
  tokenExpiresAt: string | null;
  tokenVersion: number;
  grantedScopes: string[];
  consecutiveFailures: number;
}

export interface UnwrappedCredentialResult {
  payload: {
    accessToken: string;
    refreshToken?: string | null;
    grantedScopes?: string[];
  };
  needsReencryption: boolean;
}

export interface TokenRefreshCandidateDeps {
  nodeEnv: string;
  nowMs?: () => number;
  expiringSoonMs?: number;
  rotationOnly?: boolean;
  decryptCredentials: (input: {
    credentialsCiphertext?: string | null;
    legacyEncryptedBase64?: string | null;
  }) => UnwrappedCredentialResult;
  encryptCredentials: (payload: {
    accessToken: string;
    refreshToken?: string | null;
    grantedScopes?: string[];
  }) => { ciphertext: string; keyId: string; keyVersion: number };
  getProvider: (mode: InstadmProviderMode) => ChannelProvider;
  rotateCredentials: (params: {
    connectionId: string;
    expectedTokenVersion: number;
    ciphertext: string;
    keyId: string;
    keyVersion: number;
    tokenExpiresAt: string | null;
    markRefreshed: boolean;
  }) => Promise<{ ok: boolean; code?: string | null }>;
  recordFailure: (params: {
    connectionId: string;
    expectedTokenVersion: number;
    errorCode: string;
    errorCategory: string;
    errorMessage: string;
    isAuthFailure: boolean;
    retryAfterSeconds?: number | null;
  }) => Promise<{ ok: boolean; code?: string | null }>;
}

export type TokenRefreshCandidateOutcome =
  | { outcome: "skipped"; reason: string }
  | { outcome: "rotated"; refreshed: boolean; reencrypted: boolean }
  | { outcome: "expired" }
  | { outcome: "backed_off"; retryAfterSeconds: number | null; errorCode: string }
  | { outcome: "conflict"; code: string }
  | { outcome: "failed"; errorCode: string };

function parseProviderModeStrictLocal(raw: string): InstadmProviderMode | null {
  if (raw === "sandbox" || raw === "live") return raw;
  return null;
}

interface ProviderErrorShape {
  kind: string;
  code: string;
  message: string;
  retryAfterSeconds?: number | null;
}

function asProviderErrorShape(err: unknown): ProviderErrorShape | null {
  if (!err || typeof err !== "object") return null;
  const obj = err as Record<string, unknown>;
  if (
    typeof obj.kind === "string" &&
    typeof obj.code === "string" &&
    typeof obj.message === "string" &&
    (err instanceof Error || obj.name === "ProviderError")
  ) {
    return {
      kind: obj.kind,
      code: obj.code,
      message: obj.message,
      retryAfterSeconds:
        typeof obj.retryAfterSeconds === "number" ? obj.retryAfterSeconds : null,
    };
  }
  return null;
}

export function computeTokenRefreshBackoffSeconds(
  consecutiveFailures: number,
  isRateLimit: boolean,
  retryAfterSeconds?: number | null
): number {
  const safeFailures = Math.min(Math.max(0, Math.trunc(consecutiveFailures)), 6);
  const expSeconds = 300 * 2 ** safeFailures;
  const minFloor = isRateLimit ? 900 : 300;
  const retryFloor =
    typeof retryAfterSeconds === "number" && Number.isFinite(retryAfterSeconds)
      ? Math.max(0, Math.trunc(retryAfterSeconds))
      : 0;
  return Math.min(86400, Math.max(minFloor, retryFloor, expSeconds));
}

export async function executeTokenRefreshCandidateCore(
  candidate: TokenRefreshCandidateInput,
  deps: TokenRefreshCandidateDeps
): Promise<TokenRefreshCandidateOutcome> {
  if (
    candidate.disconnectedAt !== null ||
    candidate.status !== "connected" ||
    !candidate.hasCredentials
  ) {
    return {
      outcome: "skipped",
      reason:
        candidate.status === "revoked"
          ? "CONNECTION_REVOKED"
          : "CONNECTION_NOT_ELIGIBLE",
    };
  }

  let unwrapped: UnwrappedCredentialResult;
  try {
    unwrapped = deps.decryptCredentials({
      credentialsCiphertext: candidate.credentialsCiphertext,
      legacyEncryptedBase64: candidate.legacyEncryptedBase64,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Credential unwrap failed.";
    await deps
      .recordFailure({
        connectionId: candidate.id,
        expectedTokenVersion: candidate.tokenVersion,
        errorCode: "CREDENTIAL_DECRYPT_FAILED",
        errorCategory: "encryption",
        errorMessage: message.slice(0, 480),
        isAuthFailure: false,
      })
      .catch(() => {});
    return { outcome: "failed", errorCode: "CREDENTIAL_DECRYPT_FAILED" };
  }

  const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
  const expiringWindow = deps.expiringSoonMs ?? DEFAULT_TOKEN_EXPIRING_SOON_MS;
  const isExpiring =
    !deps.rotationOnly &&
    candidate.tokenExpiresAt !== null &&
    Date.parse(candidate.tokenExpiresAt) <= nowMs + expiringWindow;

  if (!isExpiring && !unwrapped.needsReencryption) {
    return { outcome: "skipped", reason: "NOT_EXPIRING_OR_ROTATING" };
  }

  const rowMode = parseProviderModeStrictLocal(candidate.providerMode);
  if (!rowMode) {
    return { outcome: "failed", errorCode: "INVALID_PROVIDER_MODE" };
  }
  if (rowMode === "sandbox" && deps.nodeEnv === "production") {
    return { outcome: "failed", errorCode: "SANDBOX_FORBIDDEN_IN_PRODUCTION" };
  }

  let nextAccessToken = unwrapped.payload.accessToken;
  let nextExpiresAt = candidate.tokenExpiresAt
    ? new Date(candidate.tokenExpiresAt)
    : null;
  let didProviderRefresh = false;

  if (isExpiring) {
    const provider = deps.getProvider(rowMode);
    try {
      const refreshedRes = await provider.refreshCredentials(unwrapped.payload);
      nextAccessToken = refreshedRes.credentials.accessToken;
      nextExpiresAt = refreshedRes.expiresAt;
      didProviderRefresh = true;
    } catch (err) {
      const provErr = asProviderErrorShape(err);
      if (provErr && provErr.kind === "auth") {
        const failRes = await deps.recordFailure({
          connectionId: candidate.id,
          expectedTokenVersion: candidate.tokenVersion,
          errorCode: provErr.code,
          errorCategory: "auth",
          errorMessage: provErr.message,
          isAuthFailure: true,
        });
        if (
          !failRes.ok &&
          (failRes.code === "VERSION_CONFLICT" ||
            failRes.code === "CONNECTION_REVOKED")
        ) {
          return { outcome: "conflict", code: failRes.code };
        }
        return { outcome: "expired" };
      }

      const isRateLimit = provErr?.kind === "rate_limited";
      const errCode = provErr?.code ?? "TOKEN_REFRESH_TRANSIENT_ERROR";
      const errCategory = provErr?.kind ?? "transient";
      const errMsg =
        err instanceof Error ? err.message : "Token refresh call failed.";
      const retrySecs = provErr?.retryAfterSeconds ?? null;
      const computedBackoff = computeTokenRefreshBackoffSeconds(
        candidate.consecutiveFailures,
        isRateLimit,
        retrySecs
      );

      const failRes = await deps.recordFailure({
        connectionId: candidate.id,
        expectedTokenVersion: candidate.tokenVersion,
        errorCode: errCode,
        errorCategory: errCategory,
        errorMessage: errMsg,
        isAuthFailure: false,
        retryAfterSeconds: computedBackoff,
      });
      if (
        !failRes.ok &&
        (failRes.code === "VERSION_CONFLICT" ||
          failRes.code === "CONNECTION_REVOKED")
      ) {
        return { outcome: "conflict", code: failRes.code };
      }
      return {
        outcome: "backed_off",
        retryAfterSeconds: computedBackoff,
        errorCode: errCode,
      };
    }
  }

  const nextEnvelope = deps.encryptCredentials({
    accessToken: nextAccessToken,
    refreshToken: unwrapped.payload.refreshToken ?? null,
    grantedScopes: unwrapped.payload.grantedScopes ?? candidate.grantedScopes,
  });

  const rotateRes = await deps.rotateCredentials({
    connectionId: candidate.id,
    expectedTokenVersion: candidate.tokenVersion,
    ciphertext: nextEnvelope.ciphertext,
    keyId: nextEnvelope.keyId,
    keyVersion: nextEnvelope.keyVersion,
    tokenExpiresAt: nextExpiresAt?.toISOString() ?? null,
    markRefreshed: didProviderRefresh,
  });

  if (!rotateRes.ok) {
    if (
      rotateRes.code === "VERSION_CONFLICT" ||
      rotateRes.code === "CONNECTION_REVOKED" ||
      rotateRes.code === "CONNECTION_DISCONNECTED"
    ) {
      return { outcome: "conflict", code: rotateRes.code };
    }
    return { outcome: "failed", errorCode: rotateRes.code ?? "ROTATE_FAILED" };
  }

  return {
    outcome: "rotated",
    refreshed: didProviderRefresh,
    reencrypted: unwrapped.needsReencryption,
  };
}
