import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertSafeDiagnosticsPayload,
  evaluateAllSafeIntegrationDiagnostics,
  INTEGRATION_DIAGNOSTIC_STATUSES,
} from "../lib/server/admin/settings-diagnostics-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function buildBaseInput() {
  return {
    nowIso: "2026-12-18T12:00:00.000Z",
    env: {
      nodeEnv: "development",
      instadmModeRaw: "sandbox",
      configuredMode: "SANDBOX",
      configModeValid: true,
      liveAutomationPaused: true,
      liveWebhooksPaused: true,
      sandboxEnabled: true,
      hasInstagramAppId: true,
      hasInstagramAppSecret: true,
      hasOauthStateSecret: true,
      hasWebhookVerifyToken: true,
      redirectUriPresent: true,
      redirectUriValid: true,
      redirectSafeEndpoint: "http://localhost:3000/api/instagram/callback",
      graphApiVersion: "v24.0",
      keyringConfigured: true,
      primaryKeyId: "99998888",
      previousKeysCount: 1,
      hasCloudinaryCloudName: true,
      cloudinaryCloudNameSafe: "biolio-dev",
      hasCloudinaryApiKey: true,
      hasCloudinaryApiSecret: true,
      hasResendApiKey: false,
      hasMailFrom: false,
      mailFromDomain: null,
      hasCronSecret: true,
      hasSupabaseUrl: true,
      supabaseHost: "127.0.0.1",
      hasSupabaseAnonKey: true,
      hasSupabaseServiceKey: true,
      hasAdminSessionSecret: true,
    },
    db: {
      pingOk: true,
      pingLatencyMs: 14,
      instagramConnectedCount: 1,
      instagramLiveConnectedCount: 0,
      instagramSandboxConnectedCount: 1,
      instagramReauthCount: 0,
      instagramRefreshFailureCount: 0,
      webhookSubscribedCount: 0,
      webhookVerifiedAt: null,
      webhookLastEventAt: null,
      webhookLastRejectReason: null,
      webhookTotalReceived: 0,
      webhookTotalRejected: 0,
      keyringInstagramTotal: 1,
      keyringInstagramOnPrimary: 1,
      keyringInstagramRemaining: 0,
      keyringBufferTotal: 1,
      keyringBufferOnPrimary: 1,
      keyringBufferRemaining: 0,
      totalRemainingRotation: 0,
      bufferConnectedWorkspaces: 1,
      bufferArmedRules: 1,
      bufferErrorCount: 0,
      workerHealthStatus: "healthy",
      freshWorkers: 1,
      staleWorkers: 0,
      sandboxAllowed: true,
      liveAllowed: false,
    },
  };
}

test("Stage 9.5 classifies all 8 provider cards using the 6 honest diagnostic states", () => {
  assert.equal(INTEGRATION_DIAGNOSTIC_STATUSES.length, 6);

  const baseline = evaluateAllSafeIntegrationDiagnostics(buildBaseInput());
  assert.equal(baseline.cards.length, 8);
  const byId = new Map(baseline.cards.map((c) => [c.id, c]));
  assert.equal(byId.get("instagram_oauth")?.status, "configured_unvalidated");
  assert.equal(byId.get("instagram_webhooks")?.status, "disabled_by_policy");
  assert.equal(byId.get("credential_keyring")?.status, "operational");
  assert.equal(byId.get("credential_keyring")?.details.total_remaining_rotation, 0);
  assert.equal(byId.get("buffer_integration")?.status, "operational");
  assert.equal(byId.get("cloudinary_media")?.status, "operational");
  assert.equal(byId.get("resend_mail")?.status, "not_configured");
  assert.equal(byId.get("worker_runtime")?.status, "operational");
  assert.equal(byId.get("supabase_core")?.status, "operational");

  // Trigger reauth_required + degraded keyring + degraded DB
  const degradedInput = buildBaseInput();
  degradedInput.db.instagramReauthCount = 2;
  degradedInput.db.totalRemainingRotation = 3;
  degradedInput.db.keyringInstagramRemaining = 3;
  degradedInput.db.pingOk = false;
  degradedInput.db.workerHealthStatus = "stale_heartbeat";
  const degraded = evaluateAllSafeIntegrationDiagnostics(degradedInput);
  const degById = new Map(degraded.cards.map((c) => [c.id, c]));
  assert.equal(degById.get("instagram_oauth")?.status, "reauth_required");
  assert.equal(degById.get("credential_keyring")?.status, "degraded");
  assert.equal(degById.get("supabase_core")?.status, "degraded");
  assert.equal(degById.get("worker_runtime")?.status, "degraded");
  assert.equal(degraded.overallPosture, "degraded");
});

test("Stage 9.5 strips secret leaks & route enforces settings.manage + no-store", () => {
  const baseline = evaluateAllSafeIntegrationDiagnostics(buildBaseInput());
  baseline.cards[0].details.debugProbe = "Bearer secret_live_abc123";
  baseline.cards[1].details.tokenLeak = "v1.00001111.ciphertext_payload_secret";
  baseline.cards[2].details.extraSecret = "my_super_secret_env_key_123";

  const cleaned = assertSafeDiagnosticsPayload(baseline, ["my_super_secret_env_key_123"]);
  const json = JSON.stringify(cleaned);
  assert.doesNotMatch(json, /secret_live_abc123|ciphertext_payload_secret|my_super_secret_env_key_123/);

  const routeSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/admin/settings/diagnostics/route.ts"),
    "utf8"
  );
  assert.match(routeSrc, /requireAdminPermission\("settings\.manage",\s*\{\s*stepUp:\s*false\s*\}\)/);
  assert.match(routeSrc, /"Cache-Control":\s*"no-store"/);
});
