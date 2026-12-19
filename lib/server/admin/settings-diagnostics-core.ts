import type { WorkerHealthState } from "../instadm/queue/health-core";

export const INTEGRATION_DIAGNOSTIC_STATUSES = [
  "not_configured",
  "configured_unvalidated",
  "operational",
  "degraded",
  "reauth_required",
  "disabled_by_policy",
] as const;

export type IntegrationDiagnosticStatus =
  (typeof INTEGRATION_DIAGNOSTIC_STATUSES)[number];

export interface SafeIntegrationDiagnosticCard {
  id:
    | "instagram_oauth"
    | "instagram_webhooks"
    | "credential_keyring"
    | "buffer_integration"
    | "cloudinary_media"
    | "resend_mail"
    | "worker_runtime"
    | "supabase_core";
  category: "Meta & Channels" | "Security" | "Media & Messaging" | "Runtime & Data";
  title: string;
  status: IntegrationDiagnosticStatus;
  summary: string;
  details: Record<string, string | number | boolean | null>;
}

export interface AdminSettingsDiagnosticsSnapshot {
  observedAt: string;
  overallPosture: IntegrationDiagnosticStatus;
  cards: SafeIntegrationDiagnosticCard[];
}

export interface SafeDiagnosticsInput {
  nowIso: string;
  env: {
    nodeEnv: string;
    instadmModeRaw: string;
    configuredMode: "DISABLED" | "SANDBOX" | "LIVE" | "INVALID";
    configModeValid: boolean;
    liveAutomationPaused: boolean;
    liveWebhooksPaused: boolean;
    sandboxEnabled: boolean;
    hasInstagramAppId: boolean;
    hasInstagramAppSecret: boolean;
    hasOauthStateSecret: boolean;
    hasWebhookVerifyToken: boolean;
    redirectUriPresent: boolean;
    redirectUriValid: boolean;
    redirectSafeEndpoint: string | null;
    graphApiVersion: string;
    keyringConfigured: boolean;
    primaryKeyId: string | null;
    previousKeysCount: number;
    hasCloudinaryCloudName: boolean;
    cloudinaryCloudNameSafe: string | null;
    hasCloudinaryApiKey: boolean;
    hasCloudinaryApiSecret: boolean;
    hasResendApiKey: boolean;
    hasMailFrom: boolean;
    mailFromDomain: string | null;
    hasCronSecret: boolean;
    hasSupabaseUrl: boolean;
    supabaseHost: string | null;
    hasSupabaseAnonKey: boolean;
    hasSupabaseServiceKey: boolean;
    hasAdminSessionSecret: boolean;
  };
  db: {
    pingOk: boolean;
    pingLatencyMs: number | null;
    instagramConnectedCount: number;
    instagramLiveConnectedCount: number;
    instagramSandboxConnectedCount: number;
    instagramReauthCount: number;
    instagramRefreshFailureCount: number;
    webhookSubscribedCount: number;
    webhookVerifiedAt: string | null;
    webhookLastEventAt: string | null;
    webhookLastRejectReason: string | null;
    webhookTotalReceived: number;
    webhookTotalRejected: number;
    keyringInstagramTotal: number;
    keyringInstagramOnPrimary: number;
    keyringInstagramRemaining: number;
    keyringBufferTotal: number;
    keyringBufferOnPrimary: number;
    keyringBufferRemaining: number;
    totalRemainingRotation: number;
    bufferConnectedWorkspaces: number;
    bufferArmedRules: number;
    bufferErrorCount: number;
    workerHealthStatus: WorkerHealthState;
    freshWorkers: number;
    staleWorkers: number;
    sandboxAllowed: boolean;
    liveAllowed: boolean;
  };
}

const SECRET_KEY_RE =
  /(secret|token|password|api_?key|ciphertext|encrypted|private_key|authorization|bearer)/i;
const SAFE_KEY_EXCEPTIONS = new Set([
  "hasInstagramAppSecret",
  "hasOauthStateSecret",
  "hasWebhookVerifyToken",
  "hasCloudinaryApiKey",
  "hasCloudinaryApiSecret",
  "hasResendApiKey",
  "hasCronSecret",
  "hasSupabaseAnonKey",
  "hasSupabaseServiceKey",
  "hasAdminSessionSecret",
]);

function redactDiagnosticString(rawVal: string, nonEmptySecrets: string[]): string {
  let safe = rawVal
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/([?&](?:access_token|refresh_token|client_secret|code|token|key|secret)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\bv1\.[0-9a-f]{8}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED_ENVELOPE]");

  for (const sec of nonEmptySecrets) {
    if (safe.includes(sec)) {
      safe = "[REDACTED_SECRET]";
      break;
    }
  }
  return safe;
}

/**
 * Strips any accidental sensitive strings before diagnostics leave the server.
 */
export function assertSafeDiagnosticsPayload(
  snapshot: AdminSettingsDiagnosticsSnapshot,
  knownSensitiveValues: string[] = []
): AdminSettingsDiagnosticsSnapshot {
  const nonEmptySecrets = knownSensitiveValues
    .map((v) => v.trim())
    .filter((v) => v.length >= 6);

  const sanitizedCards = snapshot.cards.map((card) => {
    const cleanDetails: Record<string, string | number | boolean | null> = {};
    for (const [key, rawVal] of Object.entries(card.details)) {
      if (SECRET_KEY_RE.test(key) && !SAFE_KEY_EXCEPTIONS.has(key) && typeof rawVal === "string") {
        cleanDetails[key] = "[REDACTED]";
        continue;
      }
      if (typeof rawVal === "string") {
        cleanDetails[key] = redactDiagnosticString(rawVal, nonEmptySecrets);
      } else {
        cleanDetails[key] = rawVal;
      }
    }
    return {
      ...card,
      summary: redactDiagnosticString(card.summary, nonEmptySecrets),
      details: cleanDetails,
    };
  });

  return {
    ...snapshot,
    cards: sanitizedCards,
  };
}

export function evaluateAllSafeIntegrationDiagnostics(
  input: SafeDiagnosticsInput
): AdminSettingsDiagnosticsSnapshot {
  const { env, db } = input;

  // 1. Instagram App & OAuth Redirect
  let igOauthStatus: IntegrationDiagnosticStatus;
  let igOauthSummary: string;
  if (!env.hasInstagramAppId || !env.hasInstagramAppSecret || !env.redirectUriPresent) {
    igOauthStatus = "not_configured";
    igOauthSummary =
      "Instagram App ID, App Secret, or Redirect URI is missing; Sandbox testing remains isolated.";
  } else if (!env.redirectUriValid || !env.hasOauthStateSecret) {
    igOauthStatus = "degraded";
    igOauthSummary =
      "Instagram Redirect URI or OAuth state HMAC secret failed strict validation.";
  } else if (db.instagramReauthCount > 0) {
    igOauthStatus = "reauth_required";
    igOauthSummary = `${db.instagramReauthCount} connected Instagram account(s) require user re-authorization.`;
  } else if (env.liveAutomationPaused && !env.sandboxEnabled) {
    igOauthStatus = "disabled_by_policy";
    igOauthSummary =
      "Instagram OAuth credentials are valid, while live automation is locked paused for the BioLink V1.0 pilot.";
  } else if (db.instagramRefreshFailureCount > 0) {
    igOauthStatus = "degraded";
    igOauthSummary = `${db.instagramRefreshFailureCount} connection(s) reported recent token refresh failures.`;
  } else if (db.instagramLiveConnectedCount > 0 && !env.liveAutomationPaused) {
    igOauthStatus = "operational";
    igOauthSummary = `Live Instagram OAuth active (${db.instagramLiveConnectedCount} connected account(s)).`;
  } else {
    igOauthStatus = "configured_unvalidated";
    igOauthSummary = env.liveAutomationPaused
      ? "Credentials and Redirect URI configured cleanly; live Meta automation remains paused during pilot."
      : "Instagram App credentials and Redirect URI are configured cleanly; awaiting first live connection.";
  }

  // 2. Instagram Webhook Verification & Subscriptions
  let webhookStatus: IntegrationDiagnosticStatus;
  let webhookSummary: string;
  if (!env.hasWebhookVerifyToken || !env.hasInstagramAppSecret) {
    webhookStatus = env.liveWebhooksPaused ? "disabled_by_policy" : "not_configured";
    webhookSummary = env.liveWebhooksPaused
      ? "Live webhook ingestion is paused by pilot guardrails; verify token or app secret is unset."
      : "Instagram Webhook Verify Token or App Secret is not configured.";
  } else if (env.liveWebhooksPaused) {
    webhookStatus = "disabled_by_policy";
    webhookSummary =
      "Webhook secrets are configured while live ingestion stays fail-closed paused during Biolio Bio V1.0.";
  } else if (db.webhookLastRejectReason || db.webhookTotalRejected > db.webhookTotalReceived) {
    webhookStatus = "degraded";
    webhookSummary = `Recent webhook rejection recorded (${db.webhookLastRejectReason || "signature_or_payload_error"}).`;
  } else if (db.webhookVerifiedAt) {
    webhookStatus = "operational";
    webhookSummary = `Meta webhook handshake verified; ${db.webhookSubscribedCount} connection(s) subscribed.`;
  } else {
    webhookStatus = "configured_unvalidated";
    webhookSummary =
      "Verify token and HMAC secret are set; awaiting Meta GET challenge verification.";
  }

  // 3. Credential Encryption & Keyring Rotation
  let keyringStatus: IntegrationDiagnosticStatus;
  let keyringSummary: string;
  if (!env.keyringConfigured || !env.primaryKeyId) {
    keyringStatus = "not_configured";
    keyringSummary = "Primary AES-256-GCM encryption key is missing or under 32 characters.";
  } else if (db.totalRemainingRotation > 0) {
    keyringStatus = "degraded";
    keyringSummary = `${db.totalRemainingRotation} stored credential record(s) remain on older key(s) awaiting rotation.`;
  } else {
    keyringStatus = "operational";
    keyringSummary = `All ${db.keyringInstagramTotal + db.keyringBufferTotal} stored credential record(s) use primary key ${env.primaryKeyId}.`;
  }

  // 4. Buffer Integration Service
  let bufferStatus: IntegrationDiagnosticStatus;
  let bufferSummary: string;
  if (!env.keyringConfigured) {
    bufferStatus = "not_configured";
    bufferSummary =
      "Buffer API keys cannot be encrypted until the primary credential encryption key is configured.";
  } else if (db.bufferErrorCount > 0) {
    bufferStatus = "degraded";
    bufferSummary = `${db.bufferErrorCount} workspace Buffer integration(s) report sync errors.`;
  } else if (db.bufferConnectedWorkspaces > 0) {
    bufferStatus = "operational";
    bufferSummary = `${db.bufferConnectedWorkspaces} workspace(s) linked cleanly (${db.bufferArmedRules} active BUFFER_POST rules).`;
  } else {
    bufferStatus = "configured_unvalidated";
    bufferSummary =
      "Encrypted workspace credential storage ready; no creators have linked Buffer tokens yet.";
  }

  // 5. Cloudinary Media Pipeline
  let cloudinaryStatus: IntegrationDiagnosticStatus;
  let cloudinarySummary: string;
  if (!env.hasCloudinaryCloudName && !env.hasCloudinaryApiKey && !env.hasCloudinaryApiSecret) {
    cloudinaryStatus = "not_configured";
    cloudinarySummary = "Cloudinary media environment variables are not configured.";
  } else if (
    !env.hasCloudinaryCloudName ||
    !env.hasCloudinaryApiKey ||
    !env.hasCloudinaryApiSecret
  ) {
    cloudinaryStatus = "degraded";
    cloudinarySummary = "Partial Cloudinary credentials detected; signed uploads require cloud name, API key, and secret.";
  } else {
    cloudinaryStatus = "operational";
    cloudinarySummary = `Signed Cloudinary uploads configured for cloud "${env.cloudinaryCloudNameSafe}".`;
  }

  // 6. Transactional Email (Resend)
  let mailStatus: IntegrationDiagnosticStatus;
  let mailSummary: string;
  if (!env.hasResendApiKey || !env.hasMailFrom) {
    mailStatus = "not_configured";
    mailSummary = "Resend API key or sender address is not configured; workspace invite emails fall back cleanly.";
  } else {
    mailStatus = "configured_unvalidated";
    mailSummary = `Resend credentials configured${env.mailFromDomain ? ` (${env.mailFromDomain})` : ""}; live send status verified per dispatch.`;
  }

  // 7. Worker Runtime & Cron Auth
  let workerStatus: IntegrationDiagnosticStatus;
  let workerSummary: string;
  if (!env.configModeValid || !env.hasCronSecret) {
    workerStatus = "not_configured";
    workerSummary = !env.hasCronSecret
      ? "CRON_SECRET is missing; scheduled maintenance endpoints fail closed."
      : `Invalid INSTADM_MODE="${env.instadmModeRaw}" for NODE_ENV=${env.nodeEnv}.`;
  } else if (db.workerHealthStatus === "paused") {
    workerStatus = "disabled_by_policy";
    workerSummary = "Worker dispatch is paused by platform flags or global killswitches.";
  } else if (db.workerHealthStatus === "healthy") {
    workerStatus = "operational";
    workerSummary = `${db.freshWorkers} fresh worker(s) polling (${env.configuredMode} mode).`;
  } else if (
    db.workerHealthStatus === "degraded" ||
    db.workerHealthStatus === "stale_heartbeat" ||
    db.workerHealthStatus === "offline"
  ) {
    workerStatus = "degraded";
    workerSummary = `Worker assessment is "${db.workerHealthStatus}" (${db.freshWorkers} fresh, ${db.staleWorkers} stale).`;
  } else {
    workerStatus = "not_configured";
    workerSummary = "Worker runtime configuration is unavailable.";
  }

  // 8. Supabase Core Platform
  let supabaseStatus: IntegrationDiagnosticStatus;
  let supabaseSummary: string;
  if (
    !env.hasSupabaseUrl ||
    !env.hasSupabaseAnonKey ||
    !env.hasSupabaseServiceKey ||
    !env.hasAdminSessionSecret
  ) {
    supabaseStatus = "not_configured";
    supabaseSummary = "Required Supabase or Admin session environment configuration is missing.";
  } else if (!db.pingOk) {
    supabaseStatus = "degraded";
    supabaseSummary = "Supabase database health probe failed.";
  } else {
    supabaseStatus = "operational";
    supabaseSummary = `PostgreSQL & Supabase Auth reachable (${db.pingLatencyMs ?? 0}ms query roundtrip).`;
  }

  const cards: SafeIntegrationDiagnosticCard[] = [
    {
      id: "instagram_oauth",
      category: "Meta & Channels",
      title: "Instagram App & OAuth",
      status: igOauthStatus,
      summary: igOauthSummary,
      details: {
        hasInstagramAppId: env.hasInstagramAppId,
        hasInstagramAppSecret: env.hasInstagramAppSecret,
        hasOauthStateSecret: env.hasOauthStateSecret,
        redirectUriValid: env.redirectUriValid,
        redirectSafeEndpoint: env.redirectSafeEndpoint,
        graphApiVersion: env.graphApiVersion,
        liveConnectedCount: db.instagramLiveConnectedCount,
        sandboxConnectedCount: db.instagramSandboxConnectedCount,
        reauthRequiredCount: db.instagramReauthCount,
      },
    },
    {
      id: "instagram_webhooks",
      category: "Meta & Channels",
      title: "Webhook Verification & Events",
      status: webhookStatus,
      summary: webhookSummary,
      details: {
        hasWebhookVerifyToken: env.hasWebhookVerifyToken,
        hasInstagramAppSecret: env.hasInstagramAppSecret,
        liveWebhooksPaused: env.liveWebhooksPaused,
        verifiedAt: db.webhookVerifiedAt,
        lastEventAt: db.webhookLastEventAt,
        lastRejectReason: db.webhookLastRejectReason,
        subscribedConnectionsCount: db.webhookSubscribedCount,
        totalReceived: db.webhookTotalReceived,
        totalRejected: db.webhookTotalRejected,
      },
    },
    {
      id: "credential_keyring",
      category: "Security",
      title: "AES-256-GCM Credential Keyring",
      status: keyringStatus,
      summary: keyringSummary,
      details: {
        configured: env.keyringConfigured,
        primaryKeyId: env.primaryKeyId,
        previousKeysCount: env.previousKeysCount,
        instagramTotal: db.keyringInstagramTotal,
        instagramOnPrimary: db.keyringInstagramOnPrimary,
        instagramRemaining: db.keyringInstagramRemaining,
        bufferTotal: db.keyringBufferTotal,
        bufferOnPrimary: db.keyringBufferOnPrimary,
        bufferRemaining: db.keyringBufferRemaining,
        total_remaining_rotation: db.totalRemainingRotation,
      },
    },
    {
      id: "buffer_integration",
      category: "Meta & Channels",
      title: "Buffer API & Scheduling",
      status: bufferStatus,
      summary: bufferSummary,
      details: {
        connectedWorkspaces: db.bufferConnectedWorkspaces,
        armedBufferRules: db.bufferArmedRules,
        bufferErrorCount: db.bufferErrorCount,
        bufferRemainingRotation: db.keyringBufferRemaining,
      },
    },
    {
      id: "cloudinary_media",
      category: "Media & Messaging",
      title: "Cloudinary Media Storage",
      status: cloudinaryStatus,
      summary: cloudinarySummary,
      details: {
        hasCloudinaryCloudName: env.hasCloudinaryCloudName,
        cloudName: env.cloudinaryCloudNameSafe,
        hasCloudinaryApiKey: env.hasCloudinaryApiKey,
        hasCloudinaryApiSecret: env.hasCloudinaryApiSecret,
      },
    },
    {
      id: "resend_mail",
      category: "Media & Messaging",
      title: "Transactional Mail (Resend)",
      status: mailStatus,
      summary: mailSummary,
      details: {
        hasResendApiKey: env.hasResendApiKey,
        hasMailFrom: env.hasMailFrom,
        mailFromDomain: env.mailFromDomain,
      },
    },
    {
      id: "worker_runtime",
      category: "Runtime & Data",
      title: "Queue Workers & Cron Scheduling",
      status: workerStatus,
      summary: workerSummary,
      details: {
        configuredMode: env.configuredMode,
        nodeEnv: env.nodeEnv,
        hasCronSecret: env.hasCronSecret,
        workerHealthStatus: db.workerHealthStatus,
        freshWorkers: db.freshWorkers,
        staleWorkers: db.staleWorkers,
        sandboxAllowed: db.sandboxAllowed,
        liveAllowed: db.liveAllowed,
      },
    },
    {
      id: "supabase_core",
      category: "Runtime & Data",
      title: "Supabase Database & Auth",
      status: supabaseStatus,
      summary: supabaseSummary,
      details: {
        hasSupabaseUrl: env.hasSupabaseUrl,
        supabaseHost: env.supabaseHost,
        hasSupabaseAnonKey: env.hasSupabaseAnonKey,
        hasSupabaseServiceKey: env.hasSupabaseServiceKey,
        hasAdminSessionSecret: env.hasAdminSessionSecret,
        dbPingOk: db.pingOk,
        pingLatencyMs: db.pingLatencyMs,
      },
    },
  ];

  let overallPosture: IntegrationDiagnosticStatus = "operational";
  if (cards.some((c) => c.status === "degraded" || c.status === "reauth_required")) {
    overallPosture = "degraded";
  } else if (cards.some((c) => c.status === "not_configured")) {
    overallPosture = "configured_unvalidated";
  } else if (cards.some((c) => c.status === "disabled_by_policy")) {
    overallPosture = "disabled_by_policy";
  }

  return {
    observedAt: input.nowIso,
    overallPosture,
    cards,
  };
}
