import "server-only";

import crypto from "node:crypto";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@supabase/supabase-js";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminMfaFactor, verifyTotp } from "@/lib/server/admin/mfa";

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
  requiresMfa: boolean;
  issuedAt: number;
  expiresAt: number;
  stepUpAt: number;
  mfaVerifiedAt: number | null;
  epoch: number;
}

interface AdminSessionRow {
  id: string;
  admin_user_id: string;
  role_id: string;
  email_hash: string;
  expires_at: string;
  last_seen_at: string;
  step_up_at: string;
  mfa_verified_at: string | null;
  epoch: number;
  revoked_at: string | null;
}

interface AdminProfileRow {
  id: string;
  email: string;
  account_status: string;
}

interface AdminRoleRow {
  id: string;
  name: string;
  requires_mfa: boolean;
}

interface AdminRolePermissionRow {
  permission_id: string;
  is_high_risk?: boolean;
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

export function constantTimeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function verifyScryptHash(password: string, formattedHash: string): boolean {
  const parts = formattedHash.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4], "hex");
  const expected = Buffer.from(parts[5], "hex");
  if (
    !Number.isSafeInteger(N) || N < 8192 || N > 262144 || (N & (N - 1)) !== 0 ||
    !Number.isSafeInteger(r) || r < 1 || r > 16 ||
    !Number.isSafeInteger(p) || p < 1 || p > 4 ||
    salt.length < 16 || expected.length !== 64
  ) return false;

  const derived = crypto.scryptSync(password, salt, expected.length, { N, r, p });
  return crypto.timingSafeEqual(derived, expected);
}

export function createScryptPasswordHash(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifyAdminCredentials(
  inputEmail: string,
  inputPassword: string
): { ok: boolean; configured: boolean } {
  const env = getServerEnv();
  const email = env.ADMIN_EMAIL;
  const passwordHash = env.ADMIN_PASSWORD_HASH;
  const configured = Boolean(email && passwordHash.startsWith("scrypt$"));

  let passwordMatch = false;
  try {
    passwordMatch = configured
      ? verifyScryptHash(inputPassword || "", passwordHash)
      : verifyScryptHash(
          inputPassword || "",
          "scrypt$16384$8$1$62696f6c696f2d64756d6d792d73616c74$" + "00".repeat(64)
        );
  } catch {
    passwordMatch = false;
  }

  const emailMatch = constantTimeCompare(
    (inputEmail || "").trim().toLowerCase(),
    email || "operator-not-configured"
  );
  return { ok: configured && emailMatch && passwordMatch, configured };
}

function digestSessionToken(token: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(token, "utf8").digest("hex");
}

function requireSessionSecret(): string {
  const secret = getServerEnv().ADMIN_SESSION_SECRET;
  if (secret.length < 32) throw new Error("ADMIN_SESSION_SECRET must contain at least 32 characters.");
  return secret;
}

function getAuthClient() {
  const env = getServerEnv();
  if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    throw new Error("Supabase Auth is not configured.");
  }
  return createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

async function resolveAdminIdentity(userId: string, roleId?: string) {
  const adminDb = createAdminClient();
  const assignmentQuery = adminDb.from("admin_user_roles" as never) as unknown as {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => {
        eq: (column: string, value: unknown) => {
          is: (column: string, value: null) => {
            limit: (count: number) => Promise<{ data: Array<{ role_id: string }> | null; error: unknown }>;
          };
        };
      };
    };
  };
  const assignmentBuilder = assignmentQuery.select("role_id").eq("user_id", userId).eq("is_active", true);
  // `.is()` is used for nullable revocation timestamps so revoked roles fail closed.
  const assignmentResult = await assignmentBuilder.is("revoked_at", null).limit(2);
  if (assignmentResult.error || !assignmentResult.data || assignmentResult.data.length !== 1) return null;
  const activeRoleId = assignmentResult.data[0].role_id;
  if (roleId && activeRoleId !== roleId) return null;

  const [profileResult, roleResult, permissionResult] = await Promise.all([
    (adminDb.from("user_profiles" as never) as unknown as {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => Promise<{ data: AdminProfileRow | null; error: unknown }>;
        };
      };
    }).select("id,email,account_status").eq("id", userId).maybeSingle(),
    (adminDb.from("admin_role_definitions" as never) as unknown as {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => Promise<{ data: AdminRoleRow | null; error: unknown }>;
        };
      };
    }).select("id,name,requires_mfa").eq("id", activeRoleId).maybeSingle(),
    (adminDb.from("admin_role_permissions" as never) as unknown as {
      select: (columns: string) => {
        eq: (column: string, value: string) => Promise<{ data: AdminRolePermissionRow[] | null; error: unknown }>;
      };
    }).select("permission_id").eq("role_id", activeRoleId),
  ]);
  if (profileResult.error || roleResult.error || permissionResult.error) return null;
  const profile = profileResult.data;
  const role = roleResult.data;
  if (!profile || profile.account_status !== "active" || !role || !permissionResult.data?.length) return null;

  const permissionIds = permissionResult.data.map((permission) => permission.permission_id);
  const highRiskResult = await (adminDb.from("admin_permission_definitions" as never) as unknown as {
    select: (columns: string) => {
      in: (column: string, values: string[]) => Promise<{ data: Array<{ id: string; is_high_risk: boolean }> | null; error: unknown }>;
    };
  }).select("id,is_high_risk").in("id", permissionIds);
  if (highRiskResult.error || !highRiskResult.data) return null;

  return {
    userId,
    email: profile.email.toLowerCase(),
    roleId: activeRoleId,
    roleName: role.name,
    permissions: permissionIds,
    highRiskPermissions: highRiskResult.data.filter((permission) => permission.is_high_risk).map((permission) => permission.id),
    requiresMfa: role.requires_mfa,
  };
}

export async function issueAdminSession(params: {
  userId: string;
  roleId: string;
  email: string;
  ipAddress: string;
  userAgent: string;
  mfaVerifiedAt?: number | null;
}): Promise<{ token: string; sessionId: string; expiresAt: number }> {
  const env = getServerEnv();
  const secret = requireSessionSecret();
  const identity = await resolveAdminIdentity(params.userId, params.roleId);
  if (!identity) throw new Error("Administrator role assignment is not active.");

  const now = Date.now();
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = now + ADMIN_ABSOLUTE_TTL_MS;
  const adminDb = createAdminClient();
  const insert = (adminDb.from("admin_sessions" as never) as unknown as {
    insert: (row: Record<string, unknown>) => {
      select: (columns: string) => {
        single: () => Promise<{ data: { id: string } | null; error: unknown }>;
      };
    };
  }).insert({
    token_hash: digestSessionToken(token, secret),
    admin_user_id: identity.userId,
    role_id: identity.roleId,
    email_hash: sha256Hex(identity.email),
    expires_at: new Date(expiresAt).toISOString(),
    step_up_at: new Date(now).toISOString(),
    mfa_verified_at: params.mfaVerifiedAt ? new Date(params.mfaVerifiedAt).toISOString() : null,
    last_seen_at: new Date(now).toISOString(),
    ip_hash: sha256Hex(params.ipAddress || "unknown"),
    user_agent_hash: sha256Hex(params.userAgent || "unknown"),
    epoch: env.ADMIN_SESSION_EPOCH,
  }).select("id").single();
  const { data, error } = await insert;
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

  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_COOKIE_NAME)?.value ||
    (process.env.NODE_ENV !== "production" ? cookieStore.get("biolio_admin_session")?.value : "") || "";
  if (!/^[A-Za-z0-9_-]{40,50}$/.test(token)) return null;

  try {
    const adminDb = createAdminClient();
    const sessionQuery = (adminDb.from("admin_sessions" as never) as unknown as {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => Promise<{ data: AdminSessionRow | null; error: unknown }>;
        };
      };
    }).select("id,admin_user_id,role_id,email_hash,expires_at,last_seen_at,step_up_at,mfa_verified_at,epoch,revoked_at");
    const { data: row, error } = await sessionQuery.eq("token_hash", digestSessionToken(token, secret)).maybeSingle();
    if (error || !row || row.revoked_at || row.epoch !== env.ADMIN_SESSION_EPOCH) return null;

    const now = Date.now();
    const expiresAt = new Date(row.expires_at).getTime();
    const lastSeenAt = new Date(row.last_seen_at).getTime();
    const stepUpAt = new Date(row.step_up_at).getTime();
    if (
      !row.admin_user_id || !row.role_id ||
      !Number.isFinite(expiresAt) || expiresAt <= now ||
      !Number.isFinite(lastSeenAt) || now - lastSeenAt > ADMIN_IDLE_TTL_MS ||
      !Number.isFinite(stepUpAt)
    ) return null;

    const identity = await resolveAdminIdentity(row.admin_user_id, row.role_id);
    if (!identity || !constantTimeCompare(row.email_hash, sha256Hex(identity.email))) return null;

    let mfaVerifiedAt = row.mfa_verified_at ? new Date(row.mfa_verified_at).getTime() : null;
    if (mfaVerifiedAt !== null) {
      const factor = await getAdminMfaFactor(identity.userId);
      if (!factor?.confirmedAt || new Date(factor.confirmedAt).getTime() > mfaVerifiedAt) mfaVerifiedAt = null;
    }

    if (now - lastSeenAt > 60_000) {
      const update = (adminDb.from("admin_sessions" as never) as unknown as {
        update: (values: Record<string, unknown>) => {
          eq: (column: string, value: string) => Promise<{ error: unknown }>;
        };
      }).update({ last_seen_at: new Date(now).toISOString() });
      const { error: updateError } = await update.eq("id", row.id);
      if (updateError) return null;
    }

    return {
      sessionId: row.id,
      ...identity,
      emailHash: row.email_hash,
      issuedAt: lastSeenAt,
      expiresAt,
      stepUpAt,
      mfaVerifiedAt,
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
  if (session.requiresMfa && !session.mfaVerifiedAt) {
    throw new AdminAuthError("Verify an authenticator to access the admin console.", 428, "ADMIN_MFA_REQUIRED");
  }
  if (!session.permissions.includes(permission)) {
    throw new AdminAuthError("Your administrator role does not allow this action.", 403, "ADMIN_PERMISSION_DENIED");
  }
  if (options.stepUp !== false && session.highRiskPermissions.includes(permission)) {
    if (session.requiresMfa && !session.mfaVerifiedAt) {
      throw new AdminAuthError("Set up and verify an authenticator app before this privileged action.", 428, "ADMIN_MFA_REQUIRED");
    }
    if (!session.mfaVerifiedAt || Date.now() - session.stepUpAt > ADMIN_STEP_UP_TTL_MS) {
      throw new AdminAuthError("Re-verify your password and authenticator code to continue.", 428, "ADMIN_STEP_UP_REQUIRED");
    }
  }
  return session;
}

export async function requireAdminPagePermission(permission: string): Promise<AdminSession> {
  const session = await getVerifiedAdminSession();
  if (!session) redirect("/admin/login");
  if (session.requiresMfa && !session.mfaVerifiedAt) redirect("/admin/security/mfa");
  if (!session.permissions.includes(permission)) notFound();
  return session;
}

export async function verifyAdminReauthentication(
  userId: string,
  email: string,
  password: string
): Promise<boolean> {
  const bootstrap = verifyAdminCredentials(email, password);
  if (bootstrap.ok) return true;
  try {
    const auth = getAuthClient();
    const { data, error } = await auth.auth.signInWithPassword({ email, password });
    return !error && data.user?.id === userId && data.user.email?.toLowerCase() === email.toLowerCase();
  } catch {
    return false;
  }
}

export async function updateAdminSessionStepUp(
  sessionId: string,
  mfaVerifiedAt: number
): Promise<void> {
  const now = new Date().toISOString();
  const adminDb = createAdminClient();
  const update = (adminDb.from("admin_sessions" as never) as unknown as {
    update: (values: Record<string, unknown>) => {
      eq: (column: string, value: string) => Promise<{ error: unknown }>;
    };
  }).update({ step_up_at: now, mfa_verified_at: new Date(mfaVerifiedAt).toISOString() });
  const { error } = await update.eq("id", sessionId);
  if (error) throw new Error("Could not update administrator step-up state.");
}

export async function revokeAdminSession(sessionId: string): Promise<void> {
  const adminDb = createAdminClient();
  const update = (adminDb.from("admin_sessions" as never) as unknown as {
    update: (values: Record<string, unknown>) => {
      eq: (column: string, value: string) => Promise<{ error: unknown }>;
    };
  }).update({ revoked_at: new Date().toISOString() });
  const { error } = await update.eq("id", sessionId);
  if (error) throw new Error("Could not revoke administrator session.");
}

export async function authenticateSupabaseAdmin(email: string, password: string) {
  const auth = getAuthClient();
  const { data, error } = await auth.auth.signInWithPassword({ email, password });
  if (error || !data.user?.id || !data.user.email) return null;
  return { userId: data.user.id, email: data.user.email.toLowerCase() };
}

export async function getAdminRoleForUser(userId: string) {
  const adminDb = createAdminClient();
  const query = adminDb.from("admin_user_roles" as never) as unknown as {
    select: (columns: string) => {
      eq: (column: string, value: unknown) => {
        eq: (column: string, value: unknown) => {
          is: (column: string, value: null) => {
            limit: (count: number) => Promise<{ data: Array<{ role_id: string }> | null; error: unknown }>;
          };
        };
      };
    };
  };
  const { data, error } = await query.select("role_id").eq("user_id", userId).eq("is_active", true).is("revoked_at", null).limit(2);
  if (error || !data || data.length !== 1) return null;
  return resolveAdminIdentity(userId, data[0].role_id);
}

export async function verifyAdminMfaCode(userId: string, submittedCode: string): Promise<boolean> {
  const factor = await getAdminMfaFactor(userId);
  if (!factor?.confirmedAt) return false;
  return verifyTotp(factor.secret, submittedCode);
}

export function getAdminAuthClient() {
  return getAuthClient();
}
