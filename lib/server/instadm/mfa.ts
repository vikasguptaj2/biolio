import "server-only";
import type { User } from "@supabase/supabase-js";
import { sha256Hex } from "@/lib/admin-auth";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import {
  buildCreatorRecoveryHashCandidates,
  generateCreatorRecoveryCodesWithSecret,
  hashCreatorRecoveryCodeWithSecret,
  normalizeRecoveryCode,
  resolveCreatorRecoverySecretsFromEnv,
  verifyOAuthCurrentSessionReauth,
} from "@/lib/instadm/recovery-codes";
import type { JwtAmrEntry } from "@/lib/recovery-marker";
import { RouteAccessError } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPublicClient } from "@/lib/supabase/public";

export { normalizeRecoveryCode };

function requireRecoverySecret(): string {
  try {
    return resolveCreatorRecoverySecretsFromEnv(process.env).primary;
  } catch {
    throw new RouteAccessError(
      503,
      "SECURITY_CONFIG_UNAVAILABLE",
      "Two-factor recovery security secret is not configured cleanly on this server."
    );
  }
}

export function assertCreatorRecoveryConfigured(): void {
  void requireRecoverySecret();
}

export function hashCreatorRecoveryCode(
  userId: string,
  rawCode: string,
  overrideSecret?: string
): string {
  return hashCreatorRecoveryCodeWithSecret(
    userId,
    rawCode,
    overrideSecret || requireRecoverySecret()
  );
}

export function buildCreatorRecoveryCodeHashesForVerification(
  userId: string,
  rawCode: string
): string[] {
  try {
    return buildCreatorRecoveryHashCandidates(userId, rawCode, process.env);
  } catch {
    throw new RouteAccessError(
      503,
      "SECURITY_CONFIG_UNAVAILABLE",
      "Two-factor recovery security secret is not configured cleanly on this server."
    );
  }
}

export function generateCreatorRecoveryCodes(
  userId: string,
  overrideSecret?: string
): { codes: string[]; hashes: string[] } {
  return generateCreatorRecoveryCodesWithSecret(
    userId,
    overrideSecret || requireRecoverySecret()
  );
}

export async function verifyCreatorReauthentication(params: {
  user: User;
  currentPassword?: string;
  sessionId?: string | null;
  sessionAmr?: JwtAmrEntry[];
  nowMs?: number;
}): Promise<void> {
  const { user, currentPassword } = params;
  const hasPasswordIdentity = Boolean(
    user.identities?.some((identity) => identity.provider === "email")
  );

  if (hasPasswordIdentity) {
    if (!currentPassword || currentPassword.length > 512) {
      throw new RouteAccessError(
        422,
        "CURRENT_PASSWORD_REQUIRED",
        "Enter your current password to verify this security change."
      );
    }
    const email = user.email;
    if (!email) {
      throw new RouteAccessError(
        409,
        "EMAIL_MISSING",
        "Verified email identity required for reauthentication."
      );
    }
    const verifier = createPublicClient();
    let ephemeralSignedIn = false;
    try {
      const { data, error } = await verifier.auth.signInWithPassword({
        email,
        password: currentPassword,
      });
      ephemeralSignedIn = Boolean(data?.session);
      if (authTemporarilyUnavailable(error)) {
        throw new RouteAccessError(
          503,
          "AUTHORIZATION_UNAVAILABLE",
          "Could not verify current password right now. Please retry."
        );
      }
      if (error || !data.user || data.user.id !== user.id) {
        throw new RouteAccessError(
          401,
          "INVALID_CURRENT_PASSWORD",
          "Current password is incorrect."
        );
      }
    } finally {
      if (ephemeralSignedIn) {
        await verifier.auth.signOut({ scope: "local" }).catch(() => undefined);
      }
    }
    return;
  }

  // OAuth-only creators MUST present current-session AMR reauthentication freshness (< 10 min);
  // never rely on account-wide `user.last_sign_in_at` which another session could refresh.
  const reauthCheck = verifyOAuthCurrentSessionReauth({
    sessionId: params.sessionId,
    amrEntries: params.sessionAmr,
    nowMs: params.nowMs,
  });
  if (!reauthCheck.ok) {
    throw new RouteAccessError(
      403,
      "REAUTH_REQUIRED",
      "For your security, sign out and sign back in with Google in this session (or set a password) within the last 10 minutes before modifying two-factor authentication."
    );
  }
}

export async function consumeCreatorMfaReplayGuard(
  userId: string,
  code: string
): Promise<boolean> {
  const adminDb = createAdminClient();
  const codeHash = sha256Hex(`totp:${userId}:${code.trim()}`);
  const { data, error } = await adminDb.rpc("instadm_consume_mfa_code", {
    p_user_id: userId,
    p_code_hash: codeHash,
    p_window_seconds: 120,
  });
  if (error) {
    throw new RouteAccessError(
      503,
      "MFA_UNAVAILABLE",
      "Two-factor replay verification is temporarily unavailable."
    );
  }
  return data === true;
}

export async function insertCreatorSecurityAudit(params: {
  userId: string;
  eventType: string;
  endpoint: string;
  ip: string;
  severity?: "low" | "medium" | "high" | "critical";
  details?: Record<string, string | number | boolean | null>;
}) {
  const adminDb = createAdminClient();
  await adminDb.from("security_events").insert({
    event_type: params.eventType,
    actor_user_id: params.userId,
    ip_hmac: sha256Hex(params.ip),
    endpoint: params.endpoint,
    severity: params.severity || "medium",
    details: params.details || {},
  });
}

export async function getCreatorSecuritySummary(userId: string): Promise<{
  mfaEnabled: boolean;
  mfaEnabledAt: string | null;
  remainingRecoveryCodes: number;
  recoveryInProgress: boolean;
  recoveryStage: string;
}> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_creator_security", {
    p_user_id: userId,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return {
      mfaEnabled: false,
      mfaEnabledAt: null,
      remainingRecoveryCodes: 0,
      recoveryInProgress: false,
      recoveryStage: "idle",
    };
  }
  const raw = data as Record<string, unknown>;
  return {
    mfaEnabled: raw.mfa_enabled === true,
    mfaEnabledAt:
      typeof raw.mfa_enabled_at === "string" ? raw.mfa_enabled_at : null,
    remainingRecoveryCodes:
      typeof raw.remaining_recovery_codes === "number"
        ? raw.remaining_recovery_codes
        : 0,
    recoveryInProgress: raw.recovery_in_progress === true,
    recoveryStage:
      typeof raw.recovery_stage === "string" ? raw.recovery_stage : "idle",
  };
}

/**
 * Fail-closed guard preventing concurrent MFA mutations (`enroll`, `confirm`,
 * `disable`, or recovery-code regeneration) while a backup-code recovery lease
 * is active or awaiting finalization.
 */
export async function assertNoActiveMfaRecovery(userId: string): Promise<void> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_creator_security", {
    p_user_id: userId,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new RouteAccessError(
      503,
      "MFA_UNAVAILABLE",
      "Security state verification is temporarily unavailable. Please retry."
    );
  }
  const raw = data as Record<string, unknown>;
  if (raw.recovery_in_progress === true) {
    throw new RouteAccessError(
      409,
      "MFA_RECOVERY_IN_PROGRESS",
      "Two-factor recovery is currently in progress. Wait a few seconds and retry."
    );
  }
}
