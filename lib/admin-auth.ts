import "server-only";

import crypto from "node:crypto";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  constantTimeCompare,
  createScryptPasswordHash,
  verifyAdminCredentialsFromEnv,
} from "@/lib/admin-credentials";

export const ADMIN_COOKIE_NAME =
  process.env.NODE_ENV === "production"
    ? "__Host-biolio_admin"
    : "biolio_admin_session";

export const ADMIN_ABSOLUTE_TTL_MS = 8 * 60 * 60 * 1000;
export const ADMIN_IDLE_TTL_MS = 30 * 60 * 1000;
export const ADMIN_STEP_UP_TTL_MS = 15 * 60 * 1000;

export interface AdminSession {
  sessionId: string;
  userId: string;
  email: string;
  emailHash: string;
  roleId: string;
  roleName: string;
  permissions: string[];
  highRiskPermissions: string[];
  issuedAt: number;
  expiresAt: number;
  stepUpAt: number;
  epoch: number;
}

export class AdminAuthError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string
  ) {
    super(message);
    this.name = "AdminAuthError";
  }
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export { resolveClientIp, constantTimeCompare, createScryptPasswordHash };

export function verifyAdminCredentials(
  inputEmail: string,
  inputPassword: string
): { ok: boolean; configured: boolean } {
  const env = getServerEnv();
  return verifyAdminCredentialsFromEnv(env, inputEmail, inputPassword);
}

function digestSessionToken(token: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(token, "utf8").digest("hex");
}

function requireSessionSecret(): string {
  const secret = getServerEnv().ADMIN_SESSION_SECRET;
  if (secret.length < 32) throw new Error("ADMIN_SESSION_SECRET must contain at least 32 characters.");
  return secret;
}

async function resolveAdminIdentity(userId: string, roleId?: string) {
  const adminDb = createAdminClient();
  // `.is()` is used for nullable revocation timestamps so revoked roles fail closed.
  const assignmentResult = await adminDb
    .from("admin_user_roles")
    .select("role_id")
    .eq("user_id", userId)
    .eq("is_active", true)
    .is("revoked_at", null)
    .limit(2);
  if (assignmentResult.error || !assignmentResult.data || assignmentResult.data.length !== 1) {
    console.error("[admin/auth] resolveAdminIdentity rejected assignment", {
      pgCode: assignmentResult.error?.code || null,
      count: assignmentResult.data?.length ?? null,
    });
    return null;
  }
  const activeRoleId = assignmentResult.data[0].role_id;
  if (activeRoleId !== "super_admin") {
    console.error("[admin/auth] resolveAdminIdentity rejected non-super role", { activeRoleId });
    return null;
  }
  if (roleId && activeRoleId !== roleId) return null;

  const [profileResult, roleResult, permissionResult] = await Promise.all([
    adminDb.from("user_profiles").select("id,email,account_status").eq("id", userId).maybeSingle(),
    adminDb.from("admin_role_definitions").select("id,name").eq("id", activeRoleId).maybeSingle(),
    adminDb.from("admin_role_permissions").select("permission_id").eq("role_id", activeRoleId),
  ]);
  if (profileResult.error || roleResult.error || permissionResult.error) {
    console.error("[admin/auth] resolveAdminIdentity query error", {
      profileErr: profileResult.error?.code || null,
      roleErr: roleResult.error?.code || null,
      permErr: permissionResult.error?.code || null,
    });
    return null;
  }
  const profile = profileResult.data;
  const role = roleResult.data;
  if (!profile || profile.account_status !== "active" || !role || !permissionResult.data?.length) {
    console.error("[admin/auth] resolveAdminIdentity incomplete state", {
      hasProfile: Boolean(profile),
      accountStatus: profile?.account_status || null,
      hasRole: Boolean(role),
      permCount: permissionResult.data?.length ?? 0,
    });
    return null;
  }

  const permissionIds = permissionResult.data.map((permission) => permission.permission_id);
  const highRiskResult = await adminDb
    .from("admin_permission_definitions")
    .select("id,is_high_risk")
    .in("id", permissionIds);
  if (highRiskResult.error || !highRiskResult.data) {
    console.error("[admin/auth] resolveAdminIdentity highRisk lookup failed", {
      pgCode: highRiskResult.error?.code || null,
    });
    return null;
  }

  return {
    userId,
    email: profile.email.toLowerCase(),
    roleId: activeRoleId,
    roleName: role.name,
    permissions: permissionIds,
    highRiskPermissions: highRiskResult.data
      .filter((permission) => permission.is_high_risk)
      .map((permission) => permission.id),
  };
}

export async function issueAdminSession(params: {
  userId: string;
  roleId: string;
  email: string;
  ipAddress: string;
  userAgent: string;
}): Promise<{ token: string; sessionId: string; expiresAt: number }> {
  const env = getServerEnv();
  const secret = requireSessionSecret();
  const identity = await resolveAdminIdentity(params.userId, params.roleId);
  if (!identity) throw new Error("Administrator role assignment is not active.");

  const now = Date.now();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = now + ADMIN_ABSOLUTE_TTL_MS;
  const adminDb = createAdminClient();
  const { data, error } = await adminDb
    .from("admin_sessions")
    .insert({
      token_hash: digestSessionToken(token, secret),
      admin_user_id: identity.userId,
      role_id: identity.roleId,
      email_hash: sha256Hex(identity.email),
      expires_at: new Date(expiresAt).toISOString(),
      step_up_at: new Date(now).toISOString(),
      last_seen_at: new Date(now).toISOString(),
      ip_hash: sha256Hex(params.ipAddress || "127.0.0.1"),
      user_agent_hash: sha256Hex(params.userAgent || "unknown"),
      epoch: env.ADMIN_SESSION_EPOCH,
    })
    .select("id")
    .single();
  if (error || !data?.id) throw new Error("Could not persist the admin session.");
  return { token, sessionId: data.id, expiresAt };
}

export async function getVerifiedAdminSession(): Promise<AdminSession | null> {
  const env = getServerEnv();
  let secret: string;
  try {
    secret = requireSessionSecret();
  } catch {
    return null;
  }

  try {
    const [cookieStore, requestHeaders] = await Promise.all([cookies(), headers()]);
    const clientIp = resolveClientIp(requestHeaders);
    if (env.ADMIN_IP_ALLOWLIST.length > 0 && !env.ADMIN_IP_ALLOWLIST.includes(clientIp)) {
      return null;
    }
    const userAgent = requestHeaders.get("user-agent") || "unknown";

    const token =
      cookieStore.get(ADMIN_COOKIE_NAME)?.value ||
      (process.env.NODE_ENV !== "production" ? cookieStore.get("biolio_admin_session")?.value : "") ||
      "";
    if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;

    const adminDb = createAdminClient();
    const { data: row, error } = await adminDb
      .from("admin_sessions")
      .select("id,admin_user_id,role_id,email_hash,ip_hash,user_agent_hash,expires_at,last_seen_at,step_up_at,epoch,revoked_at")
      .eq("token_hash", digestSessionToken(token, secret))
      .maybeSingle();
    if (error || !row || row.revoked_at || row.epoch !== env.ADMIN_SESSION_EPOCH) return null;

    // P1-01: Enforce IP & User-Agent binding for every authenticated admin request.
    if (
      !constantTimeCompare(row.ip_hash, sha256Hex(clientIp)) ||
      !constantTimeCompare(row.user_agent_hash, sha256Hex(userAgent))
    ) {
      return null;
    }

    const now = Date.now();
    const expiresAt = new Date(row.expires_at).getTime();
    const lastSeenAt = new Date(row.last_seen_at).getTime();
    const stepUpAt = new Date(row.step_up_at).getTime();
    if (
      !row.admin_user_id ||
      !row.role_id ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= now ||
      !Number.isFinite(lastSeenAt) ||
      now - lastSeenAt > ADMIN_IDLE_TTL_MS ||
      !Number.isFinite(stepUpAt)
    ) {
      return null;
    }

    const identity = await resolveAdminIdentity(row.admin_user_id, row.role_id);
    if (!identity || !constantTimeCompare(row.email_hash, sha256Hex(identity.email))) return null;

    if (now - lastSeenAt > 60_000) {
      const { error: updateError } = await adminDb
        .from("admin_sessions")
        .update({ last_seen_at: new Date(now).toISOString() })
        .eq("id", row.id);
      if (updateError) return null;
    }

    return {
      sessionId: row.id,
      ...identity,
      emailHash: row.email_hash,
      issuedAt: lastSeenAt,
      expiresAt,
      stepUpAt,
      epoch: row.epoch,
    };
  } catch {
    return null;
  }
}

export async function requireAdminPermission(
  permission: string,
  options: { stepUp?: boolean } = {}
): Promise<AdminSession> {
  const session = await getVerifiedAdminSession();
  if (!session) throw new AdminAuthError("Admin authentication is required.", 401, "ADMIN_UNAUTHENTICATED");
  if (!session.permissions.includes(permission)) {
    throw new AdminAuthError("Your administrator role does not allow this action.", 403, "ADMIN_PERMISSION_DENIED");
  }
  if (options.stepUp !== false && session.highRiskPermissions.includes(permission)) {
    if (Date.now() - session.stepUpAt > ADMIN_STEP_UP_TTL_MS) {
      throw new AdminAuthError("Re-verify your password to continue.", 428, "ADMIN_STEP_UP_REQUIRED");
    }
  }
  return session;
}

export async function requireAdminPagePermission(permission: string): Promise<AdminSession> {
  const session = await getVerifiedAdminSession();
  if (!session) redirect("/admin/login");
  if (!session.permissions.includes(permission)) notFound();
  return session;
}

export async function verifyAdminReauthentication(
  _userId: string,
  email: string,
  password: string
): Promise<boolean> {
  const bootstrap = verifyAdminCredentials(email, password);
  // Fail closed: step-up relies solely on the configured founder scrypt credentials
  // and never falls back to Supabase Auth passwords.
  return bootstrap.configured && bootstrap.ok;
}

export async function updateAdminSessionStepUp(sessionId: string): Promise<void> {
  const now = new Date().toISOString();
  const adminDb = createAdminClient();
  const { error } = await adminDb
    .from("admin_sessions")
    .update({ step_up_at: now })
    .eq("id", sessionId);
  if (error) throw new Error("Could not update administrator step-up state.");
}

export async function revokeAdminSession(sessionId: string): Promise<void> {
  const adminDb = createAdminClient();
  const { error } = await adminDb
    .from("admin_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", sessionId);
  if (error) throw new Error("Could not revoke administrator session.");
}

export async function getAdminRoleForUser(userId: string) {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb
    .from("admin_user_roles")
    .select("role_id")
    .eq("user_id", userId)
    .eq("is_active", true)
    .is("revoked_at", null)
    .limit(2);
  if (error || !data || data.length !== 1) return null;
  return resolveAdminIdentity(userId, data[0].role_id);
}
