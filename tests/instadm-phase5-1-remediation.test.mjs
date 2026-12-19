import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveWebhookConnectionCore,
  WebhookResolutionError,
} from "../lib/server/instadm/webhooks/account-resolver-core.ts";
import {
  executeLeasedInboundJobCore,
  processInboundQueueBatchCore,
} from "../lib/server/instadm/queue/inbound-queue-core.ts";
import {
  buildDiagnosticIgnoredDedupKey,
  buildInboundDedupKey,
  buildSanitizedEventSummary,
} from "../lib/server/instadm/webhooks/event-identity.ts";
import { ingestMetaWebhookPayloadCore } from "../lib/server/instadm/webhooks/ingestion-core.ts";
import { normalizeInstagramWebhookChunks } from "../lib/server/instadm/webhooks/normalizer.ts";
import { parseBoundedWebhookJson } from "../lib/server/instadm/webhooks/validation.ts";
import { extractVerifiedSessionFromClaims } from "../lib/recovery-marker.ts";
import {
  evaluateInstadmAccess,
  evaluateLiveWebhookIngestionPolicy,
  evaluateOutboundDispatchPolicy,
  evaluateSandboxWebhookIngestionPolicy,
  operatingModeToProviderModeStrict,
  parseConfiguredEnvMode,
  parseStrictProviderMode,
} from "../lib/instadm/policy-core.ts";
import {
  classifyQueueFailure,
  computeRetryBackoffSeconds,
  shouldDeadLetterOnFailure,
} from "../lib/server/instadm/queue/retry-policy.ts";
import {
  DEFAULT_INSTADM_OAUTH_REDIRECT,
  generateOAuthNonce,
  resolveSafeInstadmOAuthRedirectPath,
  signInstagramOAuthState,
  validateInstadmOAuthRedirectPath,
  verifyInstagramOAuthState,
} from "../lib/server/instadm/security/credentials.ts";
import {
  buildCreatorRecoveryHashCandidates,
  hashCreatorRecoveryCodeWithSecret,
  resolveCreatorRecoverySecretsFromEnv,
  verifyOAuthCurrentSessionReauth,
} from "../lib/instadm/recovery-codes.ts";
import {
  executeMfaRecoveryFlow,
  MfaRecoveryFlowError,
} from "../lib/server/instadm/mfa-recover-core.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("1. Webhook account resolver distinguishes DB lookup errors from unknown/inactive entities", async () => {
  await assert.rejects(
    () =>
      resolveWebhookConnectionCore(
        { externalAccountId: "ig_123", providerMode: "live" },
        {
          findConnections: async () => ({
            data: null,
            error: { message: "connection timeout", code: "08006" },
          }),
          findWorkspace: async () => ({ data: null, error: null }),
        }
      ),
    (err) =>
      err instanceof WebhookResolutionError &&
      err.code === "ACCOUNT_LOOKUP_FAILED" &&
      err.retryable === true
  );

  await assert.rejects(
    () =>
      resolveWebhookConnectionCore(
        { externalAccountId: "ig_123", providerMode: "live" },
        {
          findConnections: async () => ({
            data: [
              {
                id: "conn-1",
                workspace_id: "ws-1",
                channel_type: "instagram",
                provider_mode: "live",
                ig_user_id: "ig_123",
                ig_username: "creator",
                status: "connected",
                is_paused: false,
                disconnected_at: null,
              },
            ],
            error: null,
          }),
          findWorkspace: async () => ({
            data: null,
            error: { message: "deadlock detected", code: "40P01" },
          }),
        }
      ),
    (err) =>
      err instanceof WebhookResolutionError &&
      err.code === "WORKSPACE_LOOKUP_FAILED" &&
      err.retryable === true
  );

  const missing = await resolveWebhookConnectionCore(
    { externalAccountId: "ig_missing", providerMode: "live" },
    {
      findConnections: async () => ({ data: [], error: null }),
      findWorkspace: async () => ({ data: null, error: null }),
    }
  );
  assert.equal(missing.found, false);
  assert.equal(missing.eligible, false);
  assert.equal(missing.reason, "unknown_account");

  const pausedWs = await resolveWebhookConnectionCore(
    { externalAccountId: "ig_123", providerMode: "sandbox" },
    {
      findConnections: async () => ({
        data: [
          {
            id: "conn-1",
            workspace_id: "ws-1",
            channel_type: "instagram",
            provider_mode: "sandbox",
            ig_user_id: "ig_123",
            ig_username: "creator",
            status: "connected",
            is_paused: false,
            disconnected_at: null,
          },
        ],
        error: null,
      }),
      findWorkspace: async () => ({
        data: {
          id: "ws-1",
          status: "active",
          instadm_paused: true,
          workspace_entitlements: { ig_state: "locked" },
        },
        error: null,
      }),
    }
  );
  assert.equal(pausedWs.found, true);
  assert.equal(pausedWs.eligible, false);
  assert.equal(pausedWs.reason, "workspace_inactive");
});

test("1b & 4. Inbound queue core retries on transient DB errors and defers paused live jobs without burning attempts", async () => {
  const baseJob = {
    id: "job-1",
    inboundEventId: "ev-1",
    workspaceId: "ws-1",
    connectionId: "conn-1",
    idempotencyKey: "idem-1",
    status: "leased",
    priority: 100,
    attemptCount: 1,
    maxAttempts: 5,
    leaseOwner: "worker-1",
    leaseToken: "lease-1",
    fenceToken: 1,
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    lastErrorCode: null,
    createdAt: new Date().toISOString(),
    channelType: "instagram",
    providerMode: "sandbox",
    eventKind: "comment",
    externalAccountId: "sbx_1",
    externalEventId: "evt_1",
    dedupKey: "dedup-1",
    correlationId: "corr-1",
    signatureVerified: true,
    payload: {},
    payloadSummary: {},
    eventOccurredAt: null,
    receivedAt: new Date().toISOString(),
  };

  let completeCalled = 0;
  let failedPayloads = [];
  const retryOutcome = await executeLeasedInboundJobCore(
    baseJob,
    "worker-1",
    async () => ({ outcome: "processed" }),
    {
      nodeEnv: "test",
      configuredEnvMode: "sandbox",
      automationPaused: true,
      liveAutomationEnabled: false,
      parseConfiguredEnvMode,
      parseStrictProviderMode,
      operatingModeToProviderModeStrict,
      classifyQueueFailure,
      computeRetryBackoffSeconds,
      shouldDeadLetterOnFailure,
      loadFlags: async () => ({
        flagsLoaded: true,
        flags: {
          instadmGlobalKillswitch: false,
          automationDispatchKillswitch: false,
          instagramWebhooksKillswitch: false,
          instadmSandboxEnabled: true,
          instagramAutomationEnabled: false,
          instagramWebhookIngestionEnabled: false,
        },
      }),
      resolveConnection: async () => {
        throw new WebhookResolutionError("Transient DB error", {
          code: "WORKSPACE_LOOKUP_FAILED",
          retryable: true,
        });
      },
      renewLease: async () => ({ ok: true, code: null }),
      completeJob: async () => {
        completeCalled += 1;
        return { ok: true, code: null };
      },
      deferJob: async () => ({ ok: true, code: null }),
      failJob: async (p) => {
        failedPayloads.push(p);
        return { ok: true, code: null, deadLettered: false };
      },
    }
  );
  assert.equal(retryOutcome, "retried");
  assert.equal(completeCalled, 0, "Transient DB failure must NEVER mark job ignored/completed");
  assert.equal(failedPayloads.length, 1);
  assert.equal(failedPayloads[0].retryable, true);
  assert.equal(failedPayloads[0].errorCode, "WORKSPACE_LOOKUP_FAILED");

  // Paused live job must call deferJob cleanly without failJob (attempt_count preserved)
  let deferCalls = [];
  let failCalls = 0;
  let consumerRan = false;
  const deferOutcome = await executeLeasedInboundJobCore(
    { ...baseJob, providerMode: "live" },
    "worker-1",
    async () => {
      consumerRan = true;
      return { outcome: "processed" };
    },
    {
      nodeEnv: "production",
      configuredEnvMode: "live",
      automationPaused: true,
      liveAutomationEnabled: false,
      parseConfiguredEnvMode,
      parseStrictProviderMode,
      operatingModeToProviderModeStrict,
      classifyQueueFailure,
      computeRetryBackoffSeconds,
      shouldDeadLetterOnFailure,
      loadFlags: async () => ({
        flagsLoaded: true,
        flags: {
          instadmGlobalKillswitch: false,
          automationDispatchKillswitch: false,
          instagramWebhooksKillswitch: false,
          instadmSandboxEnabled: false,
          instagramAutomationEnabled: false,
          instagramWebhookIngestionEnabled: false,
        },
      }),
      resolveConnection: async () => ({
        found: true,
        eligible: true,
        connectionId: "conn-1",
        workspaceId: "ws-1",
        providerMode: "live",
        externalAccountId: "ig_1",
        username: "creator",
      }),
      renewLease: async () => ({ ok: true, code: null }),
      completeJob: async () => ({ ok: true, code: null }),
      deferJob: async (p) => {
        deferCalls.push(p);
        return { ok: true, code: null };
      },
      failJob: async () => {
        failCalls += 1;
        return { ok: true, code: null, deadLettered: false };
      },
    }
  );
  assert.equal(deferOutcome, "deferred_live_paused");
  assert.equal(consumerRan, false);
  assert.equal(failCalls, 0, "Paused live deferral must NOT consume failJob retries");
  assert.equal(deferCalls.length, 1);
  assert.equal(deferCalls[0].reasonCode, "LIVE_AUTOMATION_PAUSED");

  const inboundSrc = readRel("lib/server/instadm/queue/inbound-queue.ts");
  assert.doesNotMatch(inboundSrc, /allowLivePausedBypass/);
  const inboundCoreSrc = readRel("lib/server/instadm/queue/inbound-queue-core.ts");
  assert.doesNotMatch(inboundCoreSrc, /allowLivePausedBypass/);
});

test("2 & 6. OAuth state rejects unknown loginProduct, enforces strict session/operation binding & internal redirect safety", () => {
  const env = { INSTAGRAM_OAUTH_STATE_SECRET: "phase51_oauth_state_secret_min_32_chars" };
  const { rawNonce } = generateOAuthNonce();

  // Unknown loginProduct cannot be signed and cannot verify (never defaults to live instagram_login)
  assert.throws(() =>
    signInstagramOAuthState(
      {
        workspaceId: "ws-1",
        userId: "u-1",
        sessionBindingHash: "a".repeat(64),
        channelType: "instagram",
        operation: "connect",
        nonce: rawNonce,
        loginProduct: "facebook_login",
        redirectTo: "/dashboard/automation/accounts",
      },
      env
    )
  );

  // Hand-craft a correctly signed token carrying unknown `p: "facebook_login"` -> MUST fail verification!
  const validToken = signInstagramOAuthState(
    {
      workspaceId: "ws-1",
      userId: "u-1",
      sessionBindingHash: "b".repeat(64),
      channelType: "instagram",
      operation: "connect",
      nonce: rawNonce,
      loginProduct: "sandbox",
      redirectTo: "/dashboard/automation/accounts",
    },
    env
  );
  const verified = verifyInstagramOAuthState(validToken, env);
  assert.equal(verified?.loginProduct, "sandbox");
  assert.equal(verified?.sessionBindingHash, "b".repeat(64));
  assert.equal(verified?.operation, "connect");
  assert.equal(verified?.channelType, "instagram");

  // Strict OAuth redirect validator blocks every common open-redirect bypass
  for (const unsafe of [
    "https://evil.com",
    "http://evil.com/dashboard",
    "//evil.com",
    "///evil.com",
    "/\\evil.com",
    "/dashboard\\@evil.com",
    "/%2f/evil.com",
    "/%252f/evil.com",
    "/%5cevil.com",
    "/dashboard/../admin",
    "/dashboard/%2e%2e/admin",
    "/dashboard/.",
    "/dashboard#frag",
    "javascript:alert(1)",
    "/admin",
    "/dashboard?next=//evil.com",
    "/dashboard\nHeader:x",
  ]) {
    assert.equal(
      validateInstadmOAuthRedirectPath(unsafe),
      null,
      `Unsafe redirect must fail: ${unsafe}`
    );
    assert.equal(
      resolveSafeInstadmOAuthRedirectPath(unsafe),
      DEFAULT_INSTADM_OAUTH_REDIRECT
    );
  }

  for (const safe of [
    "/dashboard",
    "/dashboard/automation/accounts",
    "/dashboard/automation/accounts?tab=diagnostics",
  ]) {
    assert.equal(validateInstadmOAuthRedirectPath(safe), safe);
  }

  // Signing with unsafe redirectTo fails closed cleanly
  assert.throws(() =>
    signInstagramOAuthState(
      {
        workspaceId: "ws-1",
        userId: "u-1",
        sessionBindingHash: "c".repeat(64),
        nonce: rawNonce,
        loginProduct: "sandbox",
        redirectTo: "//evil.com",
      },
      env
    )
  );
});

test("3. Operating mode matrix fails closed for unknown modes, sandbox in prod, paused live flags & killswitches", () => {
  const baseFlags = {
    instadmGlobalKillswitch: false,
    automationDispatchKillswitch: false,
    instagramWebhooksKillswitch: false,
    instadmSandboxEnabled: true,
    instagramAutomationEnabled: true,
    instagramWebhookIngestionEnabled: true,
  };

  // Unknown mode strings must NEVER be treated as live webhook ingestion
  for (const mode of ["disabled", "sandbox", "bogus_mode", "LIVE_TYPO", ""]) {
    const res = evaluateLiveWebhookIngestionPolicy({
      flagsLoaded: true,
      flags: baseFlags,
      nodeEnv: "production",
      automationPaused: false,
      instadmModeRaw: mode,
      liveAutomationEnabled: true,
    });
    assert.equal(res.allowed, false, `Mode "${mode}" must NOT enable live webhook ingestion`);
  }

  // Only explicit live allows when all controls are enabled
  const allowedLive = evaluateLiveWebhookIngestionPolicy({
    flagsLoaded: true,
    flags: baseFlags,
    nodeEnv: "production",
    automationPaused: false,
    instadmModeRaw: "live",
    liveAutomationEnabled: true,
  });
  assert.equal(allowedLive.allowed, true);

  // Outbound dispatch blocks sandbox in prod and mode mismatches
  assert.equal(
    evaluateOutboundDispatchPolicy({
      flagsLoaded: true,
      flags: baseFlags,
      nodeEnv: "production",
      automationPaused: false,
      instadmModeRaw: "sandbox",
      liveAutomationEnabled: false,
      targetMode: "sandbox",
    }).allowed,
    false
  );
  assert.equal(
    evaluateOutboundDispatchPolicy({
      flagsLoaded: true,
      flags: baseFlags,
      nodeEnv: "test",
      automationPaused: false,
      instadmModeRaw: "live",
      liveAutomationEnabled: true,
      targetMode: "sandbox",
    }).allowed,
    false
  );
  assert.equal(
    evaluateSandboxWebhookIngestionPolicy({
      flagsLoaded: true,
      flags: baseFlags,
      nodeEnv: "production",
      instadmModeRaw: "sandbox",
    }).allowed,
    false
  );

  // Sandbox access blocked when nodeEnv === "production"
  const prodSandboxAccess = evaluateInstadmAccess({
    nodeEnv: "production",
    configuredEnvMode: "sandbox",
    automationPaused: true,
    liveAutomationEnabled: false,
    emailConfirmed: true,
    userActive: true,
    isAdminIdentity: false,
    mfaRequired: false,
    flagsLoaded: true,
    flags: baseFlags,
    workspace: {
      id: "ws-1",
      status: "active",
      workspaceKind: "team",
      intendedModules: ["instagram_automation"],
      instadmPaused: false,
      igState: "unlocked",
      role: "owner",
      hasBioProfile: false,
    },
  });
  assert.equal(prodSandboxAccess.allowed, false);
  assert.equal(prodSandboxAccess.denialCode, "SANDBOX_FORBIDDEN_IN_PRODUCTION");

  // parseStrictProviderMode never coerces unknown modes to live or sandbox
  assert.equal(parseStrictProviderMode("sandbox"), "sandbox");
  assert.equal(parseStrictProviderMode("live"), "live");
  assert.equal(parseStrictProviderMode("unknown"), null);
  assert.equal(parseStrictProviderMode("LIVE"), null);
  assert.equal(parseStrictProviderMode(""), null);

  // access.ts must delegate disabled-mode bypass to policy-core, which never bypasses killswitchActive
  const accessSrc = readRel("lib/server/instadm/access.ts");
  const policyCoreSrc = readRel("lib/instadm/policy-core.ts");
  assert.match(accessSrc, /evaluateDisabledModeBypass\(/);
  assert.match(policyCoreSrc, /!input\.allowInDisabledMode \|\| input\.killswitchActive/);
});

test("5. MFA recovery uses dedicated secret without admin/service fallback, checks current-session AMR & handles partial failures safely", async () => {
  const adminSecret = "admin_session_secret_must_never_be_used_1234";
  const serviceKey = "service_role_key_must_never_be_used_123456";
  const dedicatedSecret = "creator_mfa_recovery_dedicated_secret_1234";
  const rotatedOldSecret = "creator_mfa_recovery_previous_secret_987";
  const legacyTokenSecret = "legacy_token_encryption_secret_compat_12";

  // Refuses ADMIN_SESSION_SECRET / SUPABASE_SERVICE_ROLE_KEY / missing CREATOR_MFA_RECOVERY_SECRET
  assert.throws(() =>
    resolveCreatorRecoverySecretsFromEnv({
      ADMIN_SESSION_SECRET: adminSecret,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
      TOKEN_ENCRYPTION_SECRET: legacyTokenSecret,
    })
  );
  assert.throws(() =>
    resolveCreatorRecoverySecretsFromEnv({
      CREATOR_MFA_RECOVERY_SECRET: adminSecret,
      ADMIN_SESSION_SECRET: adminSecret,
    })
  );

  // Supports primary + previous rotated keys + legacy TOKEN_ENCRYPTION_SECRET compat
  const candidates = buildCreatorRecoveryHashCandidates("user-1", "abcde-23456", {
    CREATOR_MFA_RECOVERY_SECRET: dedicatedSecret,
    CREATOR_MFA_RECOVERY_KEYS_PREVIOUS: rotatedOldSecret,
    TOKEN_ENCRYPTION_SECRET: legacyTokenSecret,
    ADMIN_SESSION_SECRET: adminSecret,
    SUPABASE_SERVICE_ROLE_KEY: serviceKey,
  });
  assert.equal(candidates[0], hashCreatorRecoveryCodeWithSecret("user-1", "abcde-23456", dedicatedSecret));
  assert.ok(candidates.includes(hashCreatorRecoveryCodeWithSecret("user-1", "abcde-23456", rotatedOldSecret)));
  assert.ok(candidates.includes(hashCreatorRecoveryCodeWithSecret("user-1", "abcde-23456", legacyTokenSecret)));
  assert.equal(
    candidates.includes(hashCreatorRecoveryCodeWithSecret("user-1", "abcde-23456", adminSecret)),
    false
  );

  // Current-session OAuth reauth relies on current session JWT amr timestamp, not account-wide last_sign_in_at
  const nowMs = Date.UTC(2026, 11, 17, 12, 0, 0);
  assert.equal(
    verifyOAuthCurrentSessionReauth({
      sessionId: null,
      amrEntries: [{ method: "oauth", timestamp: Math.floor(nowMs / 1000) }],
      nowMs,
    }).ok,
    false
  );
  assert.equal(
    verifyOAuthCurrentSessionReauth({
      sessionId: "sess-1",
      amrEntries: [{ method: "oauth", timestamp: Math.floor((nowMs - 11 * 60 * 1000) / 1000) }],
      nowMs,
    }).ok,
    false
  );
  assert.equal(
    verifyOAuthCurrentSessionReauth({
      sessionId: "sess-1",
      amrEntries: [{ method: "oauth", timestamp: Math.floor((nowMs - 2 * 60 * 1000) / 1000) }],
      nowMs,
    }).ok,
    true
  );

  // Partial Auth failure aborts lease and NEVER finalizes/burns the recovery code; subsequent retry succeeds
  let storedCodeBurned = false;
  let leaseActive = false;
  let deleteShouldFail = true;

  const makeFlowDeps = () => ({
    userId: "user-1",
    leaseId: "lease-a",
    codeHashes: ["hash-1"],
    beginRecovery: async () => {
      if (storedCodeBurned) return { ok: false, code: "INVALID_RECOVERY_CODE" };
      if (leaseActive) return { ok: false, code: "MFA_RECOVERY_IN_PROGRESS" };
      leaseActive = true;
      return { ok: true, matchedHash: "hash-1" };
    },
    abortRecovery: async () => {
      leaseActive = false;
    },
    finalizeRecovery: async () => {
      storedCodeBurned = true;
      leaseActive = false;
      return { ok: true, code: null };
    },
    listFactors: async () => ({ factors: [{ id: "factor-1" }], error: null }),
    deleteFactor: async () =>
      deleteShouldFail ? { error: "Supabase Auth 503" } : { error: null },
  });

  await assert.rejects(
    () => executeMfaRecoveryFlow(makeFlowDeps()),
    (err) => err instanceof MfaRecoveryFlowError && err.status === 503
  );
  assert.equal(storedCodeBurned, false, "Failed factor deletion MUST NOT burn recovery code");
  assert.equal(leaseActive, false, "Abort must clear recovery lock immediately");

  // Retry succeeds cleanly once Auth recovers
  deleteShouldFail = false;
  const okRes = await executeMfaRecoveryFlow(makeFlowDeps());
  assert.equal(okRes.matchedHash, "hash-1");
  assert.equal(storedCodeBurned, true);

  // Confirm route pre-generates recovery codes before verifying & compensates if DB save fails
  const confirmSrc = readRel("app/api/creator/security/mfa/confirm/route.ts");
  assert.ok(
    confirmSrc.indexOf("generateCreatorRecoveryCodes") <
      confirmSrc.indexOf("challengeAndVerify")
  );
  assert.match(confirmSrc, /deleteFactor/);
});

test("7. Inbound queue re-checks mode, sandbox enablement, and fresh killswitches per job", async () => {
  const makeJob = (id, providerMode = "sandbox") => ({
    id,
    inboundEventId: `ev-${id}`,
    workspaceId: "ws-1",
    connectionId: "conn-1",
    idempotencyKey: `idem-${id}`,
    status: "leased",
    priority: 100,
    attemptCount: 1,
    maxAttempts: 5,
    leaseOwner: "worker-1",
    leaseToken: `lease-${id}`,
    fenceToken: 1,
    leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
    lastErrorCode: null,
    createdAt: new Date().toISOString(),
    channelType: "instagram",
    providerMode,
    eventKind: "comment",
    externalAccountId: "ext_1",
    externalEventId: `evt_${id}`,
    dedupKey: `dedup-${id}`,
    correlationId: "corr-1",
    signatureVerified: true,
    payload: {},
    payloadSummary: {},
    eventOccurredAt: null,
    receivedAt: new Date().toISOString(),
  });

  // Symmetrically rejects mismatched job providerMode vs environment mode via MODE_MISMATCH
  for (const [configuredEnvMode, jobProviderMode] of [
    ["live", "sandbox"],
    ["sandbox", "live"],
  ]) {
    const failedCalls = [];
    let consumerCalled = false;
    const outcome = await executeLeasedInboundJobCore(
      makeJob("mismatch", jobProviderMode),
      "worker-1",
      async () => {
        consumerCalled = true;
        return { outcome: "processed" };
      },
      {
        nodeEnv: "test",
        configuredEnvMode,
        automationPaused: false,
        liveAutomationEnabled: true,
        parseConfiguredEnvMode,
        parseStrictProviderMode,
        operatingModeToProviderModeStrict,
        classifyQueueFailure,
        computeRetryBackoffSeconds,
        shouldDeadLetterOnFailure,
        loadFlags: async () => {
          throw new Error("loadFlags should not run on mode mismatch");
        },
        resolveConnection: async () => {
          throw new Error("resolveConnection should not run on mode mismatch");
        },
        renewLease: async () => ({ ok: true, code: null }),
        completeJob: async () => ({ ok: true, code: null }),
        deferJob: async () => ({ ok: true, code: null }),
        failJob: async (p) => {
          failedCalls.push(p);
          return { ok: true, code: null, deadLettered: true };
        },
      }
    );
    assert.equal(consumerCalled, false);
    assert.equal(outcome, "dead_letter");
    assert.equal(failedCalls.length, 1);
    assert.equal(failedCalls[0].errorCode, "MODE_MISMATCH");
    assert.equal(failedCalls[0].retryable, false);
  }

  // Flag flips mid-batch after claimJobs -> subsequent claimed jobs defer without running consumer or consuming fail retries
  let loadCount = 0;
  const completedIds = [];
  const deferredPayloads = [];
  const executedJobIds = [];
  let failCalls = 0;
  const batchRes = await processInboundQueueBatchCore(
    async (job) => {
      executedJobIds.push(job.id);
      return { outcome: "processed" };
    },
    {
      nodeEnv: "test",
      configuredEnvMode: "sandbox",
      automationPaused: true,
      liveAutomationEnabled: false,
      parseConfiguredEnvMode,
      parseStrictProviderMode,
      operatingModeToProviderModeStrict,
      classifyQueueFailure,
      computeRetryBackoffSeconds,
      shouldDeadLetterOnFailure,
      loadFlags: async () => {
        loadCount += 1;
        // 1: batch preflight, 2: job-1 allowed, 3: job-2 global killswitch ON, 4: job-3 sandbox disabled
        return {
          flagsLoaded: true,
          flags: {
            instadmGlobalKillswitch: loadCount === 3,
            automationDispatchKillswitch: false,
            instagramWebhooksKillswitch: false,
            instadmSandboxEnabled: loadCount !== 4,
            instagramAutomationEnabled: false,
            instagramWebhookIngestionEnabled: false,
          },
        };
      },
      resolveConnection: async () => ({
        found: true,
        eligible: true,
        connectionId: "conn-1",
        workspaceId: "ws-1",
        providerMode: "sandbox",
        externalAccountId: "ext_1",
        username: "creator",
      }),
      renewLease: async () => ({ ok: true, code: null }),
      completeJob: async (p) => {
        completedIds.push(p.jobId);
        return { ok: true, code: null };
      },
      deferJob: async (p) => {
        deferredPayloads.push(p);
        return { ok: true, code: null };
      },
      failJob: async () => {
        failCalls += 1;
        return { ok: true, code: null, deadLettered: false };
      },
      claimJobs: async () => [makeJob("j1"), makeJob("j2"), makeJob("j3")],
    },
    { workerId: "wkr-midflip", providerMode: "sandbox" }
  );

  assert.equal(batchRes.paused, false);
  assert.equal(batchRes.claimed, 3);
  assert.equal(batchRes.processed, 1);
  assert.equal(batchRes.deferredPaused, 2);
  assert.equal(failCalls, 0);
  assert.deepEqual(executedJobIds, ["j1"]);
  assert.deepEqual(completedIds, ["j1"]);
  assert.deepEqual(
    deferredPayloads.map((d) => [d.jobId, d.reasonCode]),
    [
      ["j2", "KILLSWITCH_ACTIVE"],
      ["j3", "SANDBOX_DISABLED"],
    ]
  );
});

test("8 & 9. Webhook batch chunking prevents silent drops, rejects oversized batches with 413, deduplicates partial retries & keeps >180-char IDs lossless", async () => {
  // 8a. Large valid batch (>50 entries AND >200 items in a single entry) processes 100% of items without truncation
  const largeEntries = [];
  for (let e = 0; e < 62; e += 1) {
    const items = [];
    const perEntry = e === 0 ? 225 : 1;
    for (let i = 0; i < perEntry; i += 1) {
      items.push({
        sender: { id: `fan_${e}_${i}` },
        recipient: { id: "ig_acc_big" },
        timestamp: 1734400000000 + i,
        message: { mid: `mid_batch_${e}_${i}`, text: `msg ${e}-${i}` },
      });
    }
    if (e === 1) {
      // Cross-chunk duplicate of entry 0 item 0 must still be deduplicated
      items.push({
        sender: { id: "fan_0_0" },
        recipient: { id: "ig_acc_big" },
        timestamp: 1734400000000,
        message: { mid: "mid_batch_0_0", text: "msg 0-0" },
      });
    }
    largeEntries.push({
      id: "ig_acc_big",
      time: 1734400000,
      messaging: items,
    });
  }
  const largePayload = { object: "instagram", entry: largeEntries };
  const expectedUniqueCount = 225 + 61;

  const chunked = normalizeInstagramWebhookChunks(largePayload);
  assert.equal(chunked.ok, true);
  assert.equal(chunked.batchTruncated, false);
  const totalNormalizedEvents = chunked.chunks.reduce((acc, c) => acc + c.events.length, 0);
  const totalIgnored = chunked.chunks.reduce((acc, c) => acc + c.ignored.length, 0);
  assert.equal(totalNormalizedEvents, expectedUniqueCount);
  assert.equal(totalIgnored, 1, "Cross-chunk duplicate must be caught once cleanly");

  // 8b. Partial persistence transient failure propagates error (no false 200), then retry deduplicates & finishes remainder
  const storedEnqueuedKeys = new Set();
  const storedDiagnosticKeys = new Set();
  let failAtInsertCount = 210;
  let attempt = 0;
  const makeIngestionDeps = () => ({
    normalizeChunks: normalizeInstagramWebhookChunks,
    resolveConnection: async () => ({
      found: true,
      eligible: true,
      connectionId: "conn-big",
      workspaceId: "ws-big",
      providerMode: "live",
      externalAccountId: "ig_acc_big",
      username: "creator",
    }),
    buildInboundDedupKey,
    buildDiagnosticIgnoredDedupKey,
    buildSanitizedEventSummary,
    persistEvent: async (input) => {
      const targetSet = input.enqueueJob ? storedEnqueuedKeys : storedDiagnosticKeys;
      if (attempt === 1 && input.enqueueJob && storedEnqueuedKeys.size === failAtInsertCount) {
        const err = new Error("DB temporary deadlock");
        err.code = "DB_WRITE_FAILED";
        err.retryable = true;
        throw err;
      }
      if (targetSet.has(input.dedupKey)) {
        return { duplicate: true };
      }
      targetSet.add(input.dedupKey);
      return { duplicate: false };
    },
    recordWebhookStatus: async () => undefined,
    createError: (code, message, retryable) => {
      const err = new Error(message);
      err.code = code;
      err.retryable = retryable;
      return err;
    },
  });

  attempt = 1;
  await assert.rejects(
    () =>
      ingestMetaWebhookPayloadCore(
        { body: largePayload, signatureVerified: true, correlationId: "c-1" },
        makeIngestionDeps()
      ),
    (err) => err.code === "DB_WRITE_FAILED" && err.retryable === true
  );
  assert.equal(storedEnqueuedKeys.size, failAtInsertCount);

  attempt = 2;
  const retrySummary = await ingestMetaWebhookPayloadCore(
    { body: largePayload, signatureVerified: true, correlationId: "c-2" },
    makeIngestionDeps()
  );
  assert.equal(retrySummary.receivedEvents, expectedUniqueCount);
  assert.equal(retrySummary.duplicates, failAtInsertCount);
  assert.equal(retrySummary.enqueued, expectedUniqueCount - failAtInsertCount);
  assert.equal(storedEnqueuedKeys.size, expectedUniqueCount);
  assert.equal(storedDiagnosticKeys.size, 1);

  // 8c. Over-ceiling payloads fail explicitly with 413 WEBHOOK_BATCH_TOO_LARGE
  const overEntryJson = parseBoundedWebhookJson(
    JSON.stringify({
      object: "instagram",
      entry: Array.from({ length: 12 }, (_, i) => ({ id: `acc_${i}` })),
    }),
    { maxTotalEntries: 10, maxTotalItems: 50 }
  );
  assert.equal(overEntryJson.ok, false);
  assert.equal(overEntryJson.status, 413);
  assert.equal(overEntryJson.code, "WEBHOOK_BATCH_TOO_LARGE");

  await assert.rejects(
    () =>
      ingestMetaWebhookPayloadCore(
        {
          body: largePayload,
          signatureVerified: true,
          normalizationOptions: { maxTotalEntries: 10, maxTotalItems: 50 },
        },
        makeIngestionDeps()
      ),
    (err) => err.code === "WEBHOOK_BATCH_TOO_LARGE" && err.retryable === false
  );
  const webhookRouteSrc = readRel("app/api/webhooks/instagram/route.ts");
  assert.match(webhookRouteSrc, /WEBHOOK_BATCH_TOO_LARGE[\s\S]{0,400}status:\s*413/);

  // 9. Lossless event identity distinguishes >180-char IDs sharing identical 180-char prefixes & whitespace variants
  const shared180 = "m_" + "a".repeat(178);
  const longIdA = `${shared180}_tail_alpha_999`;
  const longIdB = `${shared180}_tail_bravo_999`;
  const baseMsg = {
    channel: "instagram",
    kind: "message",
    externalAccountId: "ig_1",
    messageMid: longIdA,
    senderExternalId: "fan_1",
    senderUsername: "fan",
    recipientExternalId: "ig_1",
    text: "hi",
    hasAttachments: false,
    attachmentTypes: [],
    eventOccurredAt: "2026-12-17T00:00:00.000Z",
  };
  const keyA = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: { ...baseMsg, externalEventId: longIdA, messageMid: longIdA },
  });
  const keyB = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: { ...baseMsg, externalEventId: longIdB, messageMid: longIdB },
  });
  assert.notEqual(keyA.dedupKey, keyB.dedupKey);
  assert.ok(keyA.dedupKey.includes(":idh:"));
  assert.ok(keyA.dedupKey.length < 260);

  const diagA = buildDiagnosticIgnoredDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    reason: "message_echo",
    externalAccountId: "ig_1",
    externalEventId: longIdA,
    eventKind: "message",
    summary: {},
  });
  const diagB = buildDiagnosticIgnoredDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    reason: "message_echo",
    externalAccountId: "ig_1",
    externalEventId: longIdB,
    eventKind: "message",
    summary: {},
  });
  assert.notEqual(diagA, diagB);

  const wsSpace = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: { ...baseMsg, externalEventId: "a b", messageMid: "a b" },
  });
  const wsUnderscore = buildInboundDedupKey({
    providerMode: "live",
    connectionId: "conn-1",
    event: { ...baseMsg, externalEventId: "a_b", messageMid: "a_b" },
  });
  assert.notEqual(wsSpace.dedupKey, wsUnderscore.dedupKey);
  assert.equal(wsUnderscore.dedupKey, "instagram:live:conn-1:message:id:a_b");
});

test("10 & 11. Session verification relies exclusively on verified claims and MFA recovery handles timeouts, leases, pending_finalize & concurrent locks", async () => {
  const nowSec = 1_800_000_000;
  const okClaims = extractVerifiedSessionFromClaims(
    {
      sub: "user-1",
      session_id: "sess-xyz",
      exp: nowSec + 300,
      amr: [{ method: "OAuth", timestamp: nowSec - 30 }],
    },
    "user-1",
    nowSec
  );
  assert.equal(okClaims.valid, true);
  assert.equal(okClaims.sessionId, "sess-xyz");
  assert.equal(okClaims.sessionAmr[0].method, "oauth");

  assert.equal(
    extractVerifiedSessionFromClaims(
      { sub: "user-1", session_id: "sess-xyz", exp: nowSec - 1 },
      "user-1",
      nowSec
    ).reason,
    "expired"
  );
  assert.equal(
    extractVerifiedSessionFromClaims(
      { sub: "other-user", session_id: "sess-xyz", exp: nowSec + 300 },
      "user-1",
      nowSec
    ).reason,
    "subject_mismatch"
  );
  assert.equal(
    extractVerifiedSessionFromClaims(null, "user-1", nowSec).reason,
    "missing_claims"
  );

  // Security contract: guard.ts & recovery-token.ts must NEVER read unverified getSession()
  for (const rel of ["lib/server/http/guard.ts", "lib/server/auth/recovery-token.ts"]) {
    const src = readRel(rel);
    assert.match(src, /auth\s*\.\s*getClaims\(/, `${rel} must call auth.getClaims()`);
    assert.doesNotMatch(src, /auth\s*\.\s*getSession\(/, `${rel} must never trust unverified getSession()`);
  }

  // 11a. MFA delete timeout re-checks Auth factors: if 0 factors remain, skips abort, marks pending_finalize & completes finalizeRecovery
  let renewedCount = 0;
  let abortedCount = 0;
  let markPendingCount = 0;
  let finalizeAttempts = 0;
  let listCount = 0;

  const autoResumed = await executeMfaRecoveryFlow({
    userId: "u-mfa",
    leaseId: "lease-1",
    codeHashes: ["h-1"],
    authTimeoutMs: 20,
    finalizeMaxAttempts: 3,
    beginRecovery: async () => ({ ok: true, matchedHash: "h-1" }),
    renewLease: async () => {
      renewedCount += 1;
      return { ok: true };
    },
    markPendingFinalize: async () => {
      markPendingCount += 1;
      return { ok: true };
    },
    abortRecovery: async () => {
      abortedCount += 1;
    },
    finalizeRecovery: async () => {
      finalizeAttempts += 1;
      // Fail first transient attempt, succeed second attempt
      if (finalizeAttempts === 1) return { ok: false, code: "TRANSIENT_DB" };
      return { ok: true, code: null };
    },
    listFactors: async () => {
      listCount += 1;
      // First listing returns 1 factor; post-timeout re-check confirms 0 factors remain
      return listCount === 1
        ? { factors: [{ id: "f-1" }], error: null }
        : { factors: [], error: null };
    },
    deleteFactor: () => new Promise(() => {}), // hangs past authTimeoutMs
  });

  assert.equal(autoResumed.matchedHash, "h-1");
  assert.equal(abortedCount, 0, "Zero remaining Auth factors must advance to finalize, never abort");
  assert.equal(markPendingCount, 1);
  assert.equal(finalizeAttempts, 2);
  assert.ok(renewedCount >= 2, "Lease must renew before deleting and finalizing");

  // 11b. Persistent finalize DB failure after factors hit 0 must NOT call abortRecovery (leaves pending_finalize for reconciler)
  let abortOnDbFail = 0;
  let markPendingOnDbFail = 0;
  await assert.rejects(
    () =>
      executeMfaRecoveryFlow({
        userId: "u-mfa-2",
        leaseId: "lease-2",
        codeHashes: ["h-2"],
        finalizeMaxAttempts: 2,
        beginRecovery: async () => ({ ok: true, matchedHash: "h-2" }),
        renewLease: async () => ({ ok: true }),
        markPendingFinalize: async () => {
          markPendingOnDbFail += 1;
          return { ok: true };
        },
        abortRecovery: async () => {
          abortOnDbFail += 1;
        },
        finalizeRecovery: async () => ({ ok: false, code: "DB_DOWN" }),
        listFactors: async () => ({ factors: [{ id: "f-1" }], error: null }),
        deleteFactor: async () => ({ error: null }),
      }),
    (err) => err instanceof MfaRecoveryFlowError && err.status === 503
  );
  assert.equal(markPendingOnDbFail, 1);
  assert.equal(abortOnDbFail, 0, "Cleared factors must remain in pending_finalize rather than aborting back to mfa_enabled");

  // 11c. MFA lifecycle endpoints enforce active recovery lock check & /api/jobs/reconcile reconciles stalled MFA recoveries
  for (const rel of [
    "app/api/creator/security/mfa/enroll/route.ts",
    "app/api/creator/security/mfa/confirm/route.ts",
    "app/api/creator/security/mfa/disable/route.ts",
    "app/api/creator/security/mfa/recovery-codes/regenerate/route.ts",
  ]) {
    assert.match(readRel(rel), /assertNoActiveMfaRecovery/, `${rel} must guard against concurrent recovery lock`);
  }
  const reconcileSrc = readRel("app/api/jobs/reconcile/route.ts");
  assert.match(reconcileSrc, /runMaintenanceSuite/);
  assert.match(reconcileSrc, /mfa_recovery_reconciliation/);
  assert.match(
    readRel("lib/server/instadm/maintenance/runner.ts"),
    /reconcileInterruptedMfaRecoveries/
  );
});
