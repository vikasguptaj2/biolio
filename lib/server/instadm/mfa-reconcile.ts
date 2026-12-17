import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export interface MfaReconciliationSummary {
  scanned: number;
  finalizedDisabled: number;
  clearedExpiredLocks: number;
  skippedActive: number;
  errors: number;
}

/**
 * Reconciles interrupted creator MFA recoveries where `recovery_lock_id` was left
 * in `pending_finalize` or expired past `recovery_lock_expires_at`:
 * - Confirms authoritative factor state in Supabase Auth (`admin.mfa.listFactors`).
 * - If 0 factors remain in Auth -> completes `mfa_enabled = false` + clears lock.
 * - If Auth factors still exist after lease expiry -> clears only the lock so
 *   unburned backup recovery codes remain usable on retry.
 */
export async function reconcileInterruptedMfaRecoveries(
  adminDb: AdminDbClient = createAdminClient()
): Promise<MfaReconciliationSummary> {
  const { data: rows, error } = await adminDb.rpc(
    "instadm_list_interrupted_mfa_recoveries",
    { p_limit: 50 }
  );

  if (error || !Array.isArray(rows)) {
    throw new Error("Could not scan interrupted creator MFA recoveries.");
  }

  let finalizedDisabled = 0;
  let clearedExpiredLocks = 0;
  let skippedActive = 0;
  let errors = 0;

  for (const row of rows) {
    const userId = row?.user_id;
    const leaseId = row?.recovery_lock_id;
    if (typeof userId !== "string" || typeof leaseId !== "string") {
      errors += 1;
      continue;
    }

    let factorsRemaining = true;
    try {
      const listed = await adminDb.auth.admin.mfa.listFactors({ userId });
      if (listed.error || !listed.data) {
        errors += 1;
        continue;
      }
      factorsRemaining = (listed.data.factors || []).length > 0;
    } catch {
      errors += 1;
      continue;
    }
    const { data: recData, error: recErr } = await adminDb.rpc(
      "instadm_reconcile_mfa_recovery",
      {
        p_user_id: userId,
        p_lease_id: leaseId,
        p_auth_factors_remaining: factorsRemaining,
      }
    );

    if (recErr || !recData || typeof recData !== "object" || Array.isArray(recData)) {
      errors += 1;
      continue;
    }

    const recObj = recData as Record<string, unknown>;
    if (recObj.ok !== true) {
      if (recObj.code === "MFA_RECOVERY_IN_PROGRESS") {
        skippedActive += 1;
      } else {
        errors += 1;
      }
      continue;
    }

    if (recObj.action === "finalized_mfa_disabled") {
      finalizedDisabled += 1;
      try {
        await adminDb.from("security_events").insert({
          event_type: "creator.mfa_recovery_reconciled",
          actor_user_id: userId,
          ip_hmac: "cron_reconcile",
          endpoint: "/api/jobs/reconcile",
          severity: "high",
          details: { action: "finalized_mfa_disabled" },
        });
      } catch {
        // Audit write failure must not fail MFA reconciliation loop.
      }
    } else if (recObj.action === "cleared_expired_lock_preserved_codes") {
      clearedExpiredLocks += 1;
    }
  }

  return {
    scanned: rows.length,
    finalizedDisabled,
    clearedExpiredLocks,
    skippedActive,
    errors,
  };
}
