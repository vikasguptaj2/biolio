export interface MfaRecoveryFlowDeps {
  userId: string;
  leaseId: string;
  codeHashes: string[];
  beginRecovery: (input: {
    userId: string;
    codeHashes: string[];
    leaseId: string;
    ttlSeconds: number;
  }) => Promise<
    | { ok: true; matchedHash: string }
    | { ok: false; code: string; message?: string }
  >;
  abortRecovery: (input: { userId: string; leaseId: string }) => Promise<void>;
  finalizeRecovery: (input: {
    userId: string;
    leaseId: string;
    codeHash: string;
  }) => Promise<{ ok: boolean; code?: string | null }>;
  listFactors: (userId: string) => Promise<{
    factors: Array<{ id: string }>;
    error: string | null;
  }>;
  deleteFactor: (input: {
    userId: string;
    factorId: string;
  }) => Promise<{ error: string | null }>;
  onInvalidCode?: () => Promise<void>;
}

export class MfaRecoveryFlowError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "MfaRecoveryFlowError";
    this.status = status;
    this.code = code;
  }
}

/**
 * Coordinates two-phase recovery:
 * 1. Validates & leases recovery code under `SELECT ... FOR UPDATE` (`instadm_begin_mfa_recovery`).
 * 2. Deletes Supabase Auth MFA factors.
 * 3. If Auth factor listing or deletion fails, aborts the lease so the recovery code stays unburned.
 * 4. Only after Auth factor cleanup succeeds, finalizes consumption + disables MFA atomically.
 */
export async function executeMfaRecoveryFlow(
  deps: MfaRecoveryFlowDeps
): Promise<{ matchedHash: string }> {
  const beginRes = await deps.beginRecovery({
    userId: deps.userId,
    codeHashes: deps.codeHashes,
    leaseId: deps.leaseId,
    ttlSeconds: 30,
  });

  if (!beginRes.ok) {
    if (beginRes.code === "MFA_RECOVERY_IN_PROGRESS") {
      throw new MfaRecoveryFlowError(
        409,
        "MFA_RECOVERY_IN_PROGRESS",
        "Another two-factor recovery attempt is already in progress. Retry in a few seconds."
      );
    }
    if (beginRes.code === "MFA_NOT_ENABLED") {
      throw new MfaRecoveryFlowError(
        409,
        "MFA_NOT_ENABLED",
        "Two-factor authentication is not enabled on this account."
      );
    }
    if (deps.onInvalidCode) {
      await deps.onInvalidCode();
    }
    throw new MfaRecoveryFlowError(
      401,
      "INVALID_RECOVERY_CODE",
      "Invalid or already used backup recovery code."
    );
  }

  let listed: Awaited<ReturnType<MfaRecoveryFlowDeps["listFactors"]>>;
  try {
    listed = await deps.listFactors(deps.userId);
  } catch {
    await deps.abortRecovery({ userId: deps.userId, leaseId: deps.leaseId }).catch(() => undefined);
    throw new MfaRecoveryFlowError(
      503,
      "MFA_RESET_FAILED",
      "Authenticator factor cleanup is temporarily unavailable. Your recovery code was preserved."
    );
  }

  if (listed.error) {
    await deps.abortRecovery({ userId: deps.userId, leaseId: deps.leaseId }).catch(() => undefined);
    throw new MfaRecoveryFlowError(
      503,
      "MFA_RESET_FAILED",
      "Authenticator factor cleanup failed. Your recovery code was preserved."
    );
  }

  for (const factor of listed.factors) {
    let delRes: { error: string | null };
    try {
      delRes = await deps.deleteFactor({ userId: deps.userId, factorId: factor.id });
    } catch {
      delRes = { error: "MFA factor deletion threw unexpectedly." };
    }
    if (delRes.error) {
      await deps.abortRecovery({ userId: deps.userId, leaseId: deps.leaseId }).catch(() => undefined);
      throw new MfaRecoveryFlowError(
        503,
        "MFA_RESET_FAILED",
        "Could not remove the lost authenticator factor. Your recovery code was preserved; please retry."
      );
    }
  }

  const finalRes = await deps.finalizeRecovery({
    userId: deps.userId,
    leaseId: deps.leaseId,
    codeHash: beginRes.matchedHash,
  });

  if (!finalRes.ok) {
    throw new MfaRecoveryFlowError(
      503,
      finalRes.code || "MFA_RESET_FAILED",
      "Authenticator factors were cleared, but database finalization failed. Please retry or contact support."
    );
  }

  return { matchedHash: beginRes.matchedHash };
}
