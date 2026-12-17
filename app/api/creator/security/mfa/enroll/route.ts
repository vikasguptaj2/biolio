import { NextRequest, NextResponse } from "next/server";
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
  insertCreatorSecurityAudit,
  verifyCreatorReauthentication,
} from "@/lib/server/instadm/mfa";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const body = await readBoundedJson(
      request,
      4_096,
      "MFA enrollment payload must be a JSON object."
    );

    await verifyCreatorReauthentication({
      user: creator.user,
      currentPassword:
        typeof body.currentPassword === "string" ? body.currentPassword : undefined,
      sessionId: creator.sessionId,
      sessionAmr: creator.sessionAmr,
    });

    await assertNoActiveMfaRecovery(creator.user.id);

    const supabase = await createClient();
    const listed = await supabase.auth.mfa.listFactors();
    if (listed.error) {
      throw new RouteAccessError(
        503,
        "MFA_UNAVAILABLE",
        "Could not inspect existing authenticator factors."
      );
    }

    const existingVerified = (listed.data?.all || []).some(
      (f) => f.status === "verified" && f.factor_type === "totp"
    );
    if (existingVerified) {
      throw new RouteAccessError(
        409,
        "MFA_ALREADY_ENABLED",
        "Two-factor authentication is already enabled on this account."
      );
    }

    // Clear stale incomplete enrollment factors so the user can retry cleanly
    for (const stale of listed.data?.all || []) {
      if (stale.status !== "verified" && stale.factor_type === "totp") {
        await supabase.auth.mfa.unenroll({ factorId: stale.id }).catch(() => undefined);
      }
    }

    const friendlyName =
      typeof body.friendlyName === "string" && body.friendlyName.trim()
        ? body.friendlyName.trim().slice(0, 64)
        : "Biolio Authenticator";

    const enrolled = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName,
      issuer: "Biolio",
    });

    if (enrolled.error || !enrolled.data || enrolled.data.type !== "totp") {
      throw new RouteAccessError(
        400,
        "MFA_ENROLL_FAILED",
        enrolled.error?.message || "Could not start authenticator enrollment."
      );
    }

    await insertCreatorSecurityAudit({
      userId: creator.user.id,
      eventType: "creator.mfa_enroll_started",
      endpoint: "/api/creator/security/mfa/enroll",
      ip: resolveClientIp(request.headers),
      severity: "low",
      details: { factor_id: enrolled.data.id },
    });

    return NextResponse.json(
      {
        ok: true,
        factorId: enrolled.data.id,
        totp: {
          qrCode: enrolled.data.totp.qr_code,
          secret: enrolled.data.totp.secret,
          uri: enrolled.data.totp.uri,
        },
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
