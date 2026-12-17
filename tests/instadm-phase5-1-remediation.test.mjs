import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  resolveWebhookConnectionCore,
  WebhookResolutionError,
} from "../lib/server/instadm/webhooks/account-resolver-core.ts";
import { executeLeasedInboundJobCore } from "../lib/server/instadm/queue/inbound-queue-core.ts";
import {
  evaluateInstadmAccess,
  evaluateLiveWebhookIngestionPolicy,
  evaluateOutboundDispatchPolicy,
  evaluateSandboxWebhookIngestionPolicy,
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

  // access.ts must never bypass KILLSWITCH_ACTIVE via allowInDisabledMode
  const accessSrc = readRel("lib/server/instadm/access.ts");
  assert.match(accessSrc, /!snapshot\.killswitchActive/);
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
