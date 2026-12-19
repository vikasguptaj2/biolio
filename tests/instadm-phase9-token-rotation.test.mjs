import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  computeTokenRefreshBackoffSeconds,
  executeTokenRefreshCandidateCore,
} from "../lib/server/instadm/accounts/refresh-core.ts";
import {
  decryptCredentialEnvelope,
  encryptCredentialEnvelope,
  inspectCredentialKeyRingHealth,
} from "../lib/server/instadm/security/credentials.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

const KEY_A = "key-material-alpha-0000000000000000000001";
const KEY_B = "key-material-bravo-0000000000000000000002";

test("Stage 9.2 inspectCredentialKeyRingHealth exposes rotated key IDs with zero secret leakage", () => {
  const health = inspectCredentialKeyRingHealth({
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_B,
    INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS: KEY_A,
  });

  assert.equal(health.configured, true);
  assert.match(health.primaryKeyId ?? "", /^[0-9a-f]{8}$/);
  assert.equal(health.previousKeyIds.length, 1);
  assert.equal(health.totalReadableKeys, 2);

  const serialized = JSON.stringify(health);
  assert.doesNotMatch(serialized, /key-material-alpha/);
  assert.doesNotMatch(serialized, /key-material-bravo/);

  // Buffer & IG ciphertexts encrypted under KEY_A decrypt cleanly and report needsReencryption under KEY_B
  const oldCipher = encryptCredentialEnvelope("buffer-secret-api-key", {
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_A,
  });
  const unwrapped = decryptCredentialEnvelope(oldCipher.ciphertext, {
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_B,
    INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS: KEY_A,
  });
  assert.equal(unwrapped.plaintext, "buffer-secret-api-key");
  assert.equal(unwrapped.needsReencryption, true);
});

test("Stage 9.2 computeTokenRefreshBackoffSeconds bounds exponential & rate-limit retry windows", () => {
  assert.equal(computeTokenRefreshBackoffSeconds(0, false, null), 300);
  assert.equal(computeTokenRefreshBackoffSeconds(1, false, null), 600);
  assert.equal(computeTokenRefreshBackoffSeconds(2, false, null), 1200);
  assert.equal(computeTokenRefreshBackoffSeconds(0, true, null), 900);
  assert.equal(computeTokenRefreshBackoffSeconds(0, true, 3600), 3600);
  assert.equal(computeTokenRefreshBackoffSeconds(10, false, 999999), 86400);
});

test("Stage 9.2 executeTokenRefreshCandidateCore enforces revocation, rotationOnly, backoff, and version conflicts", async () => {
  const baseCandidate = {
    id: "conn-1",
    workspaceId: "ws-1",
    providerMode: "live",
    status: "connected",
    disconnectedAt: null,
    hasCredentials: true,
    credentialsCiphertext: "v1.oldkey11.cipher",
    legacyEncryptedBase64: null,
    tokenExpiresAt: "2027-02-01T00:00:00.000Z", // > 10 days out
    tokenVersion: 3,
    grantedScopes: ["instagram_business_basic"],
    consecutiveFailures: 0,
  };
  const nowMs = Date.UTC(2026, 11, 18, 12, 0, 0);

  // 1. Revoked account is never refreshed
  const revokedOutcome = await executeTokenRefreshCandidateCore(
    { ...baseCandidate, status: "revoked" },
    {
      nodeEnv: "test",
      nowMs: () => nowMs,
      decryptCredentials: () => {
        throw new Error("Should not decrypt revoked");
      },
      encryptCredentials: () => {
        throw new Error("Should not encrypt revoked");
      },
      getProvider: () => {
        throw new Error("Should not call provider for revoked");
      },
      rotateCredentials: async () => ({ ok: true }),
      recordFailure: async () => ({ ok: true }),
    }
  );
  assert.deepEqual(revokedOutcome, {
    outcome: "skipped",
    reason: "CONNECTION_REVOKED",
  });

  // 2. Non-expiring account needing key rotation re-encrypts locally with zero provider calls
  let rotateCaptured = null;
  const rotateOutcome = await executeTokenRefreshCandidateCore(baseCandidate, {
    nodeEnv: "test",
    nowMs: () => nowMs,
    decryptCredentials: () => ({
      payload: { accessToken: "tok_fresh", grantedScopes: ["instagram_business_basic"] },
      needsReencryption: true,
    }),
    encryptCredentials: () => ({
      ciphertext: "v1.newkey22.cipher",
      keyId: "newkey22",
      keyVersion: 1,
    }),
    getProvider: () => {
      throw new Error("Should NOT hit Meta API when only key rotation is needed");
    },
    rotateCredentials: async (params) => {
      rotateCaptured = params;
      return { ok: true };
    },
    recordFailure: async () => ({ ok: true }),
  });
  assert.deepEqual(rotateOutcome, {
    outcome: "rotated",
    refreshed: false,
    reencrypted: true,
  });
  assert.equal(rotateCaptured?.markRefreshed, false);
  assert.equal(rotateCaptured?.expectedTokenVersion, 3);

  // 3. Even if expiring soon, rotationOnly: true skips provider.refreshCredentials cleanly
  const rotOnlyExpiring = await executeTokenRefreshCandidateCore(
    { ...baseCandidate, tokenExpiresAt: "2026-12-20T00:00:00.000Z" },
    {
      nodeEnv: "test",
      nowMs: () => nowMs,
      rotationOnly: true,
      decryptCredentials: () => ({
        payload: { accessToken: "tok_expiring", grantedScopes: ["instagram_business_basic"] },
        needsReencryption: true,
      }),
      encryptCredentials: () => ({
        ciphertext: "v1.newkey22.cipher",
        keyId: "newkey22",
        keyVersion: 1,
      }),
      getProvider: () => {
        throw new Error("rotationOnly must never invoke Meta API");
      },
      rotateCredentials: async () => ({ ok: true }),
      recordFailure: async () => ({ ok: true }),
    }
  );
  assert.deepEqual(rotOnlyExpiring, {
    outcome: "rotated",
    refreshed: false,
    reencrypted: true,
  });

  // 4. Rate-limit error records backoff without flipping status to expired
  let recordedFailure = null;
  const backoffOutcome = await executeTokenRefreshCandidateCore(
    { ...baseCandidate, tokenExpiresAt: "2026-12-20T00:00:00.000Z" },
    {
      nodeEnv: "test",
      nowMs: () => nowMs,
      decryptCredentials: () => ({
        payload: { accessToken: "tok_exp" },
        needsReencryption: false,
      }),
      encryptCredentials: () => ({
        ciphertext: "unused",
        keyId: "k1",
        keyVersion: 1,
      }),
      getProvider: () =>
        ({
          refreshCredentials: async () => {
            const e = new Error("Rate limit 429");
            Object.assign(e, {
              name: "ProviderError",
              kind: "rate_limited",
              code: "META_RATE_LIMITED",
              retryAfterSeconds: 1800,
            });
            throw e;
          },
        }),
      rotateCredentials: async () => ({ ok: true }),
      recordFailure: async (params) => {
        recordedFailure = params;
        return { ok: true };
      },
    }
  );
  assert.equal(backoffOutcome.outcome, "backed_off");
  assert.equal(backoffOutcome.retryAfterSeconds, 1800);
  assert.equal(recordedFailure?.isAuthFailure, false);

  // 5. Concurrent revocation reported by rotate RPC maps to conflict cleanly
  const raceConflictOutcome = await executeTokenRefreshCandidateCore(baseCandidate, {
    nodeEnv: "test",
    nowMs: () => nowMs,
    decryptCredentials: () => ({
      payload: { accessToken: "tok_fresh" },
      needsReencryption: true,
    }),
    encryptCredentials: () => ({
      ciphertext: "v1.newkey22.cipher",
      keyId: "newkey22",
      keyVersion: 1,
    }),
    getProvider: () => ({ refreshCredentials: async () => { throw new Error("unused"); } }),
    rotateCredentials: async () => ({ ok: false, code: "CONNECTION_REVOKED" }),
    recordFailure: async () => ({ ok: true }),
  });
  assert.deepEqual(raceConflictOutcome, {
    outcome: "conflict",
    code: "CONNECTION_REVOKED",
  });
});

test("Stage 9.2 accounts, Buffer & maintenance runner wire lease claim, backoff & local rotation", () => {
  const acctSvc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/accounts/service.ts"),
    "utf8"
  );
  assert.match(acctSvc, /instadm_claim_token_refresh_candidates/);
  assert.match(acctSvc, /instadm_record_token_refresh_failure/);
  assert.match(acctSvc, /executeTokenRefreshCandidateCore/);

  const bufSvc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/buffer/service.ts"),
    "utf8"
  );
  assert.match(bufSvc, /rotateBufferEncryptionKeys/);
  assert.match(bufSvc, /instadm_list_and_claim_buffer_rotation/);
  assert.match(bufSvc, /instadm_rotate_buffer_credential/);

  const runnerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/maintenance/runner.ts"),
    "utf8"
  );
  assert.match(runnerSrc, /rotationOnly:\s*true/);
  assert.match(runnerSrc, /rotateBufferEncryptionKeys/);
});
