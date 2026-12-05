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
}

export interface AccountErasureInput {
  userId: string;
  userEmail: string;
  workspaceId: string;
  workspaceSlug: string;
  actorRole: "owner";
  confirmSlug: string;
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
  updateDeletionRequestSummary(requestId: string, summary: string): Promise<void>;
  markDeletionRequestCompleted(requestId: string, requesterEmail: string, summary: string, nowIso: string): Promise<void>;
  insertErasureAuditEvent(input: {
    userId: string;
    workspaceId: string;
    actorRole: string;
    dataRequestId: string;
  }): Promise<void>;
  findInstagramConnectionId(workspaceId: string): Promise<string | null>;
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
  "Closed workspace; unpublished public portfolio; purged Instagram credentials; paused automation rules; anonymized profile and login identity; preserved required audit and financial records.";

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
    };
  } catch {
    return initial;
  }
}

export function serializeErasureProgress(state: ErasureProgressState): string {
  return PROGRESS_PREFIX + JSON.stringify(state);
}

async function persistStepError(
  deps: AccountErasureDeps,
  requestId: string,
  state: ErasureProgressState,
  failedStep: string
): Promise<void> {
  await deps
    .updateDeletionRequestSummary(
      requestId,
      serializeErasureProgress({ ...state, lastFailedStep: failedStep })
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
    state,
  } = input;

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
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state));
    } catch {
      await persistStepError(deps, requestId, state, "audit_log");
      throw new AccountErasureError(
        503,
        "ERASURE_UNAVAILABLE",
        "Account deletion audit record could not be written. Please retry shortly."
      );
    }
  }

  // 2. Purge Instagram credentials & revoke connection
  if (!state.igRevoked) {
    try {
      const connectionId = await deps.findInstagramConnectionId(workspaceId);
      if (connectionId) {
        await deps.deleteInstagramCredentials(connectionId);
        await deps.revokeInstagramConnection(connectionId, nowIso);
      }
      state.igRevoked = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state));
    } catch {
      await persistStepError(deps, requestId, state, "instagram_revocation");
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
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state));
    } catch {
      await persistStepError(deps, requestId, state, "automation_pause");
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
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state));
    } catch {
      await persistStepError(deps, requestId, state, "bio_unpublish");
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
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state));
    } catch {
      await persistStepError(deps, requestId, state, "workspace_close");
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not close workspace. Submit confirmation again to resume closure."
      );
    }
  }

  // 6. Anonymize creator profile
  if (!state.profileAnonymized) {
    try {
      await deps.anonymizeUserProfile(userId, anonymizedEmail, nowIso);
      state.profileAnonymized = true;
      delete state.lastFailedStep;
      await deps.updateDeletionRequestSummary(requestId, serializeErasureProgress(state));
    } catch {
      await persistStepError(deps, requestId, state, "profile_anonymize");
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Could not anonymize user profile. Submit confirmation again to resume closure."
      );
    }
  }

  // 7. Anonymize and ban Supabase Auth identity; durably checkpoint progress before finalization.
  if (!state.authDisabled) {
    try {
      await deps.disableAuthIdentity(userId, anonymizedEmail);
      state.authDisabled = true;
      delete state.lastFailedStep;
      await deps
        .updateDeletionRequestSummary(requestId, serializeErasureProgress(state))
        .catch(() => undefined);
    } catch {
      await persistStepError(deps, requestId, state, "auth_disable");
      throw new AccountErasureError(
        503,
        "ERASURE_INCOMPLETE",
        "Your portfolio is unpublished and profile is closed, but disabling login credentials failed temporarily. Submit confirmation again to finish closure."
      );
    }
  }

  // 8. Finalize DPDP request & clear active session
  try {
    await deps.markDeletionRequestCompleted(requestId, anonymizedEmail, FINAL_SUMMARY, nowIso);
  } catch {
    await persistStepError(deps, requestId, state, "finalize_request");
    throw new AccountErasureError(
      503,
      "ERASURE_INCOMPLETE",
      "Account credentials were disabled; finalizing the closure record is queued for automatic reconciliation."
    );
  }
  await deps.signOutGlobal().catch(() => undefined);

  return {
    ok: true,
    status: "closed_anonymized",
    alreadyCompleted: false,
    dataRequestId: requestId,
    message:
      "Your Biolio workspace has been closed, your public portfolio is unpublished, connected credentials have been purged, your profile and login have been anonymized and disabled, and required audit and financial records remain preserved.",
    steps: state,
  };
}

/**
 * Executes DPDP account closure & anonymization as an idempotent, resumable
 * workflow tracked via `data_requests`. Public bio visibility, credentials, and
 * workspace state are revoked cleanly; financial and audit history remain intact.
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
        "Your Biolio workspace is closed, your public portfolio is unpublished, credentials are purged, your profile and login are anonymized and disabled, and required audit and financial records are preserved.",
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

  const state = parseErasureProgress(existingRequest?.completion_summary ?? null);
  let requestId = existingRequest && ["pending_verification", "verified", "processing"].includes(existingRequest.status)
    ? existingRequest.id
    : null;

  if (!requestId) {
    requestId = await deps.createProcessingDeletionRequest({
      userId: input.userId,
      workspaceId: input.workspaceId,
      requesterEmail: input.userEmail || anonymizedEmail,
      summary: serializeErasureProgress(state),
    });
  }

  return runRemainingErasureSteps(deps, {
    requestId,
    userId: input.userId,
    userEmail: input.userEmail,
    workspaceId: input.workspaceId,
    actorRole: input.actorRole,
    anonymizedEmail,
    nowIso,
    state,
  });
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
    nowIso?: string;
  }
): Promise<AccountErasureResult | null> {
  if (input.existingStatus !== "processing") return null;
  const state = parseErasureProgress(input.existingSummary);
  const startedIrreversibleWork =
    state.auditLogged ||
    state.igRevoked ||
    state.rulesDisabled ||
    state.bioUnpublished ||
    state.workspaceClosed ||
    state.profileAnonymized ||
    state.authDisabled;
  if (!startedIrreversibleWork) return null;

  return runRemainingErasureSteps(deps, {
    requestId: input.requestId,
    userId: input.userId,
    userEmail: input.userEmail,
    workspaceId: input.workspaceId,
    actorRole: "owner",
    anonymizedEmail: buildAnonymizedEmail(input.userId),
    nowIso: input.nowIso || new Date().toISOString(),
    state,
  });
}
