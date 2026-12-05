import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/lib/admin-auth";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import { validatePasswordPolicy } from "@/lib/password-policy";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPublicClient } from "@/lib/supabase/public";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();

    const raw = await readBoundedText(request, 4_096);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad json");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new RouteAccessError(400, "INVALID_BODY", "Password change request must be a JSON object.");
    }

    const currentPassword = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const confirmPassword = typeof body.confirmPassword === "string" ? body.confirmPassword : "";
    const revokeOtherSessions = body.revokeOtherSessions !== false;

    const hasEmailIdentity = Boolean(
      creator.user.identities?.some((identity) => identity.provider === "email")
    );
    if (!hasEmailIdentity) {
      throw new RouteAccessError(
        403,
        "PASSWORD_SETUP_VIA_EMAIL_REQUIRED",
        "This account uses Google sign-in without a password yet. Use the email setup option to verify your inbox before adding a password."
      );
    }
    if (!currentPassword || currentPassword.length > 512) {
      throw new RouteAccessError(422, "CURRENT_PASSWORD_REQUIRED", "Enter your current password to continue.");
    }

    const policy = validatePasswordPolicy(newPassword, {
      email: creator.user.email,
      currentPassword,
    });
    if (!policy.valid) {
      throw new RouteAccessError(422, "WEAK_PASSWORD", policy.message || "Choose a stronger password.");
    }
    if (newPassword !== confirmPassword) {
      throw new RouteAccessError(422, "PASSWORD_MISMATCH", "New passwords do not match.");
    }

    const adminDb = createAdminClient();
    const ipHash = sha256Hex(resolveClientIp(request.headers));
    const limitRes = await adminDb.rpc("consume_rate_limit", {
      p_bucket_key: `pw_change:${creator.user.id}:${ipHash}`,
      p_window_seconds: 900,
      p_max_hits: 6,
    });
    if (limitRes.error) {
      throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Security verification is temporarily unavailable.");
    }
    if (limitRes.data !== true) {
      return NextResponse.json(
        { error: { code: "RATE_LIMITED", message: "Too many password update attempts. Please wait 15 minutes." } },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "900" } }
      );
    }

    const email = creator.user.email || creator.profile.email;
    if (!email) {
      throw new RouteAccessError(409, "EMAIL_MISSING", "No verified email is attached to this account.");
    }

    // Re-authenticate against Supabase Auth using the stateless client, then immediately revoke that ephemeral session.
    const verifier = createPublicClient();
    let verifierSignedIn = false;
    try {
      const { data: verifyData, error: verifyErr } = await verifier.auth.signInWithPassword({
        email,
        password: currentPassword,
      });
      verifierSignedIn = Boolean(verifyData?.session);
      if (authTemporarilyUnavailable(verifyErr)) {
        throw new RouteAccessError(503, "AUTHORIZATION_UNAVAILABLE", "Current password could not be verified. Please retry shortly.");
      }
      if (verifyErr || !verifyData.user || verifyData.user.id !== creator.user.id) {
        throw new RouteAccessError(401, "INVALID_CURRENT_PASSWORD", "Current password is incorrect.");
      }
    } finally {
      if (verifierSignedIn) {
        await verifier.auth.signOut({ scope: "local" }).catch(() => undefined);
      }
    }

    const supabase = await createClient();
    const { error: updateErr } = await supabase.auth.updateUser({ password: newPassword });
    if (updateErr) {
      throw new RouteAccessError(
        authTemporarilyUnavailable(updateErr) ? 503 : 422,
        "PASSWORD_UPDATE_FAILED",
        updateErr.message || "Password could not be updated."
      );
    }

    let otherSessionsRevoked = false;
    let revokeWarning: string | undefined;
    if (revokeOtherSessions) {
      try {
        const { error: revokeErr } = await supabase.auth.signOut({ scope: "others" });
        if (revokeErr) {
          revokeWarning =
            "Your password was updated, but signing out your other devices could not be confirmed. Use 'Sign out other devices' below to retry.";
        } else {
          otherSessionsRevoked = true;
        }
      } catch {
        revokeWarning =
          "Your password was updated, but signing out your other devices could not be confirmed. Use 'Sign out other devices' below to retry.";
      }
    }

    await adminDb.from("security_events").insert({
      event_type: "auth.password_changed",
      actor_user_id: creator.user.id,
      ip_hmac: ipHash,
      endpoint: "/api/auth/password/change",
      severity: revokeOtherSessions && !otherSessionsRevoked ? "medium" : "low",
      details: {
        revoke_requested: revokeOtherSessions,
        revoked_other_sessions: otherSessionsRevoked,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        passwordUpdated: true,
        revokedOtherSessions: otherSessionsRevoked,
        otherSessionsRevoked,
        ...(revokeWarning ? { warning: revokeWarning } : {}),
        message: otherSessionsRevoked
          ? "Password updated and other browser sessions signed out."
          : "Password updated.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
