import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/lib/admin-auth";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import { validatePasswordPolicy } from "@/lib/password-policy";
import {
  RECOVERY_TTL_SECONDS,
  clearRecoveryCookie,
  recoveryReplayBucketKey,
  resolveVerifiedRecoverySession,
} from "@/lib/server/auth/recovery-token";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import { handleRouteError, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);

    const raw = await readBoundedText(request, 4_096);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad json");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new RouteAccessError(400, "INVALID_BODY", "Password reset submission must be a JSON object.");
    }

    const password = typeof body.password === "string" ? body.password : "";
    const confirmPassword = typeof body.confirmPassword === "string" ? body.confirmPassword : "";

    const supabase = await createClient();
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser();

    if (authTemporarilyUnavailable(authErr)) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Sign-in could not be verified. Please retry shortly.");
    }
    if (authErr || !user) {
      throw new RouteAccessError(401, "RECOVERY_SESSION_REQUIRED", "Your password reset link has expired. Request a new one to continue.");
    }

    const adminDb = createAdminClient();
    const recovery = await resolveVerifiedRecoverySession(supabase, adminDb, user);
    if (recovery.status === "unavailable") {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Account recovery is temporarily unavailable.");
    }
    if (recovery.status === "replayed") {
      throw new RouteAccessError(
        403,
        "RECOVERY_ALREADY_USED",
        "This password reset link has already been used. Request a fresh link if you need another change."
      );
    }
    if (recovery.status !== "verified") {
      throw new RouteAccessError(
        403,
        "RECOVERY_SESSION_REQUIRED",
        "Password recovery verification is required. Open the link from your reset email or change your password in Account Settings."
      );
    }

    const ipHash = sha256Hex(resolveClientIp(request.headers));

    const [{ data: profile, error: profileError }, limitRes] = await Promise.all([
      adminDb.from("user_profiles").select("account_status").eq("id", user.id).maybeSingle(),
      adminDb.rpc("consume_rate_limit", {
        p_bucket_key: `pw_reset:${user.id}:${ipHash}`,
        p_window_seconds: 900,
        p_max_hits: 8,
      }),
    ]);

    if (profileError || limitRes.error) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Account recovery is temporarily unavailable.");
    }
    if (limitRes.data !== true) {
      return NextResponse.json(
        { error: { code: "RATE_LIMITED", message: "Too many password reset attempts. Please wait 15 minutes." } },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "900" } }
      );
    }
    if (profile && profile.account_status !== "active") {
      throw new RouteAccessError(403, "ACCOUNT_SUSPENDED", "This creator account is not active.");
    }

    const policy = validatePasswordPolicy(password, { email: user.email });
    if (!policy.valid) {
      return NextResponse.json(
        { error: { code: "WEAK_PASSWORD", message: policy.message || "Choose a stronger password." } },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (password !== confirmPassword) {
      return NextResponse.json(
        { error: { code: "PASSWORD_MISMATCH", message: "Passwords do not match. Please re-enter." } },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Consume the recovery cookie nonce atomically to prevent concurrent or post-reset replay.
    const { data: replayAllowed, error: replayConsumeErr } = await adminDb.rpc(
      "consume_rate_limit",
      {
        p_bucket_key: recoveryReplayBucketKey(recovery.sessionId, recovery.nonce),
        p_window_seconds: RECOVERY_TTL_SECONDS,
        p_max_hits: 1,
      }
    );
    if (replayConsumeErr) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Account recovery is temporarily unavailable.");
    }
    if (replayAllowed !== true) {
      throw new RouteAccessError(
        403,
        "RECOVERY_ALREADY_USED",
        "This password reset link has already been used. Request a fresh link if you need another change."
      );
    }

    const { error: updateErr } = await supabase.auth.updateUser({ password });
    if (updateErr) {
      const status = authTemporarilyUnavailable(updateErr) ? 503 : 422;
      return NextResponse.json(
        { error: { code: "PASSWORD_UPDATE_FAILED", message: updateErr.message || "Could not update your password." } },
        { status, headers: { "Cache-Control": "no-store" } }
      );
    }

    let otherSessionsRevoked = false;
    let revokeWarning: string | undefined;
    try {
      const { error: signOutErr } = await supabase.auth.signOut({ scope: "others" });
      if (signOutErr) {
        revokeWarning =
          "Your password was updated, but signing out your other browser sessions could not be confirmed. Open Account Settings and click Sign out other devices.";
      } else {
        otherSessionsRevoked = true;
      }
    } catch {
      revokeWarning =
        "Your password was updated, but signing out your other browser sessions could not be confirmed. Open Account Settings and click Sign out other devices.";
    }

    await adminDb.from("security_events").insert({
      event_type: "auth.password_reset_completed",
      actor_user_id: user.id,
      ip_hmac: ipHash,
      endpoint: "/api/auth/password/reset",
      severity: otherSessionsRevoked ? "low" : "medium",
      details: {
        revoke_requested: true,
        revoked_other_sessions: otherSessionsRevoked,
      },
    });

    const response = NextResponse.json(
      {
        ok: true,
        passwordUpdated: true,
        otherSessionsRevoked,
        ...(revokeWarning ? { warning: revokeWarning } : {}),
        redirectTo: "/auth/continue?next=%2Fdashboard",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
    clearRecoveryCookie(response);
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
