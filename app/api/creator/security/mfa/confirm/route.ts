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
  assertNoActiveMfaRecovery,
  consumeCreatorMfaReplayGuard,
  generateCreatorRecoveryCodes,
  insertCreatorSecurityAudit,
} from "@/lib/server/instadm/mfa";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const ip = resolveClientIp(request.headers);
    const body = await readBoundedJson(
      request,
      4_096,
      "MFA confirmation payload must be a JSON object."
    );

    const factorId = typeof body.factorId === "string" ? body.factorId.trim() : "";
    const code = typeof body.code === "string" ? body.code.replace(/\s+/g, "") : "";
    if (!UUID_REGEX.test(factorId) || !/^\d{6}$/.test(code)) {
      throw new RouteAccessError(
        422,
        "VALIDATION_ERROR",
        "Enter the 6-digit verification code from your authenticator app."
      );
    }

    const adminDb = createAdminClient();
    await assertNoActiveMfaRecovery(creator.user.id);
    const rateRes = await adminDb.rpc("consume_rate_limit", {
      p_bucket_key: `mfa_confirm:${creator.user.id}:${sha256Hex(ip)}`,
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
        "Too many verification attempts. Wait a few minutes before retrying."
      );
    }

    // Pre-generate recovery codes BEFORE activating factor in Supabase Auth so missing
    // recovery secret configuration fails cleanly without leaving TOTP half-enabled.
    const { codes, hashes } = generateCreatorRecoveryCodes(creator.user.id);

    const supabase = await createClient();
    const verified = await supabase.auth.mfa.challengeAndVerify({
      factorId,
      code,
    });

    if (verified.error) {
      await insertCreatorSecurityAudit({
        userId: creator.user.id,
        eventType: "creator.mfa_confirm_failed",
        endpoint: "/api/creator/security/mfa/confirm",
        ip,
        severity: "medium",
      });
      throw new RouteAccessError(
        401,
        "INVALID_MFA_CODE",
        "The 6-digit code was invalid or expired. Try the newest code shown in your app."
      );
    }

    // Record code in replay window so it cannot also be reused on subsequent verify endpoint calls
    await consumeCreatorMfaReplayGuard(creator.user.id, code).catch(() => false);

    const { data: activated, error: actErr } = await adminDb.rpc(
      "instadm_activate_mfa",
      {
        p_user_id: creator.user.id,
        p_recovery_code_hashes: hashes,
      }
    );

    const activatedObj = activated as Record<string, unknown> | null;
    if (actErr || !activatedObj || activatedObj.ok !== true) {
      // Compensate by removing the just-verified TOTP factor so user is never trapped
      // in AAL2 without stored backup recovery codes.
      await adminDb.auth.admin.mfa
        .deleteFactor({ userId: creator.user.id, id: factorId })
        .catch(() => undefined);
      if (activatedObj?.code === "MFA_RECOVERY_IN_PROGRESS") {
        throw new RouteAccessError(
          409,
          "MFA_RECOVERY_IN_PROGRESS",
          "Two-factor recovery is currently in progress. Wait a few seconds and retry."
        );
      }
      throw new RouteAccessError(
        503,
        "MFA_RECOVERY_STORE_FAILED",
        "Backup recovery codes could not be saved safely. Authenticator activation was rolled back; please retry setup."
      );
    }

    await insertCreatorSecurityAudit({
      userId: creator.user.id,
      eventType: "creator.mfa_enabled",
      endpoint: "/api/creator/security/mfa/confirm",
      ip,
      severity: "medium",
      details: { factor_id: factorId, recovery_code_count: codes.length },
    });

    return NextResponse.json(
      {
        ok: true,
        mfaEnabled: true,
        recoveryCodes: codes,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
