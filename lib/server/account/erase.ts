export class AccountErasureError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface DeletionRequestRecord {
  id: string;
  status: string;
  completion_summary: string | null;
}

export interface ErasureProgressState {
  version: 1;
  auditLogged: boolean;
  igRevoked: boolean;
  rulesDisabled: boolean;
  bioUnpublished: boolean;
  workspaceClosed: boolean;
  profileAnonymized: boolean;
  authDisabled: boolean;
  lastFailedStep?: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
}

export interface ClaimDeletionLeaseResult {
  outcome: "claimed" | "in_progress" | "completed" | "legal_hold";
  requestId: string;
  completionSummary: string | null;
}

export interface AccountErasureInput {
  userId: string;
  userEmail: string;
  workspaceId: string;
  workspaceSlug: string;
  actorRole: "owner";
  confirmSlug: string;
  leaseOwner?: string;
  nowIso?: string;
}

export interface AccountErasureDeps {
  findLatestDeletionRequest(userId: string, workspaceId: string): Promise<DeletionRequestRecord | null>;
  createProcessingDeletionRequest(input: {
    userId: string;
    workspaceId: string;
    requesterEmail: string;
    summary: string;
  }): Promise<string>;
  claimDeletionLease?(input: {
    userId: string;
    workspaceId: string;
    requesterEmail: string;
    leaseOwner: string;
    leaseSeconds?: number;
  }): Promise<ClaimDeletionLeaseResult>;
  releaseDeletionLease?(requestId: string, leaseOwner: string): Promise<void>;
  updateDeletionRequestSummary(requestId: string, summary: string, leaseOwner?: string): Promise<void>;
  markDeletionRequestCompleted(
    requestId: string,
    requesterEmail: string,
    summary: string,
    nowIso: string,
    leaseOwner?: string
  ): Promise<void>;
  insertErasureAuditEvent(input: {
    userId: string;
    workspaceId: string;
    actorRole: string;
    dataRequestId: string;
  }): Promise<void>;
  findInstagramConnectionId(workspaceId: string): Promise<string | null>;
  findInstagramConnectionIds?(workspaceId: string): Promise<string[]>;
  checkAccountClosureSafety?(userId: string, primaryWorkspaceId: string): Promise<void>;
  cleanupSecondaryWorkspaces?(userId: string, primaryWorkspaceId: string, nowIso: string): Promise<void>;
  deleteInstagramCredentials(connectionId: string): Promise<void>;
  revokeInstagramConnection(connectionId: string, nowIso: string): Promise<void>;
  disableAutomationRules(workspaceId: string, nowIso: string): Promise<void>;
  unpublishAndAnonymizeBioProfile(workspaceId: string, nowIso: string): Promise<void>;
  closeAndAnonymizeWorkspace(workspaceId: string, nowIso: string): Promise<void>;
  anonymizeUserProfile(userId: string, anonymizedEmail: string, nowIso: string): Promise<void>;
  disableAuthIdentity(userId: string, anonymizedEmail: string): Promise<void>;
  signOutGlobal(): Promise<void>;
}

export interface AccountErasureResult {
  ok: true;
  status: "closed_anonymized";
  alreadyCompleted: boolean;
  dataRequestId: string;
  message: string;
  steps: ErasureProgressState;
}

const PROGRESS_PREFIX = "biolio_erasure_state:";
const FINAL_SUMMARY =
  "Closed workspace; unpublished and anonymized active bio profile; purged Instagram credentials; paused automation rules; anonymized profile and disabled login identity; retained statutory financial/audit records, immutable published snapshot history, and external media assets where applicable.";

export function buildAnonymizedEmail(userId: string): string {
  return `deleted-${userId}@deleted.biolio.invalid`;
}

export function parseErasureProgress(summary: string | null): ErasureProgressState {
  const initial: ErasureProgressState = {
    version: 1,
    auditLogged: false,
    igRevoked: false,
    rulesDisabled: false,
    bioUnpublished: false,
    workspaceClosed: false,
    profileAnonymized: false,
    authDisabled: false,
  };
  if (!summary || !summary.startsWith(PROGRESS_PREFIX)) {
    return initial;
  }
  try {
    const parsed: unknown = JSON.parse(summary.slice(PROGRESS_PREFIX.length));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return initial;
    const raw = parsed as Record<string, unknown>;
    return {
      version: 1,
      auditLogged: raw.auditLogged === true,
      igRevoked: raw.igRevoked === true,
      rulesDisabled: raw.rulesDisabled === true,
      bioUnpublished: raw.bioUnpublished === true,
      workspaceClosed: raw.workspaceClosed === true,
      profileAnonymized: raw.profileAnonymized === true,
      authDisabled: raw.authDisabled === true,
      ...(typeof raw.lastFailedStep === "string" ? { lastFailedStep: raw.lastFailedStep } : {}),
      ...(typeof raw.leaseOwner === "string" ? { leaseOwner: raw.leaseOwner } : {}),
      ...(typeof raw.leaseExpiresAt === "string" ? { leaseExpiresAt: raw.leaseExpiresAt } : {}),
    };
  } catch {
    return initial;
  }
}

export function serializeErasureProgress(state: ErasureProgressState): string {
  return PROGRESS_PREFIX + JSON.stringify(state);
}

function rethrowIfLeaseLost(err: unknown): void {
  if (err instanceof AccountErasureError && err.code === "DELETION_LEASE_LOST") {
    throw err;
  }
}

async function persistStepError(
  deps: AccountErasureDeps,
  requestId: string,
  state: ErasureProgressState,
  failedStep: string,
  leaseOwner?: string
): Promise<void> {
  await deps
    .updateDeletionRequestSummary(
      requestId,
      serializeErasureProgress({ ...state, lastFailedStep: failedStep }),
      leaseOwner
    )
    .catch(() => undefined);
}

async function runRemainingErasureSteps(
  deps: AccountErasureDeps,
  input: {
    requestId: string;
    userId: string;
    userEmail: string;
    workspaceId: string;
    actorRole: "owner";
    anonymizedEmail: string;
    nowIso: string;
    leaseOwner?: string;
    state: ErasureProgressState;
  }
): Promise<AccountErasureResult> {
  const {
    requestId,
    userId,
    workspaceId,
    actorRole,
    anonymizedEmail,
    nowIso,
    leaseOwner,
    state,
  } = input;

  // 0. Multi-workspace safety guard before any audit/mutation when supported
  if (!state.auditLogged && deps.checkAccountClosureSafety) {
    await deps.checkAccountClosureSafety(userId, workspaceId);
  }

  // 1. Mandatory DPDP audit record before mutating PII
  if (!state.auditLogged) {
    try {
      await deps.insertErasureAuditEvent({
        userId,
        workspaceId,
        actorRole,
        dataRequestId: requestId,
      });
      state.auditLogged = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "audit_log", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_UNAVAILABLE",
        "Account deletion audit record could not be written. Please retry shortly."
      );
    }
  }

  // 2. Purge all Instagram credentials & revoke connections (supports 1..N multi-account workspaces)
  if (!state.igRevoked) {
    try {
      const idsToRevoke = deps.findInstagramConnectionIds
        ? await deps.findInstagramConnectionIds(workspaceId)
        : [await deps.findInstagramConnectionId(workspaceId)].filter(
            (id): id is string => Boolean(id)
          );
      for (const connectionId of idsToRevoke) {
        await deps.deleteInstagramCredentials(connectionId);
        await deps.revokeInstagramConnection(connectionId, nowIso);
      }
      state.igRevoked = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "instagram_revocation", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not purge connected integration credentials. Submit confirmation again to resume closure."
      );
    }
  }

  // 3. Pause any stored automation rules defensively
  if (!state.rulesDisabled) {
    try {
      await deps.disableAutomationRules(workspaceId, nowIso);
      state.rulesDisabled = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "automation_pause", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not pause saved automation rules during closure. Submit confirmation again to resume."
      );
    }
  }

  // 4. Immediately unpublish and anonymize public bio profile
  if (!state.bioUnpublished) {
    try {
      await deps.unpublishAndAnonymizeBioProfile(workspaceId, nowIso);
      state.bioUnpublished = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "bio_unpublish", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not unpublish and anonymize your public portfolio. Submit confirmation again to resume."
      );
    }
  }

  // 5. Close & anonymize workspace while preserving workspace slug and financial FK ledger
  if (!state.workspaceClosed) {
    try {
      await deps.closeAndAnonymizeWorkspace(workspaceId, nowIso);
      state.workspaceClosed = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "workspace_close", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not close workspace. Submit confirmation again to resume closure."
      );
    }
  }

  // 5b. Clean up joined/secondary workspaces cleanly (remove memberships, close solo workspaces)
  if (deps.cleanupSecondaryWorkspaces) {
    try {
      await deps.cleanupSecondaryWorkspaces(userId, workspaceId, nowIso);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "secondary_workspace_cleanup", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not clean up secondary workspace memberships. Submit confirmation again to finish closure."
      );
    }
  }

  // 6. Anonymize creator profile
  if (!state.profileAnonymized) {
    try {
      await deps.anonymizeUserProfile(userId, anonymizedEmail, nowIso);
      state.profileAnonymized = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "profile_anonymize", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not anonymize user profile. Submit confirmation again to resume closure."
      );
    }
  }

  // 7. Renew lease right before external Auth ban, then anonymize/ban identity and checkpoint.
  if (!state.authDisabled) {
    try {
      if (deps.claimDeletionLease) {
        await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
      }
      await deps.disableAuthIdentity(userId, anonymizedEmail);
      state.authDisabled = true;
      delete state.lastFailedStep;
      try {
        await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state), leaseOwner);
      } catch (checkpointErr) {
        rethrowIfLeaseLost(checkpointErr);
      }
    } catch (err) {
      rethrowIfLeaseLost(err);
      await persistStepError(deps, requestId, state, "auth_disable", leaseOwner);
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Your portfolio is unpublished and profile is closed, but disabling login credentials failed temporarily. Submit confirmation again to finish closure."
      );
    }
  }

  // 8. Finalize DPDP request (ownership-fenced when leaseOwner is active) & clear active session
  try {
    await deps.markDeletionRequestCompleted(
      requestId,
      anonymizedEmail,
      FINAL_SUMMARY,
      nowIso,
      leaseOwner
    );
  } catch (err) {
    rethrowIfLeaseLost(err);
    await persistStepError(deps, requestId, state, "finalize_request", leaseOwner);
    throw new AccountErasureError(
      503,
      "ERASURE_INCOMPLETE",
      "Account credentials were disabled; finalizing the closure record is queued for automatic reconciliation."
    );
  }
  delete state.leaseOwner;
  delete state.leaseExpiresAt;
  await deps.signOutGlobal().catch(() => undefined);

  return {
    ok: true,
    status: "closed_anonymized",
    alreadyCompleted: false,
    dataRequestId: requestId,
    message:
      "Your Biolio workspace is closed, your active portfolio is unpublished and anonymized, integration credentials are purged, and your login identity is disabled. Statutory financial/audit records, published snapshots, and external media assets remain retained where applicable.",
    steps: state,
  };
}

/**
 * Executes DPDP account closure & anonymization as an idempotent, resumable
 * workflow tracked via `data_requests`. Public bio visibility, credentials, and
 * workspace state are revoked cleanly; statutory audit/financial records and
 * external media/snapshot history remain retained where applicable.
 */
export async function executeAccountErasure(
  deps: AccountErasureDeps,
  input: AccountErasureInput
): Promise<AccountErasureResult> {
  const confirmSlug = input.confirmSlug.trim().toLowerCase();
  if (confirmSlug !== input.workspaceSlug.toLowerCase()) {
    throw new AccountErasureError(
      422,
      "CONFIRMATION_MISMATCH",
      `To confirm deletion, you must type your exact workspace handle: "${input.workspaceSlug}".`
    );
  }

  const nowIso = input.nowIso || new Date().toISOString();
  const anonymizedEmail = buildAnonymizedEmail(input.userId);
  let requestId: string;
  let state: ErasureProgressState;
  const leaseOwner =
    input.leaseOwner || `erase:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;

  if (deps.claimDeletionLease) {
    const claimed = await deps.claimDeletionLease({
      userId: input.userId,
      workspaceId: input.workspaceId,
      requesterEmail: input.userEmail || anonymizedEmail,
      leaseOwner,
      leaseSeconds: 60,
    });

    if (claimed.outcome === "legal_hold") {
      throw new AccountErasureError(
        409,
        "LEGAL_HOLD",
        "Account closure is temporarily paused due to an active compliance legal hold."
      );
    }
    if (claimed.outcome === "in_progress") {
      throw new AccountErasureError(
        409,
        "DELETION_IN_PROGRESS",
        "Account closure is already running for this workspace. Wait a moment before refreshing."
      );
    }
    if (claimed.outcome === "completed") {
      await deps.signOutGlobal().catch(() => undefined);
      return {
        ok: true,
        status: "closed_anonymized",
        alreadyCompleted: true,
        dataRequestId: claimed.requestId,
        message:
          "Your Biolio workspace is closed, your active portfolio is unpublished and anonymized, credentials are purged, and your login identity is disabled.",
        steps: {
          version: 1,
          auditLogged: true,
          igRevoked: true,
          rulesDisabled: true,
          bioUnpublished: true,
          workspaceClosed: true,
          profileAnonymized: true,
          authDisabled: true,
        },
      };
    }

    requestId = claimed.requestId;
    state = parseErasureProgress(claimed.completionSummary);
  } else {
    const existingRequest = await deps.findLatestDeletionRequest(input.userId, input.workspaceId);

    if (existingRequest?.status === "legal_hold") {
      throw new AccountErasureError(
        409,
        "LEGAL_HOLD",
        "Account closure is temporarily paused due to an active compliance legal hold."
      );
    }

    if (existingRequest?.status === "completed") {
      await deps.signOutGlobal().catch(() => undefined);
      return {
        ok: true,
        status: "closed_anonymized",
        alreadyCompleted: true,
        dataRequestId: existingRequest.id,
        message:
          "Your Biolio workspace is closed, your active portfolio is unpublished and anonymized, credentials are purged, and your login identity is disabled.",
        steps: {
          version: 1,
          auditLogged: true,
          igRevoked: true,
          rulesDisabled: true,
          bioUnpublished: true,
          workspaceClosed: true,
          profileAnonymized: true,
          authDisabled: true,
        },
      };
    }

    state = parseErasureProgress(existingRequest?.completion_summary ?? null);
    const activeId =
      existingRequest &&
      ["pending_verification", "verified", "processing"].includes(existingRequest.status)
        ? existingRequest.id
        : null;

    requestId =
      activeId ||
      (await deps.createProcessingDeletionRequest({
        userId: input.userId,
        workspaceId: input.workspaceId,
        requesterEmail: input.userEmail || anonymizedEmail,
        summary: serializeErasureProgress(state),
      }));
  }

  try {
    return await runRemainingErasureSteps(deps, {
      requestId,
      userId: input.userId,
      userEmail: input.userEmail,
      workspaceId: input.workspaceId,
      actorRole: input.actorRole,
      anonymizedEmail,
      nowIso,
      leaseOwner: deps.claimDeletionLease ? leaseOwner : undefined,
      state,
    });
  } finally {
    if (deps.releaseDeletionLease) {
      await deps.releaseDeletionLease(requestId, leaseOwner).catch(() => undefined);
    }
  }
}

/**
 * Resumes an interrupted owner-initiated `processing` deletion request safely
 * inside background reconciliation (e.g. if finalizing `data_requests` failed
 * after `disableAuthIdentity` already banned the creator's login).
 */
export async function resumeStalledDeletionRequest(
  deps: AccountErasureDeps,
  input: {
    requestId: string;
    userId: string;
    userEmail: string;
    workspaceId: string;
    existingStatus: string;
    existingSummary: string | null;
    leaseOwner?: string;
    nowIso?: string;
  }
): Promise<AccountErasureResult | null> {
  if (input.existingStatus !== "processing") return null;
  let state = parseErasureProgress(input.existingSummary);
  const startedIrreversibleWork =
    state.auditLogged ||
    state.igRevoked ||
    state.rulesDisabled ||
    state.bioUnpublished ||
    state.workspaceClosed ||
    state.profileAnonymized ||
    state.authDisabled;
  if (!startedIrreversibleWork) return null;

  const leaseOwner =
    input.leaseOwner || `reconcile:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;

  if (deps.claimDeletionLease) {
    const claimed = await deps.claimDeletionLease({
      userId: input.userId,
      workspaceId: input.workspaceId,
      requesterEmail: input.userEmail || buildAnonymizedEmail(input.userId),
      leaseOwner,
      leaseSeconds: 60,
    });
    if (claimed.outcome !== "claimed" || claimed.requestId !== input.requestId) {
      return null;
    }
    state = parseErasureProgress(claimed.completionSummary);
  }

  try {
    return await runRemainingErasureSteps(deps, {
      requestId: input.requestId,
      userId: input.userId,
      userEmail: input.userEmail,
      workspaceId: input.workspaceId,
      actorRole: "owner",
      anonymizedEmail: buildAnonymizedEmail(input.userId),
      nowIso: input.nowIso || new Date().toISOString(),
      leaseOwner: deps.claimDeletionLease ? leaseOwner : undefined,
      state,
    });
  } catch (err) {
    if (err instanceof AccountErasureError && err.code === "DELETION_LEASE_LOST") {
      return null;
    }
    throw err;
  } finally {
    if (deps.releaseDeletionLease) {
      await deps.releaseDeletionLease(input.requestId, leaseOwner).catch(() => undefined);
    }
  }
}
