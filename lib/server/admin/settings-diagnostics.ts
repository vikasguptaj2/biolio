import "server-only";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import { parseConfiguredEnvMode } from "@/lib/instadm/access-policy";
import {
  getInstadmProviderEnv,
  getServerEnv,
  parseValidatedRedirectUri,
} from "@/lib/server/config/env";
import { getGlobalAdminQueueHealth } from "@/lib/server/instadm/queue/health";
import { inspectCredentialKeyRingHealth } from "@/lib/server/instadm/security/credentials";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  assertSafeDiagnosticsPayload,
  evaluateAllSafeIntegrationDiagnostics,
  type AdminSettingsDiagnosticsSnapshot,
} from "./settings-diagnostics-core";

function asObj(val: unknown): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return {};
  return val as Record<string, unknown>;
}

function safeOriginPath(rawUrl: string | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function safeHostname(rawUrl: string): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

export async function getAdminSettingsDiagnostics(actor: {
  userId: string;
  roleId: string;
}): Promise<AdminSettingsDiagnosticsSnapshot> {
  const adminDb = createAdminClient();
  const serverEnv = getServerEnv();
  const nodeEnv = (process.env.NODE_ENV || "development").trim().toLowerCase();
  const configuredMode = parseConfiguredEnvMode(process.env.INSTADM_MODE, nodeEnv);

  let providerEnv: ReturnType<typeof getInstadmProviderEnv> | null = null;
  let redirectUriValid = false;
  let redirectSafeEndpoint: string | null = null;
  let graphApiVersion = serverEnv.META_GRAPH_API_VERSION || "v24.0";
  try {
    providerEnv = getInstadmProviderEnv();
    redirectSafeEndpoint = safeOriginPath(providerEnv.instagramRedirectUri);
    redirectUriValid = Boolean(providerEnv.instagramRedirectUri);
    graphApiVersion = providerEnv.graphApiVersion;
  } catch {
    try {
      const validated = parseValidatedRedirectUri(
        process.env.INSTAGRAM_REDIRECT_URI,
        nodeEnv
      );
      redirectUriValid = Boolean(validated);
      redirectSafeEndpoint = safeOriginPath(validated);
    } catch {
      redirectUriValid = false;
    }
  }

  let keyring = { configured: false, primaryKeyId: null as string | null, previousKeyIds: [] as string[] };
  try {
    keyring = inspectCredentialKeyRingHealth();
  } catch {
    keyring = { configured: false, primaryKeyId: null, previousKeyIds: [] };
  }

  const mailFromRaw = (process.env.EMAIL_FROM || process.env.MAIL_FROM || "").trim();
  const mailFromDomain = mailFromRaw.includes("@")
    ? (mailFromRaw.split("@").pop() || "").replace(/[>\s].*$/, "").trim() || null
    : null;
  const resendKey = (process.env.RESEND_API_KEY || "").trim();

  const pingStarted = Date.now();
  const [pingRes, queuePack, connRes, bufferRes, bufferRulesRes, keyringRes] =
    await Promise.all([
      adminDb
        .from("platform_settings")
        .select("key", { count: "exact", head: true })
        .then(
          (r) => ({ ok: !r.error, latencyMs: Date.now() - pingStarted }),
          () => ({ ok: false, latencyMs: null as number | null })
        ),
      getGlobalAdminQueueHealth({ userId: actor.userId, roleId: actor.roleId }),
      adminDb
        .from("instagram_connections")
        .select("provider_mode, status, token_refresh_failures, webhook_subscribed, disconnected_at"),
      adminDb
        .from("instadm_buffer_integrations")
        .select("workspace_id, organization_id, last_error"),
      adminDb
        .from("automation_rules")
        .select("*", { count: "exact", head: true })
        .eq("post_scope", "BUFFER_POST")
        .eq("status", "ACTIVE"),
      adminDb
        .rpc("instadm_get_keyring_rotation_status", {
          p_actor_user_id: actor.userId,
          p_actor_role_id: actor.roleId,
          p_primary_key_id: keyring.primaryKeyId ?? undefined,
        })
        .then((res) => res, () => ({ data: null })),
    ]);

  const connections = connRes.data || [];
  let instagramConnectedCount = 0;
  let instagramLiveConnectedCount = 0;
  let instagramSandboxConnectedCount = 0;
  let instagramReauthCount = 0;
  let instagramRefreshFailureCount = 0;
  let webhookSubscribedCount = 0;

  for (const row of connections) {
    const active = row.disconnected_at === null && row.status !== "not_connected";
    if (row.status === "connected" && active) {
      instagramConnectedCount += 1;
      if (row.provider_mode === "live") instagramLiveConnectedCount += 1;
      if (row.provider_mode === "sandbox") instagramSandboxConnectedCount += 1;
    }
    if (row.status === "expired" || (row.status === "revoked" && active)) {
      instagramReauthCount += 1;
    }
    if ((row.token_refresh_failures ?? 0) > 0 && active) {
      instagramRefreshFailureCount += 1;
    }
    if (row.webhook_subscribed && active) {
      webhookSubscribedCount += 1;
    }
  }

  const bufferRows = bufferRes.data || [];
  const bufferErrorCount = bufferRows.filter(
    (b) => typeof b.last_error === "string" && b.last_error.trim().length > 0
  ).length;

  const keyringRoot = asObj(keyringRes.data);
  const igK = asObj(keyringRoot.instagram_credentials);
  const bufK = asObj(keyringRoot.buffer_credentials);

  const flags = asObj(queuePack.queueHealth.control_flags);
  const liveAutomationPaused =
    CREATOR_PILOT.automationPaused ||
    flags["feature.instagram_automation_enabled"] !== true ||
    flags["killswitch.instadm_global"] === true ||
    flags["killswitch.automation_dispatch"] === true;
  const liveWebhooksPaused =
    CREATOR_PILOT.automationPaused ||
    flags["feature.instagram_webhook_ingestion_enabled"] !== true ||
    flags["killswitch.instadm_global"] === true ||
    flags["killswitch.instagram_webhooks"] === true;
  const sandboxEnabled = flags["feature.instadm_sandbox_enabled"] === true;

  const snapshot = evaluateAllSafeIntegrationDiagnostics({
    nowIso: new Date().toISOString(),
    env: {
      nodeEnv,
      instadmModeRaw: serverEnv.INSTADM_MODE,
      configuredMode: configuredMode.valid ? configuredMode.mode : "INVALID",
      configModeValid: configuredMode.valid,
      liveAutomationPaused,
      liveWebhooksPaused,
      sandboxEnabled,
      hasInstagramAppId: Boolean(serverEnv.INSTAGRAM_APP_ID),
      hasInstagramAppSecret: Boolean(serverEnv.INSTAGRAM_APP_SECRET),
      hasOauthStateSecret: Boolean(serverEnv.INSTAGRAM_OAUTH_STATE_SECRET),
      hasWebhookVerifyToken: Boolean(serverEnv.INSTAGRAM_WEBHOOK_VERIFY_TOKEN),
      redirectUriPresent: Boolean(serverEnv.INSTAGRAM_REDIRECT_URI),
      redirectUriValid,
      redirectSafeEndpoint,
      graphApiVersion,
      keyringConfigured: keyring.configured,
      primaryKeyId: keyring.primaryKeyId,
      previousKeysCount: keyring.previousKeyIds.length,
      hasCloudinaryCloudName: Boolean(serverEnv.CLOUDINARY_CLOUD_NAME),
      cloudinaryCloudNameSafe: serverEnv.CLOUDINARY_CLOUD_NAME || null,
      hasCloudinaryApiKey: Boolean(serverEnv.CLOUDINARY_API_KEY),
      hasCloudinaryApiSecret: Boolean(serverEnv.CLOUDINARY_API_SECRET),
      hasResendApiKey: Boolean(resendKey),
      hasMailFrom: Boolean(mailFromRaw),
      mailFromDomain,
      hasCronSecret: serverEnv.CRON_SECRET.length >= 16,
      hasSupabaseUrl: Boolean(serverEnv.NEXT_PUBLIC_SUPABASE_URL),
      supabaseHost: safeHostname(serverEnv.NEXT_PUBLIC_SUPABASE_URL),
      hasSupabaseAnonKey: Boolean(serverEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY),
      hasSupabaseServiceKey: Boolean(serverEnv.SUPABASE_SERVICE_ROLE_KEY),
      hasAdminSessionSecret: serverEnv.ADMIN_SESSION_SECRET.length >= 32,
    },
    db: {
      pingOk: pingRes.ok,
      pingLatencyMs: pingRes.latencyMs,
      instagramConnectedCount,
      instagramLiveConnectedCount,
      instagramSandboxConnectedCount,
      instagramReauthCount,
      instagramRefreshFailureCount,
      webhookSubscribedCount,
      webhookVerifiedAt: queuePack.webhookTelemetry?.verified_at ?? null,
      webhookLastEventAt: queuePack.webhookTelemetry?.last_event_at ?? null,
      webhookLastRejectReason: queuePack.webhookTelemetry?.last_reject_reason ?? null,
      webhookTotalReceived: queuePack.webhookTelemetry?.total_received ?? 0,
      webhookTotalRejected: queuePack.webhookTelemetry?.total_rejected ?? 0,
      keyringInstagramTotal: Number(igK.total ?? 0),
      keyringInstagramOnPrimary: Number(igK.on_primary ?? 0),
      keyringInstagramRemaining: Number(igK.remaining_rotation ?? 0),
      keyringBufferTotal: Number(bufK.total ?? 0),
      keyringBufferOnPrimary: Number(bufK.on_primary ?? 0),
      keyringBufferRemaining: Number(bufK.remaining_rotation ?? 0),
      totalRemainingRotation: Number(keyringRoot.total_remaining_rotation ?? 0),
      bufferConnectedWorkspaces: bufferRows.length,
      bufferArmedRules: Number(bufferRulesRes.count ?? 0),
      bufferErrorCount,
      workerHealthStatus: queuePack.healthAssessment.status,
      freshWorkers: queuePack.healthAssessment.freshWorkers,
      staleWorkers: queuePack.healthAssessment.staleWorkers,
      sandboxAllowed: configuredMode.valid && configuredMode.mode === "SANDBOX" && sandboxEnabled,
      liveAllowed: !liveAutomationPaused && configuredMode.valid && configuredMode.mode === "LIVE",
    },
  });

  return assertSafeDiagnosticsPayload(snapshot, [
    serverEnv.INSTAGRAM_APP_SECRET,
    serverEnv.INSTAGRAM_TOKEN_ENCRYPTION_KEY,
    serverEnv.TOKEN_ENCRYPTION_SECRET,
    serverEnv.INSTAGRAM_OAUTH_STATE_SECRET,
    serverEnv.INSTAGRAM_WEBHOOK_VERIFY_TOKEN,
    serverEnv.CLOUDINARY_API_KEY,
    serverEnv.CLOUDINARY_API_SECRET,
    serverEnv.CRON_SECRET,
    serverEnv.SUPABASE_SERVICE_ROLE_KEY,
    serverEnv.ADMIN_SESSION_SECRET,
    resendKey,
  ]);
}
