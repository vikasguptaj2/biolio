export interface MfaRecoveryFlowDeps {
  userId: string;
  leaseId: string;
  codeHashes: string[];
  leaseTtlSeconds?: number;
  authTimeoutMs?: number;
  finalizeMaxAttempts?: number;
  beginRecovery: (input: {
    userId: string;
    codeHashes: string[];
    leaseId: string;
    ttlSeconds: number;
  }) => Promise<
    | { ok: true; matchedHash: string }
    | { ok: false; code: string; message?: string }
  >;
  renewLease?: (input: {
    userId: string;
    leaseId: string;
    ttlSeconds: number;
  }) => Promise<{ ok: boolean; code?: string | null }>;
  markPendingFinalize?: (input: {
    userId: string;
    leaseId: string;
    codeHash: string;
    ttlSeconds: number;
  }) => Promise<{ ok: boolean; code?: string | null }>;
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

async function runWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs);
      }),
    ]);
    return result;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function listFactorsBounded(
  deps: MfaRecoveryFlowDeps,
  timeoutMs: number
): Promise<{
  factors: Array<{ id: string }>;
  error: string | null;
}> {
  try {
    const race = await runWithTimeout(deps.listFactors(deps.userId), timeoutMs);
    if (race.timedOut) {
      return { factors: [], error: "MFA factor inspection timed out." };
    }
    return race.value;
  } catch {
    return { factors: [], error: "MFA factor inspection failed unexpectedly." };
  }
}

async function deleteFactorBounded(
  deps: MfaRecoveryFlowDeps,
  factorId: string,
  timeoutMs: number
): Promise<{ error: string | null; timedOut: boolean }> {
  try {
    const race = await runWithTimeout(
      deps.deleteFactor({ userId: deps.userId, factorId }),
      timeoutMs
    );
    if (race.timedOut) {
      return { error: "MFA factor deletion timed out.", timedOut: true };
    }
    return { error: race.value.error, timedOut: false };
  } catch {
    return { error: "MFA factor deletion threw unexpectedly.", timedOut: false };
  }
}

/**
 * Coordinates resilient two-phase creator MFA recovery:
 * 1. Acquires row-locked recovery lease (`instadm_begin_mfa_recovery`) matching
 *    an unconsumed backup recovery code hash.
 * 2. Bounds external Auth calls (`listFactors`, `deleteFactor`) with timeouts,
 *    renewing the DB lease before each factor removal.
 * 3. If a `deleteFactor` call fails or times out, re-lists Auth factors cleanly:
 *    - If non-empty or still errored -> aborts the DB lease so backup codes remain intact.
 *    - If Auth confirms `0` factors remain -> proceeds immediately to finalization.
 * 4. Marks `pending_finalize` and retries `finalizeRecovery` on transient DB errors;
 *    never aborts after factors reach 0 so `/api/jobs/reconcile` or retry completes cleanly.
 */
export async function executeMfaRecoveryFlow(
  deps: MfaRecoveryFlowDeps
): Promise<{ matchedHash: string }> {
  const ttlSeconds = Math.max(deps.leaseTtlSeconds ?? 30, 5);
  const authTimeoutMs = Math.max(deps.authTimeoutMs ?? 8_000, 10);
  const finalizeMaxAttempts = Math.max(deps.finalizeMaxAttempts ?? 3, 1);

  const beginRes = await deps.beginRecovery({
    userId: deps.userId,
    codeHashes: deps.codeHashes,
    leaseId: deps.leaseId,
    ttlSeconds,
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

  const listed = await listFactorsBounded(deps, authTimeoutMs);
  if (listed.error) {
    await deps
      .abortRecovery({ userId: deps.userId, leaseId: deps.leaseId })
      .catch(() => undefined);
    throw new MfaRecoveryFlowError(
      503,
      "MFA_RESET_FAILED",
      "Authenticator factor cleanup is temporarily unavailable. Your recovery code was preserved."
    );
  }

  for (const factor of listed.factors) {
    if (deps.renewLease) {
      const renewed = await deps
        .renewLease({
          userId: deps.userId,
          leaseId: deps.leaseId,
          ttlSeconds,
        })
        .catch(() => ({ ok: false, code: "RENEW_FAILED" }));
      if (!renewed.ok) {
        throw new MfaRecoveryFlowError(
          409,
          "MFA_RECOVERY_IN_PROGRESS",
          "Two-factor recovery lease was superseded. Retry recovery shortly."
        );
      }
    }

    const delRes = await deleteFactorBounded(deps, factor.id, authTimeoutMs);
    if (delRes.error) {
      // Re-inspect authoritative Auth state: if Auth actually completed deletion
      // despite an HTTP timeout/transient failure, advance directly to finalization.
      const verifiedAfter = await listFactorsBounded(deps, authTimeoutMs);
      if (!verifiedAfter.error && verifiedAfter.factors.length === 0) {
        break;
      }

      await deps
        .abortRecovery({ userId: deps.userId, leaseId: deps.leaseId })
        .catch(() => undefined);
      throw new MfaRecoveryFlowError(
        503,
        "MFA_RESET_FAILED",
        "Could not remove the lost authenticator factor. Your recovery code was preserved; please retry."
      );
    }
  }

  if (deps.renewLease) {
    const renewed = await deps
      .renewLease({
        userId: deps.userId,
        leaseId: deps.leaseId,
        ttlSeconds,
      })
      .catch(() => ({ ok: false, code: "RENEW_FAILED" }));
    if (!renewed.ok) {
      throw new MfaRecoveryFlowError(
        503,
        "MFA_RESET_FAILED",
        "Authenticator factors were cleared, but recovery lease lapsed during finalization."
      );
    }
  }

  if (deps.markPendingFinalize) {
    await deps
      .markPendingFinalize({
        userId: deps.userId,
        leaseId: deps.leaseId,
        codeHash: beginRes.matchedHash,
        ttlSeconds: Math.max(ttlSeconds * 2, 60),
      })
      .catch(() => undefined);
  }

  let finalRes: { ok: boolean; code?: string | null } = {
    ok: false,
    code: "MFA_RESET_FAILED",
  };
  for (let attempt = 1; attempt <= finalizeMaxAttempts; attempt += 1) {
    try {
      finalRes = await deps.finalizeRecovery({
        userId: deps.userId,
        leaseId: deps.leaseId,
        codeHash: beginRes.matchedHash,
      });
      if (finalRes.ok) {
        return { matchedHash: beginRes.matchedHash };
      }
      if (finalRes.code === "MFA_RECOVERY_LEASE_INVALID") {
        break;
      }
    } catch {
      finalRes = { ok: false, code: "MFA_RESET_FAILED" };
    }
    if (attempt < finalizeMaxAttempts) {
      await new Promise((r) => setTimeout(r, 25 * attempt));
    }
  }

  throw new MfaRecoveryFlowError(
    503,
    finalRes.code || "MFA_RESET_FAILED",
    "Authenticator factors were cleared, and database finalization is pending completion. Retry or refresh shortly."
  );
}
