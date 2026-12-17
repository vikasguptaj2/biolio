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
  generateCreatorRecoveryCodes,
  insertCreatorSecurityAudit,
  verifyCreatorReauthentication,
} from "@/lib/server/instadm/mfa";
import { throwInstadmRpcError } from "@/lib/server/instadm/access";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    if (creator.mfaState !== "verified") {
      throw new RouteAccessError(
        409,
        "MFA_NOT_ENABLED",
        "Enable two-factor authentication before regenerating recovery codes."
      );
    }

    const body = await readBoundedJson(
      request,
      4_096,
      "Recovery code regeneration payload must be a JSON object."
    );
    await verifyCreatorReauthentication({
      user: creator.user,
      currentPassword:
        typeof body.currentPassword === "string" ? body.currentPassword : undefined,
      sessionId: creator.sessionId,
      sessionAmr: creator.sessionAmr,
    });

    await assertNoActiveMfaRecovery(creator.user.id);

    const { codes, hashes } = generateCreatorRecoveryCodes(creator.user.id);
    const adminDb = createAdminClient();
    const { data, error } = await adminDb.rpc(
      "instadm_regenerate_recovery_codes",
      {
        p_user_id: creator.user.id,
        p_recovery_code_hashes: hashes,
      }
    );
    if (error) {
      throw new RouteAccessError(
        500,
        "MFA_RECOVERY_REGENERATE_FAILED",
        "Could not regenerate recovery codes."
      );
    }
    const parsed = data as Record<string, unknown> | null;
    if (!parsed || parsed.ok !== true) {
      throwInstadmRpcError(parsed, "Could not regenerate recovery codes.");
    }

    await insertCreatorSecurityAudit({
      userId: creator.user.id,
      eventType: "creator.mfa_recovery_codes_regenerated",
      endpoint: "/api/creator/security/mfa/recovery-codes/regenerate",
      ip: resolveClientIp(request.headers),
      severity: "medium",
      details: { recovery_code_count: codes.length },
    });

    return NextResponse.json(
      { ok: true, recoveryCodes: codes },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
