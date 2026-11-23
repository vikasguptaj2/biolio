import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_ABSOLUTE_TTL_MS,
  ADMIN_COOKIE_NAME,
  authenticateSupabaseAdmin,
  getAdminRoleForUser,
  getVerifiedAdminSession,
  issueAdminSession,
  revokeAdminSession,
  sha256Hex,
  verifyAdminCredentials,
  verifyAdminMfaCode,
} from "@/lib/admin-auth";
import { getAdminMfaFactor } from "@/lib/server/admin/mfa";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

interface AuthBody {
  email?: unknown;
  password?: unknown;
  totp?: unknown;
}

function table(client: ReturnType<typeof createAdminClient>, name: string) {
  return client.from(name as never) as unknown as {
    select: (columns: string, options?: Record<string, unknown>) => {
      eq: (column: string, value: unknown) => {
        eq?: (column: string, value: unknown) => unknown;
        gte?: (column: string, value: string) => Promise<{ count: number | null; error: unknown }>;
        maybeSingle?: () => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
      };
    };
    insert: (row: Record<string, unknown>) => Promise<{ error: unknown }>;
  };
}

async function bodyFromRequest(request: NextRequest): Promise<AuthBody> {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8_192) throw new Error("REQUEST_TOO_LARGE");
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes) || "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("INVALID_BODY");
  return parsed as AuthBody;
}

async function findOrCreateBootstrapIdentity(email: string, password: string): Promise<string> {
  const adminDb = createAdminClient();
  const profiles = adminDb.from("user_profiles" as never) as unknown as {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: () => Promise<{ data: { id: string; account_status: string } | null; error: unknown }>;
      };
    };
    upsert: (row: Record<string, unknown>, options: { onConflict: string }) => Promise<{ error: unknown }>;
  };
  const { data: existingProfile, error: profileError } = await profiles.select("id,account_status").eq("email", email).maybeSingle();
  if (profileError) throw new Error("Admin identity lookup failed.");
  if (existingProfile) {
    if (existingProfile.account_status !== "active") throw new Error("Bootstrap admin identity is inactive.");
    return existingProfile.id;
  }

  let identity: { id: string } | null = null;
  for (let page = 1; page <= 20 && !identity; page += 1) {
    const { data, error } = await adminDb.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error("Supabase Auth identity lookup failed.");
    const match = data.users.find((user) => user.email?.toLowerCase() === email);
    if (match) identity = { id: match.id };
    if (data.users.length < 1000) break;
  }

  if (!identity) {
    const { data, error } = await adminDb.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: "Biolio Platform Admin" },
    });
    if (error || !data.user) throw new Error("Could not provision the bootstrap admin identity.");
    identity = { id: data.user.id };
  }

  const { error: createProfileError } = await profiles.upsert({
    id: identity.id,
    email,
    full_name: "Biolio Platform Admin",
    account_status: "active",
  }, { onConflict: "id" });
  if (createProfileError) throw new Error("Could not provision the bootstrap admin profile.");
  return identity.id;
}

async function recordLoginAttempt(adminDb: ReturnType<typeof createAdminClient>, values: Record<string, unknown>) {
  const { error } = await table(adminDb, "admin_login_attempts").insert(values);
  if (error) throw new Error("Admin login protection is temporarily unavailable.");
}

async function recordAdminAudit(adminDb: ReturnType<typeof createAdminClient>, values: Record<string, unknown>) {
  const { error } = await table(adminDb, "admin_audit_logs").insert(values);
  if (error) throw new Error("Admin audit storage is temporarily unavailable.");
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
  } catch {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Request origin could not be verified." } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const xff = request.headers.get("x-forwarded-for") || "127.0.0.1";
  const clientIp = xff.split(",")[0]?.trim() || "127.0.0.1";
  const ipHash = sha256Hex(clientIp);
  const userAgent = request.headers.get("user-agent") || "unknown";
  const env = getServerEnv();
  if (env.ADMIN_IP_ALLOWLIST.length > 0 && !env.ADMIN_IP_ALLOWLIST.includes(clientIp)) {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Client IP not allowed." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  let body: AuthBody;
  try {
    body = await bodyFromRequest(request);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "REQUEST_TOO_LARGE";
    return NextResponse.json({ error: { code: tooLarge ? "REQUEST_TOO_LARGE" : "INVALID_BODY", message: tooLarge ? "Request is too large." : "Invalid request body." } }, { status: tooLarge ? 413 : 400, headers: { "Cache-Control": "no-store" } });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const totp = typeof body.totp === "string" ? body.totp.trim() : "";
  if (!email || email.length > 320 || password.length < 1 || password.length > 512 || totp.length > 32) {
    return NextResponse.json({ error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const adminDb = createAdminClient();
  const loginAttempts = table(adminDb, "admin_login_attempts");
  const windowStart = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const query = loginAttempts.select("*", { count: "exact", head: true }).eq("ip_hash", ipHash);
  if (typeof query.eq !== "function") {
    return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin login protection is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  let failedCount = 0;
  try {
    const failedQuery = query.eq("success", false) as { gte?: (column: string, value: string) => Promise<{ count: number | null; error: unknown }> };
    if (typeof failedQuery.gte !== "function") throw new Error("Rate limit query is unavailable.");
    const result = await failedQuery.gte("attempted_at", windowStart);
    if (result.error) throw result.error;
    failedCount = result.count || 0;
  } catch {
    return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin login protection is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (failedCount >= 5) {
    return NextResponse.json({ error: { code: "RATE_LIMITED", message: "Too many login attempts. Please try again in 15 minutes." } }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "900" } });
  }

  const emailHash = sha256Hex(email || "empty");
  let identity: { userId: string; email: string } | null = null;
  const bootstrap = verifyAdminCredentials(email, password);
  if (bootstrap.ok) {
    try {
      const userId = await findOrCreateBootstrapIdentity(email, password);
      const bootstrapRpc = adminDb.rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ error: unknown }>;
      const { error } = await bootstrapRpc("admin_bootstrap_super_admin", { p_user_id: userId });
      if (error) throw new Error("Bootstrap admin identity could not be authorized.");
      identity = { userId, email };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Admin bootstrap failed.";
      return NextResponse.json({ error: { code: "ADMIN_BOOTSTRAP_FAILED", message } }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
  } else {
    identity = await authenticateSupabaseAdmin(email, password);
  }

  const role = identity ? await getAdminRoleForUser(identity.userId) : null;
  if (!identity || !role) {
    try {
      await recordLoginAttempt(adminDb, { email_hash: emailHash, ip_hash: ipHash, success: false });
    } catch {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin login protection is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: { code: "INVALID_CREDENTIALS", message: "Invalid credentials or administrator access has not been assigned." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  let mfaVerifiedAt: number | null = null;
  try {
    const factor = await getAdminMfaFactor(identity.userId);
    if (role.requiresMfa && factor?.confirmedAt) {
      if (!totp || !(await verifyAdminMfaCode(identity.userId, totp))) {
        await recordLoginAttempt(adminDb, { email_hash: emailHash, ip_hash: ipHash, success: false });
        return NextResponse.json({ error: { code: "MFA_CODE_REQUIRED", message: "Enter a valid authenticator app code." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
      }
      mfaVerifiedAt = Date.now();
    }
  } catch {
    return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin MFA verification is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  let issued: Awaited<ReturnType<typeof issueAdminSession>>;
  try {
    issued = await issueAdminSession({
      userId: identity.userId,
      roleId: role.roleId,
      email: identity.email,
      ipAddress: clientIp,
      userAgent,
      mfaVerifiedAt,
    });
    await recordLoginAttempt(adminDb, { email_hash: emailHash, ip_hash: ipHash, success: true });
    await recordAdminAudit(adminDb, {
      actor_user_id: identity.userId,
      actor_role: role.roleId,
      permission_used: "admin.dashboard.read",
      action: "ADMIN_LOGIN",
      target_type: "admin_session",
      target_id: issued.sessionId,
      after_summary: { ip_hash: ipHash, role_id: role.roleId, mfa_verified: Boolean(mfaVerifiedAt) },
      reason: "Administrator authenticated successfully.",
      result_status: "success",
    });
  } catch {
    return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin session or audit storage is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const response = NextResponse.json({
    authenticated: true,
    role: role.roleId,
    roleName: role.roleName,
    requiresMfaSetup: role.requiresMfa && !mfaVerifiedAt,
    expiresAt: issued.expiresAt,
  }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.set(ADMIN_COOKIE_NAME, issued.token, {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(ADMIN_ABSOLUTE_TTL_MS / 1000),
  });
  return response;
}

export async function DELETE(request: NextRequest) {
  try {
    verifySameOrigin(request);
  } catch {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Request origin could not be verified." } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const session = await getVerifiedAdminSession();
  const adminDb = createAdminClient();
  if (session) {
    try {
      await revokeAdminSession(session.sessionId);
      await recordAdminAudit(adminDb, {
        actor_user_id: session.userId,
        actor_role: session.roleId,
        permission_used: "admin.dashboard.read",
        action: "ADMIN_LOGOUT",
        target_type: "admin_session",
        target_id: session.sessionId,
        reason: "Administrator signed out and revoked the session.",
        result_status: "success",
      });
    } catch {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin sign-out could not be recorded." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }

  const response = NextResponse.json({ signedOut: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.delete(ADMIN_COOKIE_NAME);
  response.cookies.delete("biolio_admin_session");
  return response;
}
