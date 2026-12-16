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
  consumeCreatorMfaReplayGuard,
  insertCreatorSecurityAudit,
} from "@/lib/server/instadm/mfa";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator({ allowMfaPending: true });
    const ip = resolveClientIp(request.headers);
    const body = await readBoundedJson(
      request,
      4_096,
      "MFA challenge payload must be a JSON object."
    );

    const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
    if (!/^\d{6}$/.test(code)) {
      throw new RouteAccessError(
        422,
        "VALIDATION_ERROR",
        "Enter the 6-digit code from your authenticator app."
      );
    }

    const adminDb = createAdminClient();
    const rateRes = await adminDb.rpc("consume_rate_limit", {
      p_bucket_key: `mfa_verify:${creator.user.id}:${sha256Hex(ip)}`,
      p_window_seconds: 300,
      p_max_hits: 10,
    });
    if (rateRes.error) {
      throw new RouteAccessError(
        503,
        "MFA_UNAVAILABLE",
        "Two-factor rate control is temporarily unavailable."
      );
    }
    if (rateRes.data !== true) {
      throw new RouteAccessError(
        429,
        "RATE_LIMITED",
        "Too many failed two-factor attempts. Wait a few minutes before retrying."
      );
    }

    const supabase = await createClient();
    const listed = await supabase.auth.mfa.listFactors();
    if (listed.error) {
      throw new RouteAccessError(
        503,
        "MFA_UNAVAILABLE",
        "Could not inspect authenticator factors."
      );
    }

    const requestedFactorId =
      typeof body.factorId === "string" ? body.factorId.trim() : "";
    const verifiedTotp = (listed.data?.totp || []).filter((f) => f.status === "verified");
    const targetFactor = requestedFactorId
      ? verifiedTotp.find((f) => UUID_REGEX.test(requestedFactorId) && f.id === requestedFactorId)
      : verifiedTotp[0];

    if (!targetFactor) {
      throw new RouteAccessError(
        409,
        "MFA_NOT_ENROLLED",
        "No verified authenticator factor was found for this account."
      );
    }

    const freshCode = await consumeCreatorMfaReplayGuard(creator.user.id, code);
    if (!freshCode) {
      await insertCreatorSecurityAudit({
        userId: creator.user.id,
        eventType: "creator.mfa_code_replay_blocked",
        endpoint: "/api/creator/security/mfa/verify",
        ip,
        severity: "high",
      });
      throw new RouteAccessError(
        409,
        "MFA_CODE_REUSED",
        "This verification code has already been used. Wait for the next 6-digit code."
      );
    }

    const verified = await supabase.auth.mfa.challengeAndVerify({
      factorId: targetFactor.id,
      code,
    });
    if (verified.error) {
      await insertCreatorSecurityAudit({
        userId: creator.user.id,
        eventType: "creator.mfa_verify_failed",
        endpoint: "/api/creator/security/mfa/verify",
        ip,
        severity: "medium",
      });
      throw new RouteAccessError(
        401,
        "INVALID_MFA_CODE",
        "Incorrect or expired authenticator code."
      );
    }

    await insertCreatorSecurityAudit({
      userId: creator.user.id,
      eventType: "creator.mfa_verified",
      endpoint: "/api/creator/security/mfa/verify",
      ip,
      severity: "low",
    });

    return NextResponse.json(
      { ok: true, aal: "aal2" },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
