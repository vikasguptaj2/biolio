import crypto from "node:crypto";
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
  buildCreatorRecoveryCodeHashesForVerification,
  insertCreatorSecurityAudit,
  normalizeRecoveryCode,
  verifyCreatorReauthentication,
} from "@/lib/server/instadm/mfa";
import {
  executeMfaRecoveryFlow,
  MfaRecoveryFlowError,
} from "@/lib/server/instadm/mfa-recover-core";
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
      sessionId: creator.sessionId,
      sessionAmr: creator.sessionAmr,
    });

    const codeHashes = buildCreatorRecoveryCodeHashesForVerification(
      creator.user.id,
      rawCode
    );
    const leaseId = crypto.randomUUID();

    try {
      await executeMfaRecoveryFlow({
        userId: creator.user.id,
        leaseId,
        codeHashes,
        async beginRecovery(input) {
          const { data, error } = await adminDb.rpc("instadm_begin_mfa_recovery", {
            p_user_id: input.userId,
            p_code_hashes: input.codeHashes,
            p_lease_id: input.leaseId,
            p_ttl_seconds: input.ttlSeconds,
          });
          if (error) {
            throw new RouteAccessError(
              503,
              "MFA_UNAVAILABLE",
              "Recovery code verification is temporarily unavailable."
            );
          }
          const parsed = data as Record<string, unknown> | null;
          if (!parsed || parsed.ok !== true || typeof parsed.matched_hash !== "string") {
            return {
              ok: false,
              code:
                parsed && typeof parsed.code === "string"
                  ? parsed.code
                  : "INVALID_RECOVERY_CODE",
            };
          }
          return { ok: true, matchedHash: parsed.matched_hash };
        },
        async renewLease(input) {
          const { data, error } = await adminDb.rpc("instadm_renew_mfa_recovery_lease", {
            p_user_id: input.userId,
            p_lease_id: input.leaseId,
            p_ttl_seconds: input.ttlSeconds,
          });
          if (error) {
            return { ok: false, code: "RENEW_FAILED" };
          }
          const parsed = data as Record<string, unknown> | null;
          return {
            ok: Boolean(parsed && parsed.ok === true),
            code: parsed && typeof parsed.code === "string" ? parsed.code : null,
          };
        },
        async markPendingFinalize(input) {
          const { data, error } = await adminDb.rpc(
            "instadm_mark_mfa_recovery_pending_finalize",
            {
              p_user_id: input.userId,
              p_lease_id: input.leaseId,
              p_code_hash: input.codeHash,
              p_ttl_seconds: input.ttlSeconds,
            }
          );
          if (error) {
            return { ok: false, code: "MARK_PENDING_FAILED" };
          }
          const parsed = data as Record<string, unknown> | null;
          return {
            ok: Boolean(parsed && parsed.ok === true),
            code: parsed && typeof parsed.code === "string" ? parsed.code : null,
          };
        },
        async abortRecovery(input) {
          await adminDb.rpc("instadm_abort_mfa_recovery", {
            p_user_id: input.userId,
            p_lease_id: input.leaseId,
          });
        },
        async finalizeRecovery(input) {
          const { data, error } = await adminDb.rpc("instadm_finalize_mfa_recovery", {
            p_user_id: input.userId,
            p_lease_id: input.leaseId,
            p_code_hash: input.codeHash,
          });
          if (error) {
            return { ok: false, code: "MFA_RESET_FAILED" };
          }
          const parsed = data as Record<string, unknown> | null;
          return {
            ok: Boolean(parsed && parsed.ok === true),
            code: parsed && typeof parsed.code === "string" ? parsed.code : null,
          };
        },
        async listFactors(userId) {
          const listed = await adminDb.auth.admin.mfa.listFactors({ userId });
          if (listed.error) {
            return {
              factors: [],
              error: listed.error.message || "Could not list factors.",
            };
          }
          return {
            factors: (listed.data?.factors || []).map((f) => ({ id: f.id })),
            error: null,
          };
        },
        async deleteFactor(input) {
          const del = await adminDb.auth.admin.mfa.deleteFactor({
            userId: input.userId,
            id: input.factorId,
          });
          return { error: del.error ? del.error.message || "Delete failed." : null };
        },
        async onInvalidCode() {
          await insertCreatorSecurityAudit({
            userId: creator.user.id,
            eventType: "creator.mfa_recovery_failed",
            endpoint: "/api/creator/security/mfa/recover",
            ip,
            severity: "high",
          });
        },
      });
    } catch (err) {
      if (err instanceof MfaRecoveryFlowError) {
        throw new RouteAccessError(err.status, err.code, err.message);
      }
      throw err;
    }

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
