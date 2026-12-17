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
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const body = await readBoundedJson(
      request,
      4_096,
      "MFA disable payload must be a JSON object."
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
        "Could not inspect authenticator factors."
      );
    }

    for (const factor of listed.data?.all || []) {
      const removed = await supabase.auth.mfa.unenroll({ factorId: factor.id });
      if (removed.error) {
        throw new RouteAccessError(
          400,
          "MFA_UNENROLL_FAILED",
          removed.error.message || "Could not remove authenticator factor."
        );
      }
    }

    const adminDb = createAdminClient();
    const { data: disabledOk, error: rpcErr } = await adminDb.rpc(
      "instadm_disable_mfa",
      { p_user_id: creator.user.id }
    );
    if (rpcErr) {
      throw new RouteAccessError(
        503,
        "MFA_DISABLE_FAILED",
        "Authenticator factors were removed, but two-factor recovery state could not be cleared."
      );
    }
    if (disabledOk !== true) {
      await assertNoActiveMfaRecovery(creator.user.id);
      throw new RouteAccessError(
        503,
        "MFA_DISABLE_FAILED",
        "Two-factor security state was not found or could not be cleared."
      );
    }

    await supabase.auth.refreshSession().catch(() => undefined);

    await insertCreatorSecurityAudit({
      userId: creator.user.id,
      eventType: "creator.mfa_disabled",
      endpoint: "/api/creator/security/mfa/disable",
      ip: resolveClientIp(request.headers),
      severity: "high",
    });

    return NextResponse.json(
      { ok: true, mfaEnabled: false },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
