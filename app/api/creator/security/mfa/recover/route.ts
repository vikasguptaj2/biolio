import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/lib/admin-auth";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import {
  hashCreatorRecoveryCode,
  insertCreatorSecurityAudit,
  normalizeRecoveryCode,
  verifyCreatorReauthentication,
} from "@/lib/server/instadm/mfa";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator({ allowMfaPending: true });
    const ip = resolveClientIp(request.headers);
    const body = await readBoundedJson(
      request,
      4_096,
      "MFA recovery payload must be a JSON object."
    );

    const rawCode =
      typeof body.recoveryCode === "string"
        ? body.recoveryCode
        : typeof body.code === "string"
          ? body.code
          : "";
    const normalized = normalizeRecoveryCode(rawCode);
    if (normalized.length < 8 || normalized.length > 32) {
      throw new RouteAccessError(
        422,
        "VALIDATION_ERROR",
        "Enter one of your single-use backup recovery codes."
      );
    }

    const adminDb = createAdminClient();
    const rateRes = await adminDb.rpc("consume_rate_limit", {
      p_bucket_key: `mfa_recover:${creator.user.id}:${sha256Hex(ip)}`,
      p_window_seconds: 900,
      p_max_hits: 5,
    });
    if (rateRes.error) {
      throw new RouteAccessError(
        503,
        "MFA_UNAVAILABLE",
        "Recovery rate control is temporarily unavailable."
      );
    }
    if (rateRes.data !== true) {
      throw new RouteAccessError(
        429,
        "RATE_LIMITED",
        "Too many recovery attempts. Wait 15 minutes before trying again."
      );
    }

    const currentPassword =
      typeof body.currentPassword === "string" ? body.currentPassword : undefined;

    await verifyCreatorReauthentication({
      user: creator.user,
      currentPassword,
    });

    const codeHash = hashCreatorRecoveryCode(creator.user.id, rawCode);
    const { data: consumed, error: consumeErr } = await adminDb.rpc(
      "instadm_consume_recovery_code",
      {
        p_user_id: creator.user.id,
        p_code_hash: codeHash,
      }
    );

    if (consumeErr) {
      throw new RouteAccessError(
        503,
        "MFA_UNAVAILABLE",
        "Recovery code verification is temporarily unavailable."
      );
    }

    if (consumed !== true) {
      await insertCreatorSecurityAudit({
        userId: creator.user.id,
        eventType: "creator.mfa_recovery_failed",
        endpoint: "/api/creator/security/mfa/recover",
        ip,
        severity: "high",
      });
      throw new RouteAccessError(
        401,
        "INVALID_RECOVERY_CODE",
        "Invalid or already used backup recovery code."
      );
    }

    // Remove enrolled Supabase Auth TOTP factors and clear MFA backup state so the user can sign in cleanly
    const listed = await adminDb.auth.admin.mfa.listFactors({
      userId: creator.user.id,
    });
    if (listed.error) {
      throw new RouteAccessError(
        500,
        "MFA_RESET_FAILED",
        "Recovery code accepted, but authenticator factor cleanup failed."
      );
    }
    for (const factor of listed.data?.factors || []) {
      const del = await adminDb.auth.admin.mfa.deleteFactor({
        userId: creator.user.id,
        id: factor.id,
      });
      if (del.error) {
        throw new RouteAccessError(
          500,
          "MFA_RESET_FAILED",
          "Could not remove the lost authenticator factor."
        );
      }
    }

    await adminDb.rpc("instadm_disable_mfa", { p_user_id: creator.user.id });

    await insertCreatorSecurityAudit({
      userId: creator.user.id,
      eventType: "creator.mfa_recovered_and_reset",
      endpoint: "/api/creator/security/mfa/recover",
      ip,
      severity: "high",
    });

    const supabase = await createClient();
    const hasPasswordIdentity = Boolean(
      creator.user.identities?.some((i) => i.provider === "email")
    );
    let sessionRefreshed = false;

    // `admin.mfa.deleteFactor` revokes prior sessions; re-issue session in-place for password-verified creators.
    if (hasPasswordIdentity && currentPassword && creator.user.email) {
      const signed = await supabase.auth.signInWithPassword({
        email: creator.user.email,
        password: currentPassword,
      });
      sessionRefreshed = Boolean(signed.data?.session && !signed.error);
    }
    if (!sessionRefreshed) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    }

    return NextResponse.json(
      {
        ok: true,
        mfaReset: true,
        requiresFreshSignIn: !sessionRefreshed,
        nextPath: sessionRefreshed
          ? "/dashboard/settings?mfa_reset=1"
          : "/signin?mfa=recovered",
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
