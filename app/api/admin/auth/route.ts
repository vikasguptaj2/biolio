import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_ABSOLUTE_TTL_MS,
  ADMIN_COOKIE_NAME,
  getAdminRoleForUser,
  getVerifiedAdminSession,
  issueAdminSession,
  resolveClientIp,
  revokeAdminSession,
  sha256Hex,
  verifyAdminCredentials,
} from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";

interface AuthBody {
  email?: unknown;
  password?: unknown;
}

async function bodyFromRequest(request: NextRequest): Promise<AuthBody> {
  const raw = await readBoundedText(request, 8_192);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    throw new Error("INVALID_BODY");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("INVALID_BODY");
  return parsed as AuthBody;
}

async function findOrCreateBootstrapIdentity(email: string): Promise<string> {
  const adminDb = createAdminClient();
  const { data: existingProfile, error: profileError } = await adminDb
    .from("user_profiles")
    .select("id,account_status")
    .eq("email", email)
    .maybeSingle();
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
    // Store an unguessable internal credential in Supabase Auth so rotated scrypt hashes remain sole source of truth.
    const internalSecret = crypto.randomBytes(32).toString("hex");
    const { data, error } = await adminDb.auth.admin.createUser({
      email,
      password: internalSecret,
      email_confirm: true,
      user_metadata: { full_name: "Biolio Platform Admin" },
    });
    if (error || !data.user) throw new Error("Could not provision the bootstrap admin identity.");
    identity = { id: data.user.id };
  }

  const { error: createProfileError } = await adminDb
    .from("user_profiles")
    .upsert(
      {
        id: identity.id,
        email,
        full_name: "Biolio Platform Admin",
        account_status: "active",
      },
      { onConflict: "id" }
    );
  if (createProfileError) throw new Error("Could not provision the bootstrap admin profile.");
  return identity.id;
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
  } catch {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Request origin could not be verified." } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  const clientIp = resolveClientIp(request.headers);
  const ipHash = sha256Hex(clientIp);
  const userAgent = request.headers.get("user-agent") || "unknown";
  const env = getServerEnv();
  if (env.ADMIN_IP_ALLOWLIST.length > 0 && !env.ADMIN_IP_ALLOWLIST.includes(clientIp)) {
    return NextResponse.json({ error: { code: "FORBIDDEN", message: "Client IP not allowed." } }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }

  let body: AuthBody;
  try {
    body = await bodyFromRequest(request);
  } catch (error) {
    const tooLarge = error instanceof RouteAccessError && error.status === 413;
    return NextResponse.json({ error: { code: tooLarge ? "REQUEST_TOO_LARGE" : "INVALID_BODY", message: tooLarge ? "Request is too large." : "Invalid request body." } }, { status: tooLarge ? 413 : 400, headers: { "Cache-Control": "no-store" } });
  }

  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || email.length > 320 || password.length < 1 || password.length > 512) {
    return NextResponse.json({ error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const adminDb = createAdminClient();
  const windowStart = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const loginBucketKey = `admin_login:ip:${ipHash}`;
  let failedCount = 0;
  let bucketAllowed = false;
  try {
    const [bucketRes, result] = await Promise.all([
      adminDb.rpc("consume_rate_limit", {
        p_bucket_key: loginBucketKey,
        p_window_seconds: 900,
        p_max_hits: 8,
      }),
      adminDb
        .from("admin_login_attempts")
        .select("id", { count: "exact", head: true })
        .eq("ip_hash", ipHash)
        .eq("success", false)
        .gte("attempted_at", windowStart),
    ]);
    if (bucketRes.error || result.error) throw result.error || bucketRes.error;
    bucketAllowed = bucketRes.data === true;
    failedCount = result.count || 0;
  } catch {
    return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin login protection is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
  if (!bucketAllowed || failedCount >= 5) {
    return NextResponse.json({ error: { code: "RATE_LIMITED", message: "Too many login attempts. Please try again in 15 minutes." } }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "900" } });
  }

  const emailHash = sha256Hex(email || "empty");
  let identity: { userId: string; email: string } | null = null;
  const bootstrap = verifyAdminCredentials(email, password);
  if (!bootstrap.configured) {
    console.error("[admin/auth] founder credentials unconfigured or malformed", {
      hasEmail: Boolean(env.ADMIN_EMAIL),
      hashPrefixOk: env.ADMIN_PASSWORD_HASH.startsWith("scrypt$"),
      hashParts: env.ADMIN_PASSWORD_HASH ? env.ADMIN_PASSWORD_HASH.split("$").length : 0,
    });
  } else if (bootstrap.ok) {
    try {
      const userId = await findOrCreateBootstrapIdentity(email);
      const { error } = await adminDb.rpc("admin_bootstrap_super_admin", { p_user_id: userId });
      if (error) {
        console.error("[admin/auth] bootstrap rpc failed", { pgCode: error.code || null });
        throw new Error("Bootstrap admin identity could not be authorized.");
      }
      identity = { userId, email };
    } catch (err) {
      console.error("[admin/auth] bootstrap catch", { reason: err instanceof Error ? err.message : "unknown" });
      return NextResponse.json({ error: { code: "ADMIN_BOOTSTRAP_FAILED", message: "Bootstrap administrator authorization failed." } }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
  }

  const role = identity ? await getAdminRoleForUser(identity.userId) : null;
  if (!identity || !role || role.roleId !== "super_admin") {
    console.error("[admin/auth] rejected credentials_or_role", {
      bootstrapConfigured: bootstrap.configured,
      bootstrapOk: bootstrap.ok,
      hasIdentity: Boolean(identity),
      hasRole: Boolean(role),
      roleId: role?.roleId || null,
    });
    const { error: attemptError } = await adminDb
      .from("admin_login_attempts")
      .insert({ email_hash: emailHash, ip_hash: ipHash, success: false });
    if (attemptError) {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin login protection is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ error: { code: "INVALID_CREDENTIALS", message: "Invalid credentials or administrator access has not been assigned." } }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  let issued: Awaited<ReturnType<typeof issueAdminSession>>;
  try {
    issued = await issueAdminSession({
      userId: identity.userId,
      roleId: role.roleId,
      email: identity.email,
      ipAddress: clientIp,
      userAgent,
    });
    const [attemptRes, auditRes] = await Promise.all([
      adminDb.from("admin_login_attempts").insert({ email_hash: emailHash, ip_hash: ipHash, success: true }),
      adminDb.from("admin_audit_logs").insert({
        actor_user_id: identity.userId,
        actor_role: role.roleId,
        permission_used: "admin.dashboard.read",
        action: "ADMIN_LOGIN",
        target_type: "admin_session",
        target_id: issued.sessionId,
        after_summary: { ip_hash: ipHash, role_id: role.roleId },
        reason: "Administrator authenticated successfully.",
        result_status: "success",
      }),
    ]);
    if (attemptRes.error || auditRes.error) {
      throw new Error("Admin audit persistence failed.");
    }
    await adminDb.from("rate_limits").delete().eq("bucket_key", loginBucketKey);
  } catch {
    return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin session or audit storage is temporarily unavailable." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }

  const response = NextResponse.json({
    authenticated: true,
    role: role.roleId,
    roleName: role.roleName,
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
      const { error } = await adminDb.from("admin_audit_logs").insert({
        actor_user_id: session.userId,
        actor_role: session.roleId,
        permission_used: "admin.dashboard.read",
        action: "ADMIN_LOGOUT",
        target_type: "admin_session",
        target_id: session.sessionId,
        reason: "Administrator signed out and revoked the session.",
        result_status: "success",
      });
      if (error) throw error;
    } catch {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Admin sign-out could not be recorded." } }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }

  const response = NextResponse.json({ signedOut: true }, { headers: { "Cache-Control": "no-store" } });
  response.cookies.delete(ADMIN_COOKIE_NAME);
  response.cookies.delete("biolio_admin_session");
  return response;
}
