import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyCreatorAuthState } from "../lib/creator-auth-state.ts";
import { validatePasswordPolicy } from "../lib/password-policy.ts";
import { creatorAuthOriginAllowed } from "../lib/creator-auth-flow.ts";
import {
  extractJwtAmrMethods,
  extractJwtSessionId,
  isVerifiedRecoveryCallbackGrant,
  recoveryReplayBucketKey,
  signRecoveryMarker,
  verifyRecoveryMarker,
} from "../lib/recovery-marker.ts";
import {
  AccountErasureError,
  executeAccountErasure,
  parseErasureProgress,
  resumeStalledDeletionRequest,
} from "../lib/server/account/erase.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readRel = (relPath) => fs.readFileSync(path.join(ROOT, relPath), "utf8");

test("AUTH-01: classifyCreatorAuthState covers all 8 normalized creator states fail-closed", () => {
  // 1. anonymous
  assert.deepEqual(
    classifyCreatorAuthState({ hasUser: false, emailConfirmed: false }).authState,
    "anonymous"
  );

  // 2. service_unavailable (auth outage)
  const authOutage = classifyCreatorAuthState({
    authUnavailable: true,
    hasUser: false,
    emailConfirmed: false,
  });
  assert.equal(authOutage.authState, "service_unavailable");
  assert.equal(authOutage.isAccessUnavailable, true);

  // 2b. service_unavailable (DB query failure never falsifies anonymous or missing profile)
  const dbOutage = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profileError: true,
  });
  assert.equal(dbOutage.authState, "service_unavailable");
  assert.equal(dbOutage.isAccessUnavailable, true);

  // 3. unverified
  assert.equal(
    classifyCreatorAuthState({ hasUser: true, emailConfirmed: false }).authState,
    "unverified"
  );

  // 4. inconsistent_state variants
  const missingProfile = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: null,
  });
  assert.equal(missingProfile.authState, "inconsistent_state");
  assert.equal(missingProfile.inconsistentReason, "PROFILE_MISSING");
  assert.equal(missingProfile.isAccessUnavailable, false);

  const adminInCreator = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    isAdminIdentity: true,
  });
  assert.equal(adminInCreator.authState, "inconsistent_state");
  assert.equal(adminInCreator.inconsistentReason, "ADMIN_IDENTITY_CANNOT_BE_CREATOR");

  const multiMemberships = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [
      { workspace_id: "w-1", role: "owner", status: "active" },
      { workspace_id: "w-2", role: "editor", status: "active" },
    ],
  });
  assert.equal(multiMemberships.authState, "inconsistent_state");
  assert.equal(multiMemberships.inconsistentReason, "WORKSPACE_AMBIGUOUS");

  const removedOwnerMembership = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [],
    ownedWorkspaces: [{ id: "w-1" }],
    nonActiveMembershipForOwnedWorkspace: true,
  });
  assert.equal(removedOwnerMembership.authState, "inconsistent_state");
  assert.equal(removedOwnerMembership.inconsistentReason, "MEMBERSHIP_INACTIVE");
  assert.equal(removedOwnerMembership.membership, null);

  // 5. suspended
  const suspendedProfile = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "suspended" },
    activeMemberships: [{ workspace_id: "w-1", role: "owner", status: "active" }],
    workspace: { id: "w-1", name: "Studio", slug: "studio", status: "active" },
  });
  assert.equal(suspendedProfile.authState, "suspended");
  assert.equal(suspendedProfile.isSuspended, true);

  // 6. active_no_workspace
  const preOnboarding = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [],
    ownedWorkspaces: [],
  });
  assert.equal(preOnboarding.authState, "active_no_workspace");
  assert.equal(preOnboarding.workspaceId, null);

  // 7. workspace_unavailable (closed or suspended workspace)
  const closedWorkspace = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [{ workspace_id: "w-1", role: "owner", status: "active" }],
    workspace: { id: "w-1", name: "[Deleted]", slug: "studio", status: "closed_anonymized" },
  });
  assert.equal(closedWorkspace.authState, "workspace_unavailable");
  assert.equal(closedWorkspace.isSuspended, true);

  // 8. active_with_workspace (active & past_due both permitted cleanly)
  const activePastDue = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [{ workspace_id: "w-1", role: "owner", status: "active" }],
    workspace: { id: "w-1", name: "Studio", slug: "studio", status: "past_due" },
  });
  assert.equal(activePastDue.authState, "active_with_workspace");
  assert.equal(activePastDue.membership?.role, "owner");
  assert.equal(activePastDue.isSuspended, false);
});

test("Password policy enforces length, character classes, non-triviality, and current-password separation", () => {
  assert.equal(validatePasswordPolicy("short1").valid, false);
  assert.equal(validatePasswordPolicy("onlyletters").valid, false);
  assert.equal(validatePasswordPolicy("12345678").valid, false);
  assert.equal(validatePasswordPolicy("password123").valid, false);
  assert.equal(
    validatePasswordPolicy("AriaCreator", { email: "ariacreator@example.com" }).valid,
    false
  );
  assert.equal(
    validatePasswordPolicy("Creator99!", { currentPassword: "Creator99!" }).valid,
    false
  );

  const fair = validatePasswordPolicy("Studio42");
  assert.equal(fair.valid, true);
  assert.equal(fair.strength, "fair");

  const strong = validatePasswordPolicy("BiolioStudio!2026");
  assert.equal(strong.valid, true);
  assert.equal(strong.strength, "strong");
});

test("Callback origin validation supports configured apex and exact www counterparts without loosening other hosts", () => {
  const allowed = ["https://biolio.site", "https://creator-preview.vercel.app"];
  assert.equal(creatorAuthOriginAllowed("https://biolio.site", allowed, false), true);
  assert.equal(creatorAuthOriginAllowed("https://www.biolio.site", allowed, false), true);
  assert.equal(creatorAuthOriginAllowed("https://evil.biolio.site", allowed, false), false);
  assert.equal(creatorAuthOriginAllowed("http://www.biolio.site", allowed, false), false);
});

test("AUTH-05: account deletion persists authDisabled checkpoint and server reconciliation finishes stalled closure", async () => {
  const store = {
    request: null,
    authDisables: 0,
    finalizeAttempts: 0,
    signOuts: 0,
    failFinalize: true,
  };

  const deps = {
    async findLatestDeletionRequest() {
      return store.request ? { ...store.request } : null;
    },
    async createProcessingDeletionRequest(entry) {
      store.request = {
        id: "dr-stall",
        status: "processing",
        completion_summary: entry.summary,
        requester_email: entry.requesterEmail,
      };
      return "dr-stall";
    },
    async updateDeletionRequestSummary(requestId, summary) {
      if (store.request?.id === requestId) {
        store.request.completion_summary = summary;
      }
    },
    async markDeletionRequestCompleted(requestId, requesterEmail, summary) {
      store.finalizeAttempts += 1;
      if (store.failFinalize) throw new Error("transient DB timeout on finalize");
      if (store.request?.id === requestId) {
        store.request.status = "completed";
        store.request.requester_email = requesterEmail;
        store.request.completion_summary = summary;
      }
    },
    async insertErasureAuditEvent() {},
    async findInstagramConnectionId() { return null; },
    async deleteInstagramCredentials() {},
    async revokeInstagramConnection() {},
    async disableAutomationRules() {},
    async unpublishAndAnonymizeBioProfile() {},
    async closeAndAnonymizeWorkspace() {},
    async anonymizeUserProfile() {},
    async disableAuthIdentity() {
      store.authDisables += 1;
    },
    async signOutGlobal() {
      store.signOuts += 1;
    },
  };

  await assert.rejects(
    () =>
      executeAccountErasure(deps, {
        userId: "user-9",
        userEmail: "creator@example.invalid",
        workspaceId: "ws-9",
        workspaceSlug: "stalled-handle",
        actorRole: "owner",
        confirmSlug: "stalled-handle",
      }),
    (err) => err instanceof AccountErasureError && err.code === "ERASURE_INCOMPLETE"
  );

  // Even when Auth identity is banned and Step 8 fails transiently, authDisabled is durably saved.
  const progress = parseErasureProgress(store.request?.completion_summary ?? null);
  assert.equal(progress.authDisabled, true);
  assert.equal(progress.lastFailedStep, "finalize_request");
  assert.equal(store.authDisables, 1);
  assert.equal(store.request?.status, "processing");

  // Reconciler resumes without calling disableAuthIdentity again or needing user confirmSlug.
  store.failFinalize = false;
  const reconciled = await resumeStalledDeletionRequest(deps, {
    requestId: store.request.id,
    userId: "user-9",
    userEmail: "creator@example.invalid",
    workspaceId: "ws-9",
    existingStatus: store.request.status,
    existingSummary: store.request.completion_summary,
  });

  assert.equal(reconciled?.status, "closed_anonymized");
  assert.equal(store.authDisables, 1);
  assert.equal(store.request?.status, "completed");
});

test("AUTH-02, Settings, Export & Reconcile structural security invariants", () => {
  // Single authoritative session resolver across server, guard, delete
  const serverTs = readRel("lib/supabase/server.ts");
  assert.match(serverTs, /getCachedCreatorSessionContext/);
  assert.match(serverTs, /export const getSessionContext = getCachedCreatorSessionContext/);
  const guardTs = readRel("lib/server/http/guard.ts");
  assert.match(guardTs, /export const getCachedCreatorSessionContext\s*=\s*cache\(resolveCreatorSessionContextUncached\)/);
  assert.match(guardTs, /export async function resolveCreatorSessionContext/);
  assert.match(guardTs, /export async function requireAuthenticatedCreator/);
  const deleteTs = readRel("app/api/account/delete/route.ts");
  assert.match(deleteTs, /resolveCreatorSessionContext/);

  // Recovery flow strictly separated from authenticated password change
  const callbackTs = readRel("app/auth/callback/route.ts");
  assert.match(callbackTs, /setRecoveryCookie/);
  assert.match(callbackTs, /isVerifiedRecoveryCallbackGrant/);
  assert.doesNotMatch(callbackTs, /type\s*===\s*["']recovery["']\s*\|\|/);
  const resetPageTs = readRel("app/auth/reset-password/page.tsx");
  assert.match(resetPageTs, /resolveVerifiedRecoverySession/);
  assert.match(resetPageTs, /signed_in_needs_settings/);
  const resetApiTs = readRel("app/api/auth/password/reset/route.ts");
  assert.match(resetApiTs, /resolveVerifiedRecoverySession/);
  assert.match(resetApiTs, /recoveryReplayBucketKey/);
  assert.match(resetApiTs, /signOut\(\{\s*scope:\s*"others"\s*\}\)/);
  assert.match(resetApiTs, /otherSessionsRevoked/);
  assert.match(resetApiTs, /clearRecoveryCookie/);
  const changeApiTs = readRel("app/api/auth/password/change/route.ts");
  assert.match(changeApiTs, /requireAuthenticatedCreator/);
  assert.match(changeApiTs, /signInWithPassword/);
  assert.match(changeApiTs, /verifier\.auth\.signOut/);
  assert.match(changeApiTs, /otherSessionsRevoked/);
  assert.match(changeApiTs, /consume_rate_limit/);
  const adminAuthTs = readRel("lib/admin-auth.ts");
  assert.doesNotMatch(adminAuthTs, /signInWithPassword/);
  const changeAuthRouteTs = readRel("app/api/auth/password/change/route.ts");
  assert.match(changeAuthRouteTs, /signOut\(\{\s*scope:\s*"local"\s*\}\)/);
  const deleteApiTs = readRel("app/api/account/delete/route.ts");
  assert.match(deleteApiTs, /claimAccountDeletionLeaseWithDb/);
  assert.match(deleteApiTs, /updateAccountDeletionProgressWithDb/);
  assert.match(deleteApiTs, /completeAccountDeletionWithDb/);
  assert.match(deleteApiTs, /releaseAccountDeletionLeaseWithDb/);

  // Export uses explicit safe projections & omits internal rate_limit_key_hmac
  const exportTs = readRel("app/api/account/export/route.ts");
  assert.doesNotMatch(exportTs, /\.select\(["']\*["']\)/);
  assert.doesNotMatch(exportTs, /rate_limit_key_hmac/);
  assert.match(exportTs, /\.from\(["']payments["']\)/);
  assert.match(exportTs, /\.from\(["']checkout_sessions["']\)/);
  assert.match(exportTs, /\.from\(["']data_requests["']\)/);

  // Reconcile cron repairs stalled deletions alongside expiry via durable maintenance suite
  const reconcileRoute = readRel("app/api/jobs/reconcile/route.ts");
  assert.match(reconcileRoute, /runMaintenanceSuite/);
  assert.match(reconcileRoute, /account_deletion_reconciliation/);
  assert.match(
    readRel("lib/server/instadm/maintenance/runner.ts"),
    /reconcileStalledAccountDeletions/
  );

  // Settings & Password UI accessibility + zero /admin links
  const settingsForm = readRel("app/dashboard/settings/settings-form.tsx");
  assert.match(settingsForm, /\/api\/auth\/password\/change/);
  assert.match(settingsForm, /\/api\/auth\/sessions\/revoke/);
  assert.match(settingsForm, /\/api\/account\/export/);
  assert.match(settingsForm, /\/api\/account\/delete/);
  assert.match(settingsForm, /Agency \/ Management/);
  assert.doesNotMatch(settingsForm, /\/admin/);

  const passwordField = readRel("components/auth/password-field.tsx");
  assert.match(passwordField, /htmlFor=\{id\}/);
  assert.match(passwordField, /aria-pressed=\{visible\}/);

  // Dual publishable/anon key compatibility
  const keysTs = readRel("lib/supabase/keys.ts");
  assert.match(keysTs, /NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
  assert.match(keysTs, /NEXT_PUBLIC_SUPABASE_ANON_KEY/);
});

function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${header}.${body}.sig`;
}

test("AUTH-02: recovery marker binds user_id + session_id and rejects callback ?type=recovery spoofing", () => {
  const secret = "test-recovery-signing-secret-with-at-least-32-chars";
  const marker = signRecoveryMarker({
    userId: "user-1",
    sessionId: "sess-a",
    secret,
    nonce: "nonce-12345678",
    nowMs: 1_000_000,
  });
  assert.ok(marker);

  const ok = verifyRecoveryMarker(
    marker,
    { userId: "user-1", sessionId: "sess-a" },
    secret,
    1_001_000
  );
  assert.equal(ok.valid, true);
  if (ok.valid) {
    assert.equal(ok.nonce, "nonce-12345678");
    assert.equal(recoveryReplayBucketKey("sess-a", ok.nonce), "pw_recovery_used:sess-a:nonce-12345678");
  }

  // Same user on another session MUST NOT reuse session A's recovery marker.
  assert.equal(
    verifyRecoveryMarker(marker, { userId: "user-1", sessionId: "sess-b" }, secret, 1_001_000).valid,
    false
  );
  // Different user MUST NOT reuse recovery marker.
  assert.equal(
    verifyRecoveryMarker(marker, { userId: "user-2", sessionId: "sess-a" }, secret, 1_001_000).valid,
    false
  );
  // Tampered or expired marker fails closed.
  assert.equal(
    verifyRecoveryMarker(`${marker}x`, { userId: "user-1", sessionId: "sess-a" }, secret, 1_001_000).valid,
    false
  );
  assert.equal(
    verifyRecoveryMarker(marker, { userId: "user-1", sessionId: "sess-a" }, secret, 1_000_000 + 16 * 60 * 1000).valid,
    false
  );

  // Spoofed `?type=recovery` on PKCE code flow without `amr` recovery claim MUST fail.
  const spoofedCodeJwt = fakeJwt({ sub: "user-1", session_id: "sess-c", amr: [{ method: "oauth" }] });
  assert.deepEqual(extractJwtAmrMethods(spoofedCodeJwt), ["oauth"]);
  assert.equal(extractJwtSessionId(spoofedCodeJwt), "sess-c");
  assert.equal(
    isVerifiedRecoveryCallbackGrant({
      flow: "code",
      type: "recovery",
      accessToken: spoofedCodeJwt,
      sessionUserId: "user-1",
    }).verified,
    false
  );

  // Genuine PKCE recovery JWT (`amr` includes `recovery`) + matching session_id/sub succeeds.
  const realCodeJwt = fakeJwt({ sub: "user-1", session_id: "sess-d", amr: [{ method: "recovery" }] });
  assert.deepEqual(
    isVerifiedRecoveryCallbackGrant({
      flow: "code",
      type: null,
      accessToken: realCodeJwt,
      sessionUserId: "user-1",
    }),
    { verified: true, sessionId: "sess-d" }
  );

  // OTP flow requires both `type === "recovery"` and `session_id` + matching `sub`.
  assert.equal(
    isVerifiedRecoveryCallbackGrant({
      flow: "otp",
      type: "signup",
      accessToken: spoofedCodeJwt,
      sessionUserId: "user-1",
    }).verified,
    false
  );
  assert.deepEqual(
    isVerifiedRecoveryCallbackGrant({
      flow: "otp",
      type: "recovery",
      accessToken: spoofedCodeJwt,
      sessionUserId: "user-1",
    }),
    { verified: true, sessionId: "sess-c" }
  );
});

test("DPDP deletion lease rejects concurrent execution with 409 DELETION_IN_PROGRESS and pauses reconcile cleanly", async () => {
  let releases = 0;
  let mutations = 0;

  const busyDeps = {
    async findLatestDeletionRequest() { return null; },
    async createProcessingDeletionRequest() { return "req-never"; },
    async claimDeletionLease() {
      return { outcome: "in_progress", requestId: "req-active-1", completionSummary: null };
    },
    async releaseDeletionLease() { releases += 1; },
    async updateDeletionRequestSummary() { mutations += 1; },
    async markDeletionRequestCompleted() { mutations += 1; },
    async insertErasureAuditEvent() { mutations += 1; },
    async findInstagramConnectionId() { return null; },
    async deleteInstagramCredentials() { mutations += 1; },
    async revokeInstagramConnection() { mutations += 1; },
    async disableAutomationRules() { mutations += 1; },
    async unpublishAndAnonymizeBioProfile() { mutations += 1; },
    async closeAndAnonymizeWorkspace() { mutations += 1; },
    async anonymizeUserProfile() { mutations += 1; },
    async disableAuthIdentity() { mutations += 1; },
    async signOutGlobal() { mutations += 1; },
  };

  await assert.rejects(
    () =>
      executeAccountErasure(busyDeps, {
        userId: "user-busy",
        userEmail: "busy@example.invalid",
        workspaceId: "ws-busy",
        workspaceSlug: "busy-handle",
        actorRole: "owner",
        confirmSlug: "busy-handle",
      }),
    (err) => err instanceof AccountErasureError && err.status === 409 && err.code === "DELETION_IN_PROGRESS"
  );
  assert.equal(mutations, 0);
  assert.equal(releases, 0);

  // Stalled reconciler also backs off cleanly when an active lease is held elsewhere.
  const skipped = await resumeStalledDeletionRequest(busyDeps, {
    requestId: "req-active-1",
    userId: "user-busy",
    userEmail: "busy@example.invalid",
    workspaceId: "ws-busy",
    existingStatus: "processing",
    existingSummary: 'biolio_erasure_state:{"version":1,"auditLogged":true,"igRevoked":false,"rulesDisabled":false,"bioUnpublished":false,"workspaceClosed":false,"profileAnonymized":false,"authDisabled":false}',
  });
  assert.equal(skipped, null);
  assert.equal(mutations, 0);
});

test("DPDP deletion aborts cleanly with 409 DELETION_LEASE_LOST when lease expires mid-workflow without overwriting newer worker state", async () => {
  let laterStepCalled = false;
  let checkpointCalls = 0;

  const stolenDeps = {
    async findLatestDeletionRequest() { return null; },
    async createProcessingDeletionRequest() { return "req-never"; },
    async claimDeletionLease() {
      return { outcome: "claimed", requestId: "req-fenced-1", completionSummary: null };
    },
    async releaseDeletionLease() {},
    async updateDeletionRequestSummary(_id, _summary, leaseOwner) {
      checkpointCalls += 1;
      assert.equal(leaseOwner, "worker-expired");
      throw new AccountErasureError(409, "DELETION_LEASE_LOST", "Lease expired.");
    },
    async markDeletionRequestCompleted() { laterStepCalled = true; },
    async insertErasureAuditEvent() {},
    async findInstagramConnectionId() { laterStepCalled = true; return null; },
    async deleteInstagramCredentials() { laterStepCalled = true; },
    async revokeInstagramConnection() { laterStepCalled = true; },
    async disableAutomationRules() { laterStepCalled = true; },
    async unpublishAndAnonymizeBioProfile() { laterStepCalled = true; },
    async closeAndAnonymizeWorkspace() { laterStepCalled = true; },
    async anonymizeUserProfile() { laterStepCalled = true; },
    async disableAuthIdentity() { laterStepCalled = true; },
    async signOutGlobal() { laterStepCalled = true; },
  };

  await assert.rejects(
    () =>
      executeAccountErasure(stolenDeps, {
        userId: "user-fenced",
        userEmail: "fenced@example.invalid",
        workspaceId: "ws-fenced",
        workspaceSlug: "fenced-handle",
        actorRole: "owner",
        confirmSlug: "fenced-handle",
        leaseOwner: "worker-expired",
      }),
    (err) => err instanceof AccountErasureError && err.status === 409 && err.code === "DELETION_LEASE_LOST"
  );
  // 1st call fails with DELETION_LEASE_LOST; persistStepError MUST NOT follow or overwrite.
  assert.equal(checkpointCalls, 1);
  assert.equal(laterStepCalled, false);

  // Stalled reconciler treats mid-flight lease loss as safe back-off (returns null).
  const backedOff = await resumeStalledDeletionRequest(stolenDeps, {
    requestId: "req-fenced-1",
    userId: "user-fenced",
    userEmail: "fenced@example.invalid",
    workspaceId: "ws-fenced",
    existingStatus: "processing",
    existingSummary: 'biolio_erasure_state:{"version":1,"auditLogged":false,"igRevoked":false,"rulesDisabled":false,"bioUnpublished":false,"workspaceClosed":false,"profileAnonymized":false,"authDisabled":false}',
    leaseOwner: "worker-expired",
  });
  assert.equal(backedOff, null);
});

test("DPDP account export column projections match database.types.ts schema parity (regression against missing bio_published_versions.created_at)", () => {
  const exportTs = readRel("app/api/account/export/route.ts");
  const dbTypesTs = readRel("src/types/database.types.ts");

  assert.doesNotMatch(
    exportTs,
    /from\(["']bio_published_versions["']\)[\s\S]{0,160}created_at/,
    "bio_published_versions does not have a created_at column"
  );

  // Extract every `.from("table") ... .select("col1, col2, ...", ...)` in app/api/account/export/route.ts
  const queryPattern = /\.from\(\s*"([a-z0-9_]+)"\s*\)\s*\.select\(\s*"([^"]+)"(?:\s*,\s*wantCount \? \{ count: "exact" \} : undefined)?\s*\)/g;
  const matches = Array.from(exportTs.matchAll(queryPattern));
  assert.equal(matches.length, 28, `Expected 28 export table queries, found ${matches.length}`);

  for (const [, tableName, selectList] of matches) {
    const tableBlockPattern = new RegExp(
      `\\n      ${tableName}: \\{\\s*Row: \\{([\\s\\S]*?)\\n        \\}\\r?\\n`
    );
    const tableMatch = dbTypesTs.match(tableBlockPattern);
    assert.ok(tableMatch, `Table ${tableName} must exist in src/types/database.types.ts`);
    const rowBlock = tableMatch[1];

    const selectedColumns = selectList
      .split(",")
      .map((col) => col.trim())
      .filter(Boolean);
    assert.ok(selectedColumns.length > 0);
    for (const col of selectedColumns) {
      const colPattern = new RegExp(`\\n          ${col}: `);
      assert.match(
        rowBlock,
        colPattern,
        `Export query column "${tableName}.${col}" does not exist in database.types.ts Row definition`
      );
    }
  }
});

test("Admin scrypt hash survives Next.js @next/env loading when $-escaped, and fails closed otherwise", async () => {
  const os = await import("node:os");
  const { createRequire } = await import("node:module");
  const {
    createScryptPasswordHash,
    escapeDollarsForNextDotenv,
    formatAdminPasswordHashForDotenv,
    verifyAdminCredentialsFromEnv,
  } = await import("../lib/admin-credentials.ts");

  const req = createRequire(import.meta.url);
  const nextPkgDir = path.dirname(req.resolve("next/package.json"));
  const nextEnvPath = req.resolve("@next/env", { paths: [nextPkgDir] });
  const { loadEnvConfig, resetEnv, updateInitialEnv } = req(nextEnvPath);

  const syntheticEmail = "founder-test@example.invalid";
  const syntheticPassword = "FounderOnly!2026#SafePass";
  const rawHash = createScryptPasswordHash(syntheticPassword);
  const dotenvLine = formatAdminPasswordHashForDotenv(rawHash);

  assert.match(dotenvLine, /^ADMIN_PASSWORD_HASH="scrypt\\\$16384\\\$8\\\$1\\\$/);

  // 1. Raw process environment verification (e.g., Vercel host env without dotenv file)
  assert.deepEqual(
    verifyAdminCredentialsFromEnv(
      { ADMIN_EMAIL: syntheticEmail, ADMIN_PASSWORD_HASH: rawHash },
      syntheticEmail,
      syntheticPassword
    ),
    { ok: true, configured: true }
  );
  assert.deepEqual(
    verifyAdminCredentialsFromEnv(
      { ADMIN_EMAIL: syntheticEmail, ADMIN_PASSWORD_HASH: rawHash },
      syntheticEmail,
      "WrongPassword!123"
    ),
    { ok: false, configured: true }
  );

  // 2. Missing / malformed configuration always fails closed
  for (const badEnv of [
    {},
    { ADMIN_EMAIL: syntheticEmail, ADMIN_PASSWORD_HASH: "" },
    { ADMIN_EMAIL: syntheticEmail, ADMIN_PASSWORD_HASH: "scrypt" },
    { ADMIN_EMAIL: "", ADMIN_PASSWORD_HASH: rawHash },
    { ADMIN_EMAIL: syntheticEmail, ADMIN_PASSWORD_HASH: "scrypt$1024$8$1$00$00" },
  ]) {
    assert.deepEqual(
      verifyAdminCredentialsFromEnv(badEnv, syntheticEmail, syntheticPassword),
      { ok: false, configured: false }
    );
  }

  // 3. Real Next.js 16 @next/env loadEnvConfig tests on an isolated temp directory
  const savedKeys = [
    "ADMIN_EMAIL",
    "ADMIN_PASSWORD_HASH",
    "__NEXT_PROCESSED_ENV",
  ];
  const prevEnv = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "biolio-next-env-"));

  try {
    // 3a. Escaped $-signs in .env.local survive @next/env expansion
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD_HASH;
    delete process.env.__NEXT_PROCESSED_ENV;
    fs.writeFileSync(
      path.join(tmpDir, ".env.local"),
      `ADMIN_EMAIL="${syntheticEmail}"\n${dotenvLine}\n`,
      "utf8"
    );
    const escapedLoaded = loadEnvConfig(tmpDir, true, { info() {}, warn() {}, error() {} }, true);
    assert.equal(escapedLoaded.combinedEnv.ADMIN_PASSWORD_HASH, rawHash);
    assert.deepEqual(
      verifyAdminCredentialsFromEnv(escapedLoaded.combinedEnv, syntheticEmail, syntheticPassword),
      { ok: true, configured: true }
    );

    // 3b. Unescaped $-signs in .env.local collapse under @next/env and fail closed
    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD_HASH;
    delete process.env.__NEXT_PROCESSED_ENV;
    fs.writeFileSync(
      path.join(tmpDir, ".env.local"),
      `ADMIN_EMAIL="${syntheticEmail}"\nADMIN_PASSWORD_HASH="${rawHash}"\n`,
      "utf8"
    );
    const unescapedLoaded = loadEnvConfig(tmpDir, true, { info() {}, warn() {}, error() {} }, true);
    assert.notEqual(unescapedLoaded.combinedEnv.ADMIN_PASSWORD_HASH, rawHash);
    assert.equal(unescapedLoaded.combinedEnv.ADMIN_PASSWORD_HASH.startsWith("scrypt$"), false);
    assert.match(unescapedLoaded.combinedEnv.ADMIN_PASSWORD_HASH, /^scrypt6384/);
    assert.deepEqual(
      verifyAdminCredentialsFromEnv(unescapedLoaded.combinedEnv, syntheticEmail, syntheticPassword),
      { ok: false, configured: false }
    );

    // 3c. Inherited isolated test credentials using escapeDollarsForNextDotenv survive when .env.local also defines ADMIN_PASSWORD_HASH
    const isolatedEmail = "e2e-isolated@example.invalid";
    const isolatedPass = "IsolatedE2E!2026#AdminPass";
    const isolatedHash = createScryptPasswordHash(isolatedPass);
    updateInitialEnv({
      ADMIN_EMAIL: isolatedEmail,
      ADMIN_PASSWORD_HASH: escapeDollarsForNextDotenv(isolatedHash),
    });
    process.env.ADMIN_EMAIL = isolatedEmail;
    process.env.ADMIN_PASSWORD_HASH = escapeDollarsForNextDotenv(isolatedHash);
    delete process.env.__NEXT_PROCESSED_ENV;
    const overrideLoaded = loadEnvConfig(tmpDir, true, { info() {}, warn() {}, error() {} }, true);
    assert.equal(overrideLoaded.combinedEnv.ADMIN_EMAIL, isolatedEmail);
    assert.equal(overrideLoaded.combinedEnv.ADMIN_PASSWORD_HASH, isolatedHash);
    assert.deepEqual(
      verifyAdminCredentialsFromEnv(overrideLoaded.combinedEnv, isolatedEmail, isolatedPass),
      { ok: true, configured: true }
    );
    assert.deepEqual(
      verifyAdminCredentialsFromEnv(overrideLoaded.combinedEnv, syntheticEmail, syntheticPassword),
      { ok: false, configured: true }
    );

    // 3d. .env.example documents escaped placeholder
    const envExample = readRel(".env.example");
    assert.match(envExample, /ADMIN_PASSWORD_HASH="scrypt\\\$/);
  } finally {
    updateInitialEnv({
      ADMIN_EMAIL: prevEnv.ADMIN_EMAIL,
      ADMIN_PASSWORD_HASH: prevEnv.ADMIN_PASSWORD_HASH,
      __NEXT_PROCESSED_ENV: prevEnv.__NEXT_PROCESSED_ENV,
    });
    resetEnv();
    for (const k of savedKeys) {
      if (prevEnv[k] === undefined) delete process.env[k];
      else process.env[k] = prevEnv[k];
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
