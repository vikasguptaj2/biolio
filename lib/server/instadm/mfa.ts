import "server-only";
import type { User } from "@supabase/supabase-js";
import { sha256Hex } from "@/lib/admin-auth";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import {
  generateCreatorRecoveryCodesWithSecret,
  hashCreatorRecoveryCodeWithSecret,
  normalizeRecoveryCode,
} from "@/lib/instadm/recovery-codes";
import { getServerEnv } from "@/lib/server/config/env";
import { RouteAccessError } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPublicClient } from "@/lib/supabase/public";

const OAUTH_REAUTH_WINDOW_MS = 10 * 60 * 1000;

export { normalizeRecoveryCode };

function requireRecoveryPepper(): string {
  const env = getServerEnv();
  const secret =
    env.TOKEN_ENCRYPTION_SECRET ||
    env.ADMIN_SESSION_SECRET ||
    env.SUPABASE_SERVICE_ROLE_KEY ||
    "";
  if (secret.length < 32) {
    throw new RouteAccessError(
      503,
      "SECURITY_CONFIG_UNAVAILABLE",
      "Two-factor recovery security secret is not configured on this server."
    );
  }
  return secret;
}

export function hashCreatorRecoveryCode(
  userId: string,
  rawCode: string,
  overrideSecret?: string
): string {
  return hashCreatorRecoveryCodeWithSecret(
    userId,
    rawCode,
    overrideSecret || requireRecoveryPepper()
  );
}

export function generateCreatorRecoveryCodes(
  userId: string,
  overrideSecret?: string
): { codes: string[]; hashes: string[] } {
  return generateCreatorRecoveryCodesWithSecret(
    userId,
    overrideSecret || requireRecoveryPepper()
  );
}

export async function verifyCreatorReauthentication(params: {
  user: User;
  currentPassword?: string;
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

  // OAuth-only creators must hold a recent authentication timestamp (< 10 min)
  const lastSignInMs = user.last_sign_in_at
    ? Date.parse(user.last_sign_in_at)
    : Number.NaN;
  if (
    !Number.isFinite(lastSignInMs) ||
    Date.now() - lastSignInMs > OAUTH_REAUTH_WINDOW_MS
  ) {
    throw new RouteAccessError(
      403,
      "REAUTH_REQUIRED",
      "For your security, sign out and sign back in with Google (or set a password) within the last 10 minutes before modifying two-factor authentication."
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
  };
}
