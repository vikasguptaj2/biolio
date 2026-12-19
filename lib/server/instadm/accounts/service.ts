import "server-only";
import crypto from "node:crypto";
import type { Database, Json } from "@/src/types/database.types";
import { constantTimeCompare } from "@/lib/admin-auth";
import { parseStrictProviderMode } from "@/lib/instadm/access-policy";
import { getInstadmProviderEnv } from "@/lib/server/config/env";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { RouteAccessError } from "@/lib/server/http/guard";
import {
  throwInstadmRpcError,
  type InstadmAuthorizedContext,
} from "@/lib/server/instadm/access";
import { ProviderError } from "@/lib/server/instadm/providers/errors";
import {
  generateDeletionConfirmationCode,
  hashExternalAccountId,
  parseMetaSignedRequest,
} from "@/lib/server/instadm/providers/instagram/signed-request";
import { createLiveInstagramProvider } from "@/lib/server/instadm/providers/instagram/instagram.provider";
import {
  assertConnectionMatchesOperatingMode,
  resolveInstagramProviderForMode,
} from "@/lib/server/instadm/providers/registry";
import { SandboxInstagramProvider } from "@/lib/server/instadm/providers/sandbox/sandbox-instagram.provider";
import { WebhookResolutionError } from "@/lib/server/instadm/webhooks/account-resolver";
import { ingestSandboxSimulatedWebhook } from "@/lib/server/instadm/webhooks/ingestion";
import {
  buildSandboxWebhookEnvelope,
  type SandboxSimulatedEventKind,
} from "@/lib/server/instadm/webhooks/sandbox-fixtures";
import { createPostbackToken } from "@/lib/server/instadm/engine/postback-token";
import { executeTokenRefreshCandidateCore } from "@/lib/server/instadm/accounts/refresh-core";
import { notifyWorkspaceAdminsBestEffort } from "@/lib/server/instadm/notifications/service";
import {
  releaseOutboundRateSlotV2,
  takeOutboundRateSlotV2,
} from "@/lib/server/instadm/engine/send-rate-limiter";
import {
  executeDurableManualMessageSend,
  InboxOperationError,
  type ClaimManualMessageResult,
  type ManualMessageSendRecord,
} from "@/lib/server/instadm/inbox/core";
import { dispatchOutboundViaProvider } from "@/lib/server/instadm/providers/dispatch";
import { CONVERSA_CHANNEL_CAPABILITIES } from "@/lib/server/instagram/conversa-core";
import type {
  AppCredentialsCheckStatus,
  ChannelProvider,
  ChannelSession,
  InstagramConversationMessage,
  InstagramConversationSummary,
  InstagramMediaItem,
  InstadmProviderMode,
} from "@/lib/server/instadm/providers/types";
import {
  decryptInstagramCredentials,
  DEFAULT_INSTADM_OAUTH_REDIRECT,
  encryptInstagramCredentials,
  generateOAuthNonce,
  getPrimaryCredentialKeyId,
  hashOAuthNonce,
  redactSensitiveText,
  signInstagramOAuthState,
  validateInstadmOAuthRedirectPath,
  verifyInstagramOAuthState,
} from "@/lib/server/instadm/security/credentials";
import { createAdminClient } from "@/lib/supabase/admin";

type ConnectionRow = Database["public"]["Tables"]["instagram_connections"]["Row"];
type WebhookStatusRow = Database["public"]["Tables"]["instadm_webhook_status"]["Row"];

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const QUIET_WEBHOOK_THRESHOLD_MS = 15 * 60 * 1000;
const EXPIRING_SOON_MS = 10 * 24 * 60 * 60 * 1000;

export type ConnectionTokenHealth =
  | "healthy"
  | "expiring_soon"
  | "expired"
  | "revoked"
  | "needs_reauth";

export interface InstagramAccountDto {
  id: string;
  workspaceId: string;
  channelType: string;
  providerMode: InstadmProviderMode;
  loginProduct: string;
  externalId: string;
  username: string;
  displayName: string;
  accountType: string;
  avatarUrl: string | null;
  grantedScopes: string[];
  status: ConnectionRow["status"];
  isPaused: boolean;
  webhookSubscribed: boolean;
  webhookSubscribedAt: string | null;
  webhookSubscriptionError: string | null;
  tokenExpiresAt: string | null;
  tokenHealth: ConnectionTokenHealth;
  lastRefreshedAt: string | null;
  lastWebhookReceivedAt: string | null;
  lastErrorCode: string | null;
  lastErrorCategory: string | null;
  lastErrorMessage: string | null;
  lastErrorAt: string | null;
  capabilities: Json;
  diagnostics: Json;
  credentialKeyId: string | null;
  tokenVersion: number;
  cooldownUntil?: string | null;
  cooldownReason?: string | null;
  connectedAt: string | null;
  updatedAt: string;
  waitingForEvents: boolean;
}

export interface AccountAuditEntryDto {
  id: string;
  action: string;
  createdAt: string;
  metadata: Json;
}

export interface AccountDiagnosticsReport {
  account: InstagramAccountDto;
  checkedAt: string;
  appCredentials: AppCredentialsCheckStatus;
  credentialDecryptionOk: boolean;
  needsKeyRotation: boolean;
  apiReachable: boolean;
  apiErrorCode: string | null;
  apiErrorMessage: string | null;
  webhookGlobalStatus: {
    verifiedAt: string | null;
    lastEventAt: string | null;
    waitingForEvents: boolean;
  };
  auditTrail: AccountAuditEntryDto[];
}

export interface TokenRefreshBatchResult {
  scanned: number;
  refreshed: number;
  reencrypted: number;
  expired: number;
  conflicts: number;
  backedOff?: number;
  failed: number;
  timestamp: string;
}

function assertUuid(value: string, label = "Connection ID"): string {
  const clean = value.trim();
  if (!UUID_REGEX.test(clean)) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", `Invalid ${label}.`);
  }
  return clean;
}

function computeTokenHealth(row: ConnectionRow): ConnectionTokenHealth {
  if (row.status === "revoked") return "revoked";
  if (row.status === "expired") return "expired";
  if (row.status === "error" || row.status === "degraded") return "needs_reauth";
  if (!row.token_expires_at) return "healthy";
  const expiresMs = Date.parse(row.token_expires_at);
  if (Number.isNaN(expiresMs)) return "healthy";
  if (expiresMs <= Date.now()) return "expired";
  if (expiresMs - Date.now() <= EXPIRING_SOON_MS) return "expiring_soon";
  return "healthy";
}

function isConnectionWaitingForEvents(
  row: ConnectionRow,
  webhookStatus: WebhookStatusRow | null
): boolean {
  if (row.provider_mode !== "live" || row.status !== "connected") return false;
  if (row.last_webhook_received_at) return false;
  const baselineStr =
    webhookStatus?.verified_at || row.webhook_subscribed_at || row.connected_at;
  if (!baselineStr) return false;
  const baselineMs = Date.parse(baselineStr);
  if (Number.isNaN(baselineMs)) return false;
  return Date.now() - baselineMs >= QUIET_WEBHOOK_THRESHOLD_MS;
}

export function serializeInstagramConnection(
  row: ConnectionRow,
  webhookStatus: WebhookStatusRow | null = null
): InstagramAccountDto {
  const providerMode = parseStrictProviderMode(row.provider_mode);
  if (!providerMode) {
    throw new RouteAccessError(
      500,
      "INVALID_PROVIDER_MODE",
      `Instagram connection ${row.id} has an invalid provider_mode.`
    );
  }
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    channelType: row.channel_type,
    providerMode,
    loginProduct: row.login_product,
    externalId: row.ig_user_id,
    username: row.ig_username,
    displayName: row.display_name || row.ig_username,
    accountType: row.account_type,
    avatarUrl: row.profile_picture_url ?? null,
    grantedScopes: row.granted_scopes || [],
    status: row.status,
    isPaused: row.is_paused,
    webhookSubscribed: row.webhook_subscribed,
    webhookSubscribedAt: row.webhook_subscribed_at ?? null,
    webhookSubscriptionError: row.webhook_subscription_error || null,
    tokenExpiresAt: row.token_expires_at ?? null,
    tokenHealth: computeTokenHealth(row),
    lastRefreshedAt: row.last_refreshed_at ?? null,
    lastWebhookReceivedAt: row.last_webhook_received_at ?? null,
    lastErrorCode: row.last_error_code ?? null,
    lastErrorCategory: row.last_error_category ?? null,
    lastErrorMessage: row.last_error_message ?? null,
    lastErrorAt: row.last_error_at ?? null,
    capabilities: row.capabilities,
    diagnostics: row.diagnostics,
    credentialKeyId: row.credential_key_id ?? null,
    tokenVersion: row.token_version,
    cooldownUntil: row.cooldown_until ?? null,
    cooldownReason: row.cooldown_reason ?? null,
    connectedAt: row.connected_at ?? null,
    updatedAt: row.updated_at,
    waitingForEvents: isConnectionWaitingForEvents(row, webhookStatus),
  };
}

function buildOAuthRedirectUri(requestOrigin: string): string {
  const env = getInstadmProviderEnv();
  if (env.instagramRedirectUri) return env.instagramRedirectUri;
  const origin = publicSiteOrigin(requestOrigin);
  return `${origin}/api/instagram/callback`;
}

function handleProviderRouteError(err: unknown): never {
  if (err instanceof RouteAccessError) throw err;
  if (err instanceof ProviderError) {
    if (err.kind === "auth") {
      throw new RouteAccessError(401, "CHANNEL_NEEDS_REAUTH", err.message);
    }
    if (err.kind === "window_closed") {
      throw new RouteAccessError(409, "MESSAGING_WINDOW_CLOSED", err.message);
    }
    if (err.kind === "rate_limit") {
      throw new RouteAccessError(429, "RATE_LIMITED", err.message);
    }
    if (err.kind === "unsupported_account") {
      throw new RouteAccessError(422, "PERSONAL_ACCOUNT_UNSUPPORTED", err.message);
    }
    throw new RouteAccessError(
      err.httpStatus && err.httpStatus >= 400 ? err.httpStatus : 502,
      err.code || "PROVIDER_ERROR",
      err.message
    );
  }
  throw err;
}

async function fetchConnectionAndCredentials(connectionId: string): Promise<{
  row: ConnectionRow;
  credentialsCiphertext: string | null;
  legacyEncryptedBase64: string | null;
  hasCredentials: boolean;
}> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_instagram_credentials", {
    p_connection_id: connectionId,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new RouteAccessError(500, "CREDENTIAL_LOAD_FAILED", "Could not load account credentials.");
  }
  const obj = data as Record<string, unknown>;
  if (obj.found !== true || !obj.connection || typeof obj.connection !== "object") {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account connection not found.");
  }
  return {
    row: obj.connection as ConnectionRow,
    credentialsCiphertext:
      typeof obj.credentials_ciphertext === "string" ? obj.credentials_ciphertext : null,
    legacyEncryptedBase64:
      typeof obj.legacy_encrypted_base64 === "string"
        ? obj.legacy_encrypted_base64
        : null,
    hasCredentials: obj.has_credentials === true,
  };
}

export interface LoadedConnectionSession {
  row: ConnectionRow;
  session: ChannelSession;
  providerMode: InstadmProviderMode;
  needsReencryption: boolean;
}

/**
 * Internal server helper returning decrypted ChannelSession for background
 * engines and scope resolution without exposing encrypted credentials to routes.
 */
export async function loadChannelSessionByConnectionId(
  rawConnectionId: string,
  options?: {
    expectedWorkspaceId?: string;
    requireConnected?: boolean;
    requireUnpaused?: boolean;
  }
): Promise<LoadedConnectionSession> {
  const connectionId = assertUuid(rawConnectionId);
  const loaded = await fetchConnectionAndCredentials(connectionId);

  if (
    options?.expectedWorkspaceId &&
    loaded.row.workspace_id !== options.expectedWorkspaceId
  ) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  const requireConnected = options?.requireConnected ?? true;
  if (
    requireConnected &&
    (loaded.row.disconnected_at !== null || loaded.row.status !== "connected")
  ) {
    throw new RouteAccessError(
      422,
      "CHANNEL_NEEDS_REAUTH",
      "Instagram account connection is disconnected or requires reconnection."
    );
  }

  if (options?.requireUnpaused && loaded.row.is_paused) {
    throw new RouteAccessError(
      409,
      "CHANNEL_INACTIVE",
      "Instagram account automation is currently paused."
    );
  }

  const providerMode = parseStrictProviderMode(loaded.row.provider_mode);
  if (!providerMode) {
    throw new RouteAccessError(
      500,
      "INVALID_PROVIDER_MODE",
      "Instagram connection has an invalid provider_mode."
    );
  }

  if (
    !loaded.credentialsCiphertext &&
    !loaded.legacyEncryptedBase64 &&
    providerMode === "sandbox"
  ) {
    return {
      row: loaded.row,
      session: buildChannelSession(loaded.row, "sandbox-session-token"),
      providerMode,
      needsReencryption: false,
    };
  }

  if (!loaded.hasCredentials) {
    throw new RouteAccessError(
      422,
      "CHANNEL_NEEDS_REAUTH",
      "Instagram account credentials are missing. Reconnect the account."
    );
  }

  const decrypted = decryptInstagramCredentials({
    credentialsCiphertext: loaded.credentialsCiphertext,
    legacyEncryptedBase64: loaded.legacyEncryptedBase64,
  });

  return {
    row: loaded.row,
    session: buildChannelSession(loaded.row, decrypted.payload.accessToken),
    providerMode,
    needsReencryption: decrypted.needsReencryption,
  };
}

export async function markConnectionNeedsReauth(params: {
  workspaceId: string;
  connectionId: string;
  errorCode?: string;
  errorMessage?: string;
  actorUserId?: string | null;
}): Promise<void> {
  const adminDb = createAdminClient();
  await adminDb.rpc("instadm_update_connection_diagnostics", {
    p_workspace_id: params.workspaceId,
    p_connection_id: assertUuid(params.connectionId),
    p_actor_user_id: params.actorUserId ?? undefined,
    p_status: "expired",
    p_webhook_subscribed: false,
    p_last_error_code: params.errorCode || "CHANNEL_NEEDS_REAUTH",
    p_last_error_category: "auth",
    p_last_error_message:
      redactSensitiveText(
        params.errorMessage || "Instagram authorization expired or was revoked."
      ),
    p_audit_action: "channel.needs_reauth",
  });
}

function buildChannelSession(
  row: ConnectionRow,
  accessToken: string
): ChannelSession {
  const providerMode = parseStrictProviderMode(row.provider_mode);
  if (!providerMode) {
    throw new RouteAccessError(
      500,
      "INVALID_PROVIDER_MODE",
      "Instagram connection has an invalid provider_mode."
    );
  }
  const rawCaps =
    row.capabilities && typeof row.capabilities === "object" && !Array.isArray(row.capabilities)
      ? (row.capabilities as Record<string, unknown>)
      : {};
  const loginProduct =
    row.login_product === "facebook_login"
      ? "facebook_login"
      : row.login_product === "sandbox"
        ? "sandbox"
        : "instagram_login";

  return {
    connectionId: row.id,
    workspaceId: row.workspace_id,
    channelType: row.channel_type === "tiktok" ? "tiktok" : "instagram",
    providerMode,
    loginProduct,
    grantedScopes: Array.isArray(row.granted_scopes)
      ? row.granted_scopes.map(String)
      : undefined,
    capabilities: {
      commentTriggers:
        typeof rawCaps.commentTriggers === "boolean"
          ? rawCaps.commentTriggers
          : undefined,
      linkButtons:
        typeof rawCaps.linkButtons === "boolean"
          ? rawCaps.linkButtons
          : undefined,
      postbackPayloadLength:
        typeof rawCaps.postbackPayloadLength === "number"
          ? rawCaps.postbackPayloadLength
          : undefined,
      followStatus:
        rawCaps.followStatus === "lookup" || rawCaps.followStatus === "webhook"
          ? rawCaps.followStatus
          : undefined,
    },
    externalAccountId: row.ig_user_id,
    username: row.ig_username,
    accessToken,
  };
}

export async function listWorkspaceInstagramAccounts(
  ctx: InstadmAuthorizedContext,
  options?: { includeDisconnected?: boolean }
): Promise<{
  accounts: InstagramAccountDto[];
  webhookStatus: { verifiedAt: string | null; lastEventAt: string | null };
}> {
  const adminDb = createAdminClient();
  let query = adminDb
    .from("instagram_connections")
    .select("*")
    .eq("workspace_id", ctx.workspaceId)
    .order("connected_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });

  if (!options?.includeDisconnected) {
    query = query.is("disconnected_at", null).neq("status", "not_connected");
  }

  const [{ data: rows, error }, { data: whRow }] = await Promise.all([
    query,
    adminDb
      .from("instadm_webhook_status")
      .select("*")
      .eq("channel_type", "instagram")
      .maybeSingle(),
  ]);

  if (error) {
    throw new RouteAccessError(500, "ACCOUNTS_LOAD_FAILED", "Failed to load Instagram accounts.");
  }

  const filtered = (rows || []).filter((r) =>
    ctx.mode === "SANDBOX"
      ? r.provider_mode === "sandbox"
      : r.provider_mode === "live"
  );

  return {
    accounts: filtered.map((r) => serializeInstagramConnection(r, whRow ?? null)),
    webhookStatus: {
      verifiedAt: whRow?.verified_at ?? null,
      lastEventAt: whRow?.last_event_at ?? null,
    },
  };
}

export async function getWorkspaceInstagramAccount(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string
): Promise<{
  account: InstagramAccountDto;
  webhookStatus: { verifiedAt: string | null; lastEventAt: string | null };
}> {
  const connectionId = assertUuid(rawConnectionId);
  const adminDb = createAdminClient();
  const [{ data: row, error }, { data: whRow }] = await Promise.all([
    adminDb
      .from("instagram_connections")
      .select("*")
      .eq("id", connectionId)
      .eq("workspace_id", ctx.workspaceId)
      .maybeSingle(),
    adminDb
      .from("instadm_webhook_status")
      .select("*")
      .eq("channel_type", "instagram")
      .maybeSingle(),
  ]);

  if (error) {
    throw new RouteAccessError(500, "ACCOUNT_LOAD_FAILED", "Failed to load Instagram account.");
  }
  if (!row || (row.disconnected_at !== null && row.status === "not_connected")) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  return {
    account: serializeInstagramConnection(row, whRow ?? null),
    webhookStatus: {
      verifiedAt: whRow?.verified_at ?? null,
      lastEventAt: whRow?.last_event_at ?? null,
    },
  };
}

export async function startInstagramConnectOAuth(
  ctx: InstadmAuthorizedContext,
  options: {
    requestOrigin: string;
    targetConnectionId?: string | null;
    redirectTo?: string | null;
  }
): Promise<{ url: string; mode: "LIVE" | "SANDBOX" }> {
  if (ctx.mode === "DISABLED") {
    throw new RouteAccessError(
      403,
      "INSTADM_DISABLED",
      "Instagram account connection is disabled in the current mode."
    );
  }

  if (
    !ctx.sessionBindingHash ||
    !/^[0-9a-f]{64}$/i.test(ctx.sessionBindingHash)
  ) {
    throw new RouteAccessError(
      401,
      "OAUTH_SESSION_REQUIRED",
      "A verified active creator session is required to connect an Instagram account."
    );
  }

  const adminDb = createAdminClient();
  let targetConnectionId: string | null = null;
  if (options.targetConnectionId) {
    targetConnectionId = assertUuid(options.targetConnectionId, "Target connection ID");
    const { data: targetRow, error: targetErr } = await adminDb
      .from("instagram_connections")
      .select("id, provider_mode")
      .eq("id", targetConnectionId)
      .eq("workspace_id", ctx.workspaceId)
      .maybeSingle();
    if (targetErr) {
      throw new RouteAccessError(
        503,
        "ACCOUNT_LOOKUP_FAILED",
        "Temporary database failure inspecting target Instagram connection."
      );
    }
    if (!targetRow) {
      throw new RouteAccessError(404, "NOT_FOUND", "Target Instagram connection not found.");
    }
    assertConnectionMatchesOperatingMode(ctx.mode, targetRow.provider_mode);
  }

  const provider = resolveInstagramProviderForMode(ctx.mode);
  if (!provider.isConfigured()) {
    throw new RouteAccessError(
      503,
      "CHANNEL_NOT_CONFIGURED",
      "Instagram App ID and Secret are not configured on this server."
    );
  }

  const loginProduct: "instagram_login" | "sandbox" =
    ctx.mode === "SANDBOX" ? "sandbox" : "instagram_login";
  const operation: "connect" | "reconnect" = targetConnectionId
    ? "reconnect"
    : "connect";
  const { rawNonce, nonceHash } = generateOAuthNonce();

  let safeRedirectTo = DEFAULT_INSTADM_OAUTH_REDIRECT;
  if (
    options.redirectTo !== undefined &&
    options.redirectTo !== null &&
    options.redirectTo.trim() !== ""
  ) {
    const validated = validateInstadmOAuthRedirectPath(options.redirectTo.trim());
    if (!validated) {
      throw new RouteAccessError(
        400,
        "INVALID_REDIRECT_PATH",
        "OAuth redirect destination must be a safe internal /dashboard path."
      );
    }
    safeRedirectTo = validated;
  }

  const { data: nonceRes, error: nonceErr } = await adminDb.rpc(
    "instadm_issue_oauth_nonce_v3",
    {
      p_nonce_hash: nonceHash,
      p_workspace_id: ctx.workspaceId,
      p_user_id: ctx.userId,
      p_session_id_hash: ctx.sessionBindingHash,
      p_channel_type: "instagram",
      p_login_product: loginProduct,
      p_operation: operation,
      p_target_connection_id: targetConnectionId ?? undefined,
      p_redirect_to: safeRedirectTo,
      p_ttl_seconds: 600,
    }
  );
  if (nonceErr) {
    throw new RouteAccessError(500, "OAUTH_STATE_FAILED", "Could not initialize OAuth handshake.");
  }
  const parsedNonce = nonceRes as Record<string, unknown> | null;
  if (!parsedNonce || parsedNonce.ok !== true) {
    throwInstadmRpcError(parsedNonce, "Could not initialize OAuth handshake.");
  }

  const state = signInstagramOAuthState({
    workspaceId: ctx.workspaceId,
    userId: ctx.userId,
    sessionBindingHash: ctx.sessionBindingHash,
    channelType: "instagram",
    operation,
    nonce: rawNonce,
    loginProduct,
    targetConnectionId,
    redirectTo: safeRedirectTo,
    ttlSeconds: 600,
  });

  const redirectUri = buildOAuthRedirectUri(options.requestOrigin);
  const url = provider.getAuthorizationUrl({ state, redirectUri });

  return {
    url,
    mode: ctx.mode,
  };
}

export async function connectSandboxInstagramAccount(
  ctx: InstadmAuthorizedContext,
  input?: {
    preferredUsername?: string;
    targetConnectionId?: string;
  }
): Promise<InstagramAccountDto> {
  if (ctx.mode !== "SANDBOX") {
    throw new RouteAccessError(
      403,
      "SANDBOX_ONLY",
      "Practice sandbox accounts can only be created when InstaDM runs in Sandbox mode."
    );
  }

  const sandboxProvider = new SandboxInstagramProvider();
  const adminDb = createAdminClient();
  let existingIdentity:
    | {
        externalId: string;
        username: string;
        displayName: string;
        accountType: "BUSINESS" | "CREATOR";
      }
    | undefined;
  let targetConnectionId: string | undefined;

  if (input?.targetConnectionId) {
    targetConnectionId = assertUuid(input.targetConnectionId, "Target connection ID");
    const { data: existing, error: existingErr } = await adminDb
      .from("instagram_connections")
      .select("*")
      .eq("id", targetConnectionId)
      .eq("workspace_id", ctx.workspaceId)
      .eq("provider_mode", "sandbox")
      .maybeSingle();
    if (existingErr) {
      throw new RouteAccessError(
        503,
        "ACCOUNT_LOOKUP_FAILED",
        "Temporary database failure verifying sandbox Instagram connection."
      );
    }
    if (!existing) {
      throw new RouteAccessError(404, "NOT_FOUND", "Sandbox Instagram connection not found.");
    }
    existingIdentity = {
      externalId: existing.ig_user_id,
      username: existing.ig_username,
      displayName: existing.display_name || existing.ig_username,
      accountType: existing.account_type === "BUSINESS" ? "BUSINESS" : "CREATOR",
    };
  }

  const profile = await sandboxProvider.completeAuthorization({
    code: "sandbox_direct_connect",
    redirectUri: "http://localhost:3000/api/instagram/callback",
    preferredUsername: input?.preferredUsername,
    existingIdentity,
  });

  const encrypted = encryptInstagramCredentials({
    accessToken: profile.credentials.accessToken,
    grantedScopes: profile.grantedScopes,
  });

  const { data: upsertRes, error: upsertErr } = await adminDb.rpc(
    "instadm_upsert_instagram_connection",
    {
      p_workspace_id: ctx.workspaceId,
      p_actor_user_id: ctx.userId,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_login_product: "sandbox",
      p_ig_user_id: profile.externalId,
      p_ig_username: profile.username,
      p_display_name: profile.displayName,
      p_account_type: profile.accountType,
      p_profile_picture_url: "",
      p_granted_scopes: profile.grantedScopes,
      p_token_expires_at: (profile.expiresAt ?? new Date()).toISOString(),
      p_webhook_subscribed: true,
      p_webhook_subscription_error: "",
      p_capabilities: sandboxProvider.capabilities as unknown as Json,
      p_diagnostics: {
        sandbox: true,
        connectedVia: targetConnectionId ? "sandbox_reconnect" : "sandbox_connect",
      } as Json,
      p_credentials_ciphertext: encrypted.ciphertext,
      p_key_id: encrypted.keyId,
      p_key_version: encrypted.keyVersion,
      p_target_connection_id: targetConnectionId,
      p_hourly_ceiling: 750,
    }
  );

  if (upsertErr) {
    throw new RouteAccessError(500, "SANDBOX_CONNECT_FAILED", "Could not connect sandbox account.");
  }
  const parsed = upsertRes as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true || !parsed.connection) {
    throwInstadmRpcError(parsed, "Could not connect sandbox account.");
  }

  const conn = parsed.connection as ConnectionRow;
  await Promise.all([
    sandboxProvider.syncMediaCache(ctx.workspaceId, conn.id, conn.ig_username),
    sandboxProvider.seedInitialSandboxConversation(ctx.workspaceId, conn.id),
  ]);

  return serializeInstagramConnection(conn, null);
}

export async function completeInstagramOAuthCallback(params: {
  ctx: InstadmAuthorizedContext;
  code: string;
  state: string;
  requestOrigin: string;
  providerOverride?: ChannelProvider;
}): Promise<{
  account: InstagramAccountDto;
  action: string;
  redirectTo: string;
}> {
  const verifiedState = verifyInstagramOAuthState(params.state);
  if (!verifiedState) {
    throw new RouteAccessError(400, "TOKEN_INVALID", "OAuth state signature expired or invalid.");
  }

  if (
    verifiedState.workspaceId !== params.ctx.workspaceId ||
    verifiedState.userId !== params.ctx.userId
  ) {
    throw new RouteAccessError(
      403,
      "NONCE_BINDING_MISMATCH",
      "OAuth callback does not match the signed-in user or workspace."
    );
  }

  if (
    !verifiedState.sessionBindingHash ||
    !params.ctx.sessionBindingHash ||
    !constantTimeCompare(
      verifiedState.sessionBindingHash,
      params.ctx.sessionBindingHash
    )
  ) {
    throw new RouteAccessError(
      403,
      "OAUTH_SESSION_MISMATCH",
      "OAuth callback must complete in the exact authenticated session that initiated the authorization."
    );
  }

  const expectedOperation =
    verifiedState.operation ??
    (verifiedState.targetConnectionId ? "reconnect" : "connect");
  if (
    (expectedOperation === "connect" && Boolean(verifiedState.targetConnectionId)) ||
    (expectedOperation === "reconnect" && !verifiedState.targetConnectionId)
  ) {
    throw new RouteAccessError(
      400,
      "TOKEN_INVALID",
      "OAuth operation binding is inconsistent."
    );
  }

  const adminDb = createAdminClient();
  const nonceHash = hashOAuthNonce(verifiedState.nonce);
  const { data: nonceRes, error: nonceErr } = await adminDb.rpc(
    "instadm_consume_oauth_nonce_v2",
    {
      p_nonce_hash: nonceHash,
      p_workspace_id: verifiedState.workspaceId,
      p_user_id: verifiedState.userId,
      p_session_id_hash: params.ctx.sessionBindingHash,
      p_channel_type: "instagram",
      p_login_product: verifiedState.loginProduct,
      p_operation: expectedOperation,
      p_target_connection_id: verifiedState.targetConnectionId ?? undefined,
    }
  );

  if (nonceErr) {
    throw new RouteAccessError(500, "OAUTH_NONCE_FAILED", "Could not validate OAuth nonce.");
  }
  const parsedNonce = nonceRes as Record<string, unknown> | null;
  if (!parsedNonce || parsedNonce.ok !== true) {
    throwInstadmRpcError(parsedNonce, "OAuth authorization request already used or expired.");
  }

  if (
    parsedNonce.login_product !== verifiedState.loginProduct ||
    parsedNonce.operation !== expectedOperation ||
    (parsedNonce.target_connection_id ?? null) !==
      (verifiedState.targetConnectionId ?? null)
  ) {
    throw new RouteAccessError(
      403,
      "NONCE_BINDING_MISMATCH",
      "OAuth callback parameters do not match the stored authorization request."
    );
  }

  const expectedMode: InstadmProviderMode =
    verifiedState.loginProduct === "sandbox" ? "sandbox" : "live";
  assertConnectionMatchesOperatingMode(params.ctx.mode, expectedMode);

  const provider =
    params.providerOverride ?? resolveInstagramProviderForMode(params.ctx.mode);
  const redirectUri = buildOAuthRedirectUri(params.requestOrigin);

  let connectedProfile;
  try {
    connectedProfile = await provider.completeAuthorization({
      code: params.code,
      redirectUri,
    });
  } catch (err) {
    handleProviderRouteError(err);
  }

  const encrypted = encryptInstagramCredentials({
    accessToken: connectedProfile.credentials.accessToken,
    refreshToken: connectedProfile.credentials.refreshToken ?? null,
    grantedScopes: connectedProfile.grantedScopes,
  });

  // Subscribe webhooks on Meta right after obtaining the long-lived token
  let webhookSubscribed = false;
  let webhookSubError = "";
  try {
    const subResult = await provider.subscribeWebhooks({
      connectionId: verifiedState.targetConnectionId || "pending",
      workspaceId: params.ctx.workspaceId,
      channelType: "instagram",
      providerMode: expectedMode,
      externalAccountId: connectedProfile.externalId,
      username: connectedProfile.username,
      accessToken: connectedProfile.credentials.accessToken,
    });
    webhookSubscribed = subResult.subscribed;
    webhookSubError = subResult.errorMessage || "";
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "auth") {
      handleProviderRouteError(err);
    }
    webhookSubscribed = false;
    webhookSubError =
      err instanceof Error ? redactSensitiveText(err.message) : "Webhook subscription failed.";
  }

  const targetConnectionId =
    typeof parsedNonce.target_connection_id === "string" &&
    parsedNonce.target_connection_id
      ? parsedNonce.target_connection_id
      : undefined;

  const { data: upsertRes, error: upsertErr } = await adminDb.rpc(
    "instadm_upsert_instagram_connection",
    {
      p_workspace_id: params.ctx.workspaceId,
      p_actor_user_id: params.ctx.userId,
      p_channel_type: "instagram",
      p_provider_mode: expectedMode,
      p_login_product: connectedProfile.loginProduct,
      p_ig_user_id: connectedProfile.externalId,
      p_ig_username: connectedProfile.username,
      p_display_name: connectedProfile.displayName,
      p_account_type: connectedProfile.accountType,
      p_profile_picture_url: connectedProfile.avatarUrl || "",
      p_granted_scopes: connectedProfile.grantedScopes,
      p_token_expires_at: (
        connectedProfile.expiresAt ??
        new Date(Date.now() + 60 * 24 * 60 * 60 * 1000)
      ).toISOString(),
      p_webhook_subscribed: webhookSubscribed,
      p_webhook_subscription_error: webhookSubError,
      p_capabilities: provider.capabilities as unknown as Json,
      p_diagnostics: {
        lastConnectedAt: new Date().toISOString(),
        webhookSubscribed,
      } as Json,
      p_credentials_ciphertext: encrypted.ciphertext,
      p_key_id: encrypted.keyId,
      p_key_version: encrypted.keyVersion,
      p_target_connection_id: targetConnectionId,
      p_hourly_ceiling: 750,
    }
  );

  if (upsertErr) {
    throw new RouteAccessError(500, "ACCOUNT_SAVE_FAILED", "Could not save connected Instagram account.");
  }
  const parsedUpsert = upsertRes as Record<string, unknown> | null;
  if (!parsedUpsert || parsedUpsert.ok !== true || !parsedUpsert.connection) {
    throwInstadmRpcError(parsedUpsert, "Could not connect Instagram account.");
  }

  const connRow = parsedUpsert.connection as ConnectionRow;
  if (expectedMode === "sandbox" && provider instanceof SandboxInstagramProvider) {
    await Promise.all([
      provider.syncMediaCache(params.ctx.workspaceId, connRow.id, connRow.ig_username),
      provider.seedInitialSandboxConversation(params.ctx.workspaceId, connRow.id),
    ]);
  }

  const rawRedirect =
    typeof parsedNonce.redirect_to === "string" ? parsedNonce.redirect_to : "";
  const redirectTo =
    validateInstadmOAuthRedirectPath(rawRedirect) ?? DEFAULT_INSTADM_OAUTH_REDIRECT;

  return {
    account: serializeInstagramConnection(connRow, null),
    action: String(parsedUpsert.action || "channel.connected"),
    redirectTo,
  };
}

export async function disconnectInstagramAccount(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  reason = "creator_disconnected"
): Promise<{
  connectionId: string;
  pausedRulesCount: number;
  canceledDeliveriesCount: number;
  canceledJobsCount: number;
}> {
  const connectionId = assertUuid(rawConnectionId);
  const adminDb = createAdminClient();

  const { data: res, error } = await adminDb.rpc(
    "instadm_disconnect_instagram_connection",
    {
      p_workspace_id: ctx.workspaceId,
      p_connection_id: connectionId,
      p_actor_user_id: ctx.userId,
      p_reason: reason,
    }
  );
  if (error) {
    throw new RouteAccessError(500, "DISCONNECT_FAILED", "Failed to disconnect Instagram account.");
  }
  const parsed = res as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not disconnect Instagram account.");
  }

  return {
    connectionId,
    pausedRulesCount: Number(parsed.paused_rules_count || 0),
    canceledDeliveriesCount: Number(parsed.canceled_deliveries || 0),
    canceledJobsCount:
      Number(parsed.canceled_outbound_jobs || 0) +
      Number(parsed.canceled_inbound_jobs || 0),
  };
}

export async function refreshInstagramAccountToken(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  options?: { providerOverride?: ChannelProvider }
): Promise<{ account: InstagramAccountDto; refreshed: boolean; reencrypted: boolean }> {
  const connectionId = assertUuid(rawConnectionId);
  const loaded = await fetchConnectionAndCredentials(connectionId);
  if (
    loaded.row.workspace_id !== ctx.workspaceId ||
    loaded.row.disconnected_at !== null ||
    loaded.row.status === "not_connected"
  ) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  assertConnectionMatchesOperatingMode(ctx.mode, loaded.row.provider_mode);

  const decrypted = decryptInstagramCredentials({
    credentialsCiphertext: loaded.credentialsCiphertext,
    legacyEncryptedBase64: loaded.legacyEncryptedBase64,
  });

  const provider =
    options?.providerOverride ?? resolveInstagramProviderForMode(ctx.mode);
  const adminDb = createAdminClient();

  let refreshedCreds;
  try {
    refreshedCreds = await provider.refreshCredentials(decrypted.payload);
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "auth") {
      await adminDb.rpc("instadm_update_connection_diagnostics", {
        p_workspace_id: ctx.workspaceId,
        p_connection_id: connectionId,
        p_actor_user_id: ctx.userId,
        p_status: "expired",
        p_last_error_code: err.code,
        p_last_error_category: "auth",
        p_last_error_message: err.message,
        p_audit_action: "channel.token_expired",
      });
    }
    handleProviderRouteError(err);
  }

  const nextEncrypted = encryptInstagramCredentials({
    accessToken: refreshedCreds.credentials.accessToken,
    refreshToken: refreshedCreds.credentials.refreshToken ?? decrypted.payload.refreshToken ?? null,
    grantedScopes: decrypted.payload.grantedScopes ?? loaded.row.granted_scopes,
  });

  const { data: rotateRes, error: rotateErr } = await adminDb.rpc(
    "instadm_rotate_instagram_credentials",
    {
      p_connection_id: connectionId,
      p_expected_token_version: loaded.row.token_version,
      p_credentials_ciphertext: nextEncrypted.ciphertext,
      p_key_id: nextEncrypted.keyId,
      p_key_version: nextEncrypted.keyVersion,
      p_token_expires_at: refreshedCreds.expiresAt?.toISOString() ?? undefined,
      p_mark_refreshed: true,
    }
  );

  if (rotateErr) {
    throw new RouteAccessError(500, "TOKEN_ROTATE_FAILED", "Could not persist refreshed credentials.");
  }
  const parsed = rotateRes as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true || !parsed.connection) {
    if (parsed?.code === "VERSION_CONFLICT") {
      throw new RouteAccessError(409, "VERSION_CONFLICT", "Token was already updated concurrently.");
    }
    throwInstadmRpcError(parsed, "Failed to update refreshed token.");
  }

  await adminDb.from("instadm_audit_logs").insert({
    workspace_id: ctx.workspaceId,
    actor_user_id: ctx.userId,
    action: "channel.token_refreshed",
    target_type: "instagram_connection",
    target_id: connectionId,
    metadata: {
      provider_mode: loaded.row.provider_mode,
      key_id: nextEncrypted.keyId,
      reencrypted: decrypted.needsReencryption,
    },
  });

  return {
    account: serializeInstagramConnection(parsed.connection as ConnectionRow, null),
    refreshed: true,
    reencrypted: decrypted.needsReencryption,
  };
}

export async function resubscribeInstagramAccountWebhooks(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  options?: { providerOverride?: ChannelProvider }
): Promise<InstagramAccountDto> {
  const connectionId = assertUuid(rawConnectionId);
  const loaded = await fetchConnectionAndCredentials(connectionId);
  if (
    loaded.row.workspace_id !== ctx.workspaceId ||
    loaded.row.disconnected_at !== null ||
    loaded.row.status === "not_connected"
  ) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  assertConnectionMatchesOperatingMode(ctx.mode, loaded.row.provider_mode);

  const decrypted = decryptInstagramCredentials({
    credentialsCiphertext: loaded.credentialsCiphertext,
    legacyEncryptedBase64: loaded.legacyEncryptedBase64,
  });

  const provider =
    options?.providerOverride ?? resolveInstagramProviderForMode(ctx.mode);
  const session = buildChannelSession(loaded.row, decrypted.payload.accessToken);
  const adminDb = createAdminClient();

  try {
    const sub = await provider.subscribeWebhooks(session);
    const { data: updateRes } = await adminDb.rpc(
      "instadm_update_connection_diagnostics",
      {
        p_workspace_id: ctx.workspaceId,
        p_connection_id: connectionId,
        p_actor_user_id: ctx.userId,
        p_webhook_subscribed: sub.subscribed,
        p_webhook_subscription_error: sub.errorMessage ?? "",
        p_clear_error: sub.subscribed,
        p_last_error_code: sub.subscribed ? undefined : sub.errorCode || "WEBHOOK_SUBSCRIBE_FAILED",
        p_last_error_category: sub.subscribed ? undefined : "webhook_subscription",
        p_last_error_message: sub.subscribed ? undefined : sub.errorMessage || "Webhook subscription failed.",
        p_audit_action: sub.subscribed ? "channel.webhook_subscribed" : "channel.webhook_subscribe_failed",
      }
    );
    const parsed = updateRes as Record<string, unknown> | null;
    if (!parsed || parsed.ok !== true || !parsed.connection) {
      throw new RouteAccessError(500, "UPDATE_FAILED", "Could not record webhook subscription.");
    }
    return serializeInstagramConnection(parsed.connection as ConnectionRow, null);
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "auth") {
      await adminDb.rpc("instadm_update_connection_diagnostics", {
        p_workspace_id: ctx.workspaceId,
        p_connection_id: connectionId,
        p_actor_user_id: ctx.userId,
        p_status: "expired",
        p_webhook_subscribed: false,
        p_last_error_code: err.code,
        p_last_error_category: "auth",
        p_last_error_message: err.message,
        p_audit_action: "channel.needs_reauth",
      });
    }
    handleProviderRouteError(err);
  }
}

export async function setInstagramAccountPaused(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  paused: boolean
): Promise<InstagramAccountDto> {
  const connectionId = assertUuid(rawConnectionId);
  const adminDb = createAdminClient();
  const { data: existing, error: existingErr } = await adminDb
    .from("instagram_connections")
    .select("*")
    .eq("id", connectionId)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (existingErr) {
    throw new RouteAccessError(
      503,
      "ACCOUNT_LOOKUP_FAILED",
      "Temporary database failure verifying Instagram connection."
    );
  }
  if (!existing || (existing.disconnected_at !== null && existing.status === "not_connected")) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }
  assertConnectionMatchesOperatingMode(ctx.mode, existing.provider_mode);

  const { data: updated, error } = await adminDb.rpc(
    "instadm_update_connection_diagnostics",
    {
      p_workspace_id: ctx.workspaceId,
      p_connection_id: connectionId,
      p_actor_user_id: ctx.userId,
      p_is_paused: paused,
      p_audit_action: paused ? "channel.paused" : "channel.resumed",
    }
  );
  if (error) {
    throw new RouteAccessError(500, "PAUSE_UPDATE_FAILED", "Could not update pause state.");
  }
  const parsed = updated as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true || !parsed.connection) {
    throwInstadmRpcError(parsed, "Could not update pause state.");
  }
  return serializeInstagramConnection(parsed.connection as ConnectionRow, null);
}

export async function inspectInstagramAccountDiagnostics(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  options?: { providerOverride?: ChannelProvider }
): Promise<AccountDiagnosticsReport> {
  const connectionId = assertUuid(rawConnectionId);
  const loaded = await fetchConnectionAndCredentials(connectionId);
  if (
    loaded.row.workspace_id !== ctx.workspaceId ||
    loaded.row.disconnected_at !== null ||
    loaded.row.status === "not_connected"
  ) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  assertConnectionMatchesOperatingMode(ctx.mode, loaded.row.provider_mode);

  const provider =
    options?.providerOverride ?? resolveInstagramProviderForMode(ctx.mode);
  const adminDb = createAdminClient();

  let credentialDecryptionOk = false;
  let needsKeyRotation = false;
  let accessToken = "";

  try {
    const unwrapped = decryptInstagramCredentials({
      credentialsCiphertext: loaded.credentialsCiphertext,
      legacyEncryptedBase64: loaded.legacyEncryptedBase64,
    });
    credentialDecryptionOk = Boolean(unwrapped.payload.accessToken);
    needsKeyRotation = unwrapped.needsReencryption;
    accessToken = unwrapped.payload.accessToken;
  } catch {
    credentialDecryptionOk = false;
  }

  const appCredentials = await provider.checkAppCredentials();
  let apiReachable = false;
  let apiErrorCode: string | null = null;
  let apiErrorMessage: string | null = null;
  let nextStatus: ConnectionRow["status"] | undefined;
  let profilePatch: {
    username?: string;
    displayName?: string;
    avatarUrl?: string | null;
    accountType?: string;
  } = {};

  if (credentialDecryptionOk) {
    try {
      const profile = await provider.getAccountProfile(
        buildChannelSession(loaded.row, accessToken)
      );
      apiReachable = true;
      profilePatch = {
        username: profile.username,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        accountType: profile.accountType,
      };
      if (loaded.row.status !== "connected") {
        nextStatus = "connected";
      }
    } catch (err) {
      apiReachable = false;
      if (err instanceof ProviderError) {
        apiErrorCode = err.code;
        apiErrorMessage = err.message;
        if (err.kind === "auth") {
          nextStatus = "expired";
        } else if (err.kind === "permission") {
          nextStatus = "degraded";
        }
      } else {
        apiErrorCode = "DIAGNOSTIC_CHECK_FAILED";
        apiErrorMessage = "Failed to verify Instagram API connectivity.";
      }
    }
  } else {
    apiErrorCode = "CREDENTIALS_UNREADABLE";
    apiErrorMessage = "Stored account credentials could not be decrypted with the current keyring.";
    nextStatus = "error";
  }

  const checkedAt = new Date().toISOString();
  const diagSnapshot = {
    checkedAt,
    appCredentials,
    credentialDecryptionOk,
    needsKeyRotation,
    apiReachable,
    apiErrorCode,
  };

  const [{ data: updated }, { data: whRow }, { data: auditRows }] = await Promise.all([
    adminDb.rpc("instadm_update_connection_diagnostics", {
      p_workspace_id: ctx.workspaceId,
      p_connection_id: connectionId,
      p_actor_user_id: ctx.userId,
      p_status: nextStatus,
      p_clear_error: apiReachable && loaded.row.webhook_subscribed,
      p_last_error_code: apiErrorCode ?? undefined,
      p_last_error_category: nextStatus === "expired" ? "auth" : apiErrorCode ? "diagnostics" : undefined,
      p_last_error_message: apiErrorMessage ?? undefined,
      p_diagnostics: diagSnapshot as Json,
      p_ig_username: profilePatch.username,
      p_display_name: profilePatch.displayName,
      p_profile_picture_url: profilePatch.avatarUrl ?? undefined,
      p_account_type: profilePatch.accountType,
    }),
    adminDb
      .from("instadm_webhook_status")
      .select("*")
      .eq("channel_type", "instagram")
      .maybeSingle(),
    adminDb
      .from("instadm_audit_logs")
      .select("id, action, created_at, metadata")
      .eq("workspace_id", ctx.workspaceId)
      .eq("target_id", connectionId)
      .order("created_at", { ascending: false })
      .limit(12),
  ]);

  const finalRow =
    updated &&
    typeof updated === "object" &&
    !Array.isArray(updated) &&
    (updated as Record<string, unknown>).connection
      ? ((updated as Record<string, unknown>).connection as ConnectionRow)
      : loaded.row;

  const account = serializeInstagramConnection(finalRow, whRow ?? null);

  return {
    account,
    checkedAt,
    appCredentials,
    credentialDecryptionOk,
    needsKeyRotation,
    apiReachable,
    apiErrorCode,
    apiErrorMessage,
    webhookGlobalStatus: {
      verifiedAt: whRow?.verified_at ?? null,
      lastEventAt: whRow?.last_event_at ?? null,
      waitingForEvents: account.waitingForEvents,
    },
    auditTrail: (auditRows || []).map((a) => ({
      id: a.id,
      action: a.action,
      createdAt: a.created_at,
      metadata: a.metadata,
    })),
  };
}

async function resolveActiveChannelSession(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string
): Promise<{ row: ConnectionRow; session: ChannelSession; provider: ChannelProvider }> {
  const connectionId = assertUuid(rawConnectionId);
  const loaded = await fetchConnectionAndCredentials(connectionId);
  if (
    loaded.row.workspace_id !== ctx.workspaceId ||
    loaded.row.disconnected_at !== null ||
    loaded.row.status === "not_connected"
  ) {
    throw new RouteAccessError(404, "NOT_FOUND", "Instagram account not found.");
  }

  assertConnectionMatchesOperatingMode(ctx.mode, loaded.row.provider_mode);

  if (loaded.row.status !== "connected") {
    throw new RouteAccessError(
      409,
      "CHANNEL_NEEDS_REAUTH",
      "Reconnect this Instagram account before continuing."
    );
  }

  const decrypted = decryptInstagramCredentials({
    credentialsCiphertext: loaded.credentialsCiphertext,
    legacyEncryptedBase64: loaded.legacyEncryptedBase64,
  });

  return {
    row: loaded.row,
    session: buildChannelSession(loaded.row, decrypted.payload.accessToken),
    provider: resolveInstagramProviderForMode(ctx.mode),
  };
}

export async function listInstagramAccountMedia(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  limit = 24
): Promise<InstagramMediaItem[]> {
  const { session, provider } = await resolveActiveChannelSession(ctx, rawConnectionId);
  try {
    return await provider.listMedia(session, limit);
  } catch (err) {
    handleProviderRouteError(err);
  }
}

export async function listInstagramAccountConversationsPage(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  options?: { limit?: number; cursor?: string | null }
): Promise<{
  items: InstagramConversationSummary[];
  nextCursor: string | null;
  hasMore: boolean;
}> {
  const { session, provider } = await resolveActiveChannelSession(ctx, rawConnectionId);
  const limit = Math.min(Math.max(Math.trunc(options?.limit ?? 25), 1), 50);
  try {
    const page =
      provider instanceof SandboxInstagramProvider
        ? await provider.listConversationsPage(session, {
            limit,
            cursor: options?.cursor ?? null,
          })
        : {
            items: await provider.listConversations(session, limit),
            nextCursor: null,
            hasMore: false,
          };

    const missingIds = page.items
      .filter((c) => !c.participant.username && c.participant.id)
      .map((c) => c.participant.id);
    if (missingIds.length > 0) {
      const adminDb = createAdminClient();
      const { data: contacts } = await adminDb
        .from("instadm_contacts")
        .select("external_user_id, username")
        .eq("connection_id", session.connectionId)
        .in("external_user_id", missingIds)
        .not("username", "is", null);
      const map = new Map(
        (contacts || []).map((c) => [c.external_user_id, c.username])
      );
      for (const item of page.items) {
        if (!item.participant.username && map.has(item.participant.id)) {
          item.participant.username = map.get(item.participant.id) ?? null;
        }
      }
    }
    return page;
  } catch (err) {
    handleProviderRouteError(err);
  }
}

export async function listInstagramAccountConversations(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  limit = 25
): Promise<InstagramConversationSummary[]> {
  const page = await listInstagramAccountConversationsPage(ctx, rawConnectionId, {
    limit,
  });
  return page.items;
}

export async function listInstagramConversationMessagesPage(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  conversationId: string,
  options?: { limit?: number; before?: string | null }
): Promise<{
  items: InstagramConversationMessage[];
  nextCursor: string | null;
  hasMore: boolean;
}> {
  const cleanConvId = conversationId.trim();
  if (!cleanConvId || cleanConvId.length > 128) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid conversation ID.");
  }
  const limit = Math.min(Math.max(Math.trunc(options?.limit ?? 50), 1), 100);
  const { session, provider } = await resolveActiveChannelSession(ctx, rawConnectionId);
  try {
    if (provider instanceof SandboxInstagramProvider) {
      return await provider.listMessagesPage(session, cleanConvId, {
        limit,
        beforeCursor: options?.before ?? null,
      });
    }
    const items = await provider.listMessages(session, cleanConvId);
    return { items, nextCursor: null, hasMore: false };
  } catch (err) {
    handleProviderRouteError(err);
  }
}

export async function listInstagramConversationMessages(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  conversationId: string
): Promise<InstagramConversationMessage[]> {
  const page = await listInstagramConversationMessagesPage(
    ctx,
    rawConnectionId,
    conversationId,
    { limit: 100 }
  );
  return page.items;
}

function parseManualSendRecord(raw: unknown): ManualMessageSendRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === "string" ? r.id : "";
  const status = r.status;
  if (
    !id ||
    (status !== "sending" &&
      status !== "sent" &&
      status !== "failed_unsent" &&
      status !== "outcome_unknown")
  ) {
    return null;
  }
  return {
    id,
    status,
    attemptCount: typeof r.attemptCount === "number" ? r.attemptCount : 1,
    providerMessageId:
      typeof r.providerMessageId === "string" ? r.providerMessageId : null,
    sentAt: typeof r.sentAt === "string" ? r.sentAt : null,
    errorCode: typeof r.errorCode === "string" ? r.errorCode : null,
    errorSummary: typeof r.errorSummary === "string" ? r.errorSummary : null,
    createdAt:
      typeof r.createdAt === "string" ? r.createdAt : new Date().toISOString(),
  };
}

async function resolveAuthorizedConversationForSend(
  adminDb: ReturnType<typeof createAdminClient>,
  ctx: InstadmAuthorizedContext,
  row: ConnectionRow,
  session: ChannelSession,
  provider: ChannelProvider,
  conversationId: string
): Promise<{
  conversationId: string;
  participantId: string;
  latestInboundAt: string | null;
} | null> {
  if (row.provider_mode === "sandbox") {
    // Use parameterized equality queries (never interpolate untrusted IDs into `.or()`).
    const { data: exactRow, error: exactErr } = await adminDb
      .from("instadm_sandbox_messages")
      .select("conversation_id, recipient_external_id")
      .eq("workspace_id", ctx.workspaceId)
      .eq("connection_id", row.id)
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (exactErr) {
      throw new RouteAccessError(
        503,
        "CONVERSATION_LOOKUP_FAILED",
        "Could not verify conversation ownership."
      );
    }

    let resolvedRow = exactRow;
    const strippedRecipient = conversationId.startsWith("sbx_conv_")
      ? conversationId.slice("sbx_conv_".length).trim()
      : "";
    if (!resolvedRow && strippedRecipient) {
      const { data: fallbackRow, error: fallbackErr } = await adminDb
        .from("instadm_sandbox_messages")
        .select("conversation_id, recipient_external_id")
        .eq("workspace_id", ctx.workspaceId)
        .eq("connection_id", row.id)
        .eq("recipient_external_id", strippedRecipient)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (fallbackErr) {
        throw new RouteAccessError(
          503,
          "CONVERSATION_LOOKUP_FAILED",
          "Could not verify conversation ownership."
        );
      }
      resolvedRow = fallbackRow;
    }

    if (!resolvedRow || !resolvedRow.recipient_external_id) {
      return null;
    }

    const inboundQuery = exactRow
      ? adminDb
          .from("instadm_sandbox_messages")
          .select("created_at")
          .eq("workspace_id", ctx.workspaceId)
          .eq("connection_id", row.id)
          .eq("conversation_id", conversationId)
          .eq("direction", "inbound")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle()
      : adminDb
          .from("instadm_sandbox_messages")
          .select("created_at")
          .eq("workspace_id", ctx.workspaceId)
          .eq("connection_id", row.id)
          .eq("recipient_external_id", resolvedRow.recipient_external_id)
          .eq("direction", "inbound")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle();

    const { data: latestInbound, error: inboundErr } = await inboundQuery;
    if (inboundErr) {
      throw new RouteAccessError(
        503,
        "CONVERSATION_LOOKUP_FAILED",
        "Could not verify messaging window."
      );
    }

    return {
      conversationId,
      participantId: resolvedRow.recipient_external_id,
      latestInboundAt: latestInbound?.created_at ?? null,
    };
  }

  let convs: InstagramConversationSummary[];
  try {
    convs = await provider.listConversations(session, 50);
  } catch (err) {
    handleProviderRouteError(err);
  }
  const match = convs.find((c) => c.id === conversationId);
  if (!match || !match.participant?.id) {
    return null;
  }

  let msgs: InstagramConversationMessage[];
  try {
    msgs = await provider.listMessages(session, conversationId);
  } catch (err) {
    handleProviderRouteError(err);
  }
  let latestInboundMs = -Infinity;
  let latestInboundAt: string | null = null;
  for (const m of msgs) {
    if (m.fromSelf) continue;
    const ms = Date.parse(m.createdAt || "");
    if (Number.isFinite(ms) && ms > latestInboundMs) {
      latestInboundMs = ms;
      latestInboundAt = m.createdAt;
    }
  }
  return {
    conversationId,
    participantId: match.participant.id,
    latestInboundAt,
  };
}

export async function sendInstagramConversationMessage(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  conversationId: string,
  input: { recipientId?: string; idempotencyKey?: string; text: string }
): Promise<{
  providerMessageId: string;
  replayed: boolean;
  sendIntentId: string;
  message: InstagramConversationMessage;
}> {
  const { row, session, provider } = await resolveActiveChannelSession(
    ctx,
    rawConnectionId
  );
  const adminDb = createAdminClient();
  const providerModeStrict = row.provider_mode === "live" ? "live" : "sandbox";

  try {
    return await executeDurableManualMessageSend(
      {
        workspaceId: ctx.workspaceId,
        connectionId: row.id,
        providerMode: providerModeStrict,
        isPaused: Boolean(row.is_paused),
        status: row.status,
        cooldownUntilIso: row.cooldown_until,
        sha256Hex: (canonical) =>
          crypto.createHash("sha256").update(canonical, "utf8").digest("hex"),
        resolveConversation: (convId) =>
          resolveAuthorizedConversationForSend(
            adminDb,
            ctx,
            row,
            session,
            provider,
            convId
          ),
        claimSend: async (intent): Promise<ClaimManualMessageResult> => {
          const { data, error } = await adminDb.rpc(
            "instadm_claim_manual_message_send",
            {
              p_workspace_id: ctx.workspaceId,
              p_connection_id: row.id,
              p_actor_user_id: ctx.userId,
              p_provider_mode: providerModeStrict,
              p_conversation_id: intent.conversationId,
              p_recipient_external_id: intent.recipientId,
              p_idempotency_key: intent.idempotencyKey,
              p_request_digest: intent.requestDigest,
              p_message_text: intent.text,
              p_lease_seconds: 45,
            }
          );
          if (error) {
            return {
              ok: false,
              status: 503,
              code: "SEND_INTENT_UNAVAILABLE",
              message: "Could not reserve durable message send intent.",
            };
          }
          const raw =
            data && typeof data === "object" && !Array.isArray(data)
              ? (data as Record<string, unknown>)
              : null;
          if (!raw || raw.ok !== true) {
            return {
              ok: false,
              status: typeof raw?.status === "number" ? raw.status : 409,
              code:
                typeof raw?.code === "string"
                  ? raw.code
                  : "SEND_INTENT_REJECTED",
              message:
                typeof raw?.message === "string"
                  ? raw.message
                  : "Message send intent was rejected.",
            };
          }
          const action = raw.action;
          const send = parseManualSendRecord(raw.send);
          if (
            !send ||
            (action !== "dispatch" &&
              action !== "replay_sent" &&
              action !== "replay_unknown" &&
              action !== "in_flight")
          ) {
            return {
              ok: false,
              status: 500,
              code: "INVALID_SEND_INTENT_STATE",
              message: "Unexpected manual send intent state.",
            };
          }
          return { ok: true, action, send };
        },
        finalizeSend: async (update) => {
          try {
            const { data, error } = await adminDb.rpc(
              "instadm_finalize_manual_message_send",
              {
                p_send_id: update.sendId,
                p_workspace_id: ctx.workspaceId,
                p_connection_id: row.id,
                p_status: update.status,
                p_provider_message_id: update.providerMessageId ?? undefined,
                p_http_status: update.httpStatus ?? undefined,
                p_error_code: update.errorCode ?? undefined,
                p_error_summary: update.errorSummary ?? undefined,
                p_definitively_unsent: update.definitivelyUnsent ?? undefined,
              }
            );
            if (error) {
              console.error("[instadm/inbox] finalize RPC failed", {
                code: error.code,
                sendId: update.sendId,
              });
              return { ok: false, message: error.message };
            }
            const raw =
              data && typeof data === "object" && !Array.isArray(data)
                ? (data as Record<string, unknown>)
                : null;
            const send = parseManualSendRecord(raw?.send);
            if (!raw || raw.ok !== true || !send) {
              return {
                ok: false,
                message: "Finalize RPC returned an invalid response.",
              };
            }
            return { ok: true, send };
          } catch (err) {
            return {
              ok: false,
              message: err instanceof Error ? err.message : "Finalize error.",
            };
          }
        },
        takeRateSlot: async () => {
          const res = await takeOutboundRateSlotV2({
            connectionId: row.id,
            scopeKind: "direct_message",
          });
          if (res.allowed) {
            return {
              allowed: true,
              code: null,
              slotId: String(res.slotId),
              used: res.used,
              ceiling: res.ceiling,
            };
          }
          return {
            allowed: false,
            code: res.code,
            used: res.used,
            ceiling: res.ceiling,
            retryAfterSeconds: res.retryAfterSeconds,
          };
        },
        releaseRateSlot: async (slotId) => {
          const numericSlotId = Number(slotId);
          if (!Number.isSafeInteger(numericSlotId) || numericSlotId <= 0) {
            return;
          }
          try {
            await releaseOutboundRateSlotV2({
              slotId: numericSlotId,
              connectionId: row.id,
              definitivelyUnsent: true,
            });
          } catch {
            console.error("[instadm/inbox] releaseOutboundRateSlotV2 failed", {
              connectionId: row.id,
              slotId: numericSlotId,
            });
          }
        },
        dispatchOutbound: ({ recipientId, text }) =>
          dispatchOutboundViaProvider(provider, session, {
            actionKind: "direct_message",
            targetId: recipientId,
            stepTag: "inbox_reply",
            message: { text },
          }),
        onAuthFailure: async (dispatchRes) => {
          try {
            await markConnectionNeedsReauth({
              workspaceId: ctx.workspaceId,
              connectionId: row.id,
              errorCode: dispatchRes.errorCode ?? "CHANNEL_NEEDS_REAUTH",
              errorMessage: dispatchRes.sanitizedSummary,
              actorUserId: ctx.userId,
            });
          } catch {
            console.error("[instadm/inbox] markConnectionNeedsReauth failed", {
              connectionId: row.id,
            });
          }
        },
        onRateLimited: async (dispatchRes) => {
          if (!dispatchRes.cooldownSeconds) return;
          const untilIso = new Date(
            Date.now() + dispatchRes.cooldownSeconds * 1000
          ).toISOString();
          const { error: cdErr } = await adminDb
            .from("instagram_connections")
            .update({
              cooldown_until: untilIso,
              cooldown_reason: dispatchRes.errorCode || "RATE_LIMITED",
              updated_at: new Date().toISOString(),
            })
            .eq("id", row.id)
            .eq("workspace_id", ctx.workspaceId);
          if (cdErr) {
            console.error("[instadm/inbox] cooldown update failed", {
              connectionId: row.id,
              code: cdErr.code,
            });
          }
        },
      },
      {
        conversationId,
        recipientId: input.recipientId,
        idempotencyKey: input.idempotencyKey,
        text: input.text,
      }
    );
  } catch (err) {
    if (err instanceof InboxOperationError) {
      throw new RouteAccessError(err.status, err.code, err.message, err.fields);
    }
    throw err;
  }
}

export async function simulateSandboxAccountEvent(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  input: {
    kind: SandboxSimulatedEventKind;
    username: string;
    text: string;
    mediaId?: string;
    isStoryReply?: boolean;
    postbackPayload?: string;
    postbackTitle?: string;
    duplicateReplay?: boolean;
  }
): Promise<{
  inboundEventId: string;
  jobId: string | null;
  correlationId: string;
  enqueued: boolean;
  duplicate: boolean;
  duplicateCount: number;
  status: string;
  ignoreReason: string | null;
  conversationId: string;
  parsedKind: string;
}> {
  if (ctx.mode !== "SANDBOX") {
    throw new RouteAccessError(
      403,
      "SANDBOX_ONLY",
      "Event simulation is only available in Sandbox mode."
    );
  }
  const cleanText = input.text.trim();
  const cleanUsername = input.username.trim().replace(/^@+/, "");
  if (!cleanUsername || cleanUsername.length > 30 || !/^[\w.]+$/.test(cleanUsername)) {
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Username must be 1–30 letters, numbers, underscores, or periods."
    );
  }
  if (!cleanText || cleanText.length > 2200) {
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Simulated event text must be between 1 and 2200 characters."
    );
  }

  const effectiveKind: SandboxSimulatedEventKind =
    input.kind === "message" && input.isStoryReply ? "story_reply" : input.kind;
  const { row, session } = await resolveActiveChannelSession(ctx, rawConnectionId);
  const sandboxProvider = new SandboxInstagramProvider();
  const adminDb = createAdminClient();

  let effectiveMediaId: string | undefined = input.mediaId?.trim() || undefined;
  if (
    effectiveKind === "comment" ||
    effectiveKind === "reel_comment" ||
    effectiveKind === "ad_comment"
  ) {
    if (!effectiveMediaId) {
      const media = await sandboxProvider.listMedia(session, 1);
      effectiveMediaId = media[0]?.id;
    }
    if (!effectiveMediaId) {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "Media post ID is required for simulated comments."
      );
    }
  }

  const built = buildSandboxWebhookEnvelope({
    accountExternalId: row.ig_user_id,
    kind: effectiveKind,
    username: cleanUsername,
    text: cleanText,
    mediaId: effectiveMediaId,
    postbackPayload: input.postbackPayload,
    postbackTitle: input.postbackTitle,
  });

  let ingested;
  try {
    ingested = await ingestSandboxSimulatedWebhook(
      {
        workspaceId: ctx.workspaceId,
        connectionId: row.id,
        externalAccountId: row.ig_user_id,
        rawPayload: built.payload,
      },
      adminDb
    );

    if (input.duplicateReplay) {
      ingested = await ingestSandboxSimulatedWebhook(
        {
          workspaceId: ctx.workspaceId,
          connectionId: row.id,
          externalAccountId: row.ig_user_id,
          rawPayload: built.payload,
        },
        adminDb
      );
    }
  } catch (err) {
    if (err instanceof WebhookResolutionError) {
      throw new RouteAccessError(
        err.retryable ? 503 : 400,
        err.code,
        err.message
      );
    }
    throw err;
  }

  const sandboxMsgKind =
    effectiveKind === "comment" ||
    effectiveKind === "reel_comment" ||
    effectiveKind === "ad_comment"
      ? "comment"
      : effectiveKind === "postback" || effectiveKind === "quick_reply"
        ? "postback"
        : "message";

  await adminDb.rpc("instadm_sandbox_record_message", {
    p_workspace_id: ctx.workspaceId,
    p_connection_id: row.id,
    p_direction: "inbound",
    p_kind: sandboxMsgKind,
    p_recipient_external_id: built.senderExternalId,
    p_recipient_username: built.senderUsername,
    p_comment_id: sandboxMsgKind === "comment" ? built.externalEventId : undefined,
    p_media_id: built.mediaId ?? undefined,
    p_conversation_id: built.conversationId,
    p_message_text:
      effectiveKind === "postback" || effectiveKind === "quick_reply"
        ? built.postbackPayload || cleanText
        : cleanText,
    p_provider_message_id: built.externalEventId,
    p_metadata: {
      simulated: true,
      simulatedKind: effectiveKind,
      isStoryReply: effectiveKind === "story_reply",
      inboundEventId: ingested.inboundEventId,
      correlationId: ingested.correlationId,
      duplicateReplay: Boolean(input.duplicateReplay),
    },
  });

  return {
    inboundEventId: ingested.inboundEventId,
    jobId: ingested.jobId,
    correlationId: ingested.correlationId,
    enqueued: ingested.enqueued,
    duplicate: ingested.duplicate,
    duplicateCount: ingested.duplicateCount,
    status: ingested.status,
    ignoreReason: ingested.ignoreReason,
    conversationId: built.conversationId,
    parsedKind: ingested.parsedKind,
  };
}

/**
 * Simulates the contact tapping an awaiting opening/follow-gate postback button
 * on a Sandbox delivery, signing the genuine `cv1`/`c1` HMAC payload and entering
 * the canonical webhook ingestion + outbound postback queue.
 */
export async function simulateSandboxAccountTap(
  ctx: InstadmAuthorizedContext,
  rawConnectionId: string,
  rawDeliveryId: string
): Promise<{
  inboundEventId: string;
  jobId: string | null;
  correlationId: string;
  enqueued: boolean;
  deliveryId: string;
}> {
  if (ctx.mode !== "SANDBOX") {
    throw new RouteAccessError(
      403,
      "SANDBOX_ONLY",
      "Button tap simulation is only available in Sandbox mode."
    );
  }
  const deliveryId = assertUuid(rawDeliveryId);
  const { row } = await resolveActiveChannelSession(ctx, rawConnectionId);
  const adminDb = createAdminClient();

  const { data: delivery, error } = await adminDb
    .from("instadm_deliveries")
    .select("id, contact_id, contact_external_id, status, stage")
    .eq("id", deliveryId)
    .eq("workspace_id", ctx.workspaceId)
    .eq("connection_id", row.id)
    .maybeSingle();

  if (error || !delivery) {
    throw new RouteAccessError(404, "NOT_FOUND", "Sandbox delivery not found.");
  }
  if (delivery.status !== "AWAITING_RESPONSE") {
    throw new RouteAccessError(
      409,
      "DELIVERY_NOT_AWAITING_RESPONSE",
      `Delivery is currently ${delivery.status} and has no pending button tap.`
    );
  }

  let contactUsername = "sandbox_fan";
  if (delivery.contact_id) {
    const { data: contactRow } = await adminDb
      .from("instadm_contacts")
      .select("username")
      .eq("id", delivery.contact_id)
      .maybeSingle();
    if (contactRow?.username) {
      contactUsername = contactRow.username;
    }
  }

  const maxPayloadLen =
    row.channel_type === "tiktok"
      ? CONVERSA_CHANNEL_CAPABILITIES.TIKTOK.postbackPayloadLength
      : CONVERSA_CHANNEL_CAPABILITIES.INSTAGRAM.postbackPayloadLength;

  const signedPayload = createPostbackToken(delivery.id, maxPayloadLen);
  const built = buildSandboxWebhookEnvelope({
    accountExternalId: row.ig_user_id,
    kind: "postback",
    username: contactUsername,
    text: "Tap button",
    senderExternalIdOverride: delivery.contact_external_id,
    postbackPayload: signedPayload,
    postbackTitle: "Continue",
  });

  const ingested = await ingestSandboxSimulatedWebhook(
    {
      workspaceId: ctx.workspaceId,
      connectionId: row.id,
      externalAccountId: row.ig_user_id,
      rawPayload: built.payload,
    },
    adminDb
  );

  await adminDb.rpc("instadm_sandbox_record_message", {
    p_workspace_id: ctx.workspaceId,
    p_connection_id: row.id,
    p_direction: "inbound",
    p_kind: "postback",
    p_recipient_external_id: built.senderExternalId,
    p_recipient_username: contactUsername,
    p_conversation_id: built.conversationId,
    p_message_text: "Tapped interactive button",
    p_provider_message_id: built.externalEventId,
    p_metadata: {
      simulated: true,
      simulatedKind: "postback",
      deliveryId: delivery.id,
      inboundEventId: ingested.inboundEventId,
      correlationId: ingested.correlationId,
    },
  });

  return {
    inboundEventId: ingested.inboundEventId,
    jobId: ingested.jobId,
    correlationId: ingested.correlationId,
    enqueued: ingested.enqueued,
    deliveryId: delivery.id,
  };
}

/**
 * Concurrency-safe token refresh & key-rotation batch runner.
 * Atomically claims per-account refresh leases, enforces optimistic `token_version`
 * against revocation/reconnect races, re-encrypts keys when `INSTAGRAM_TOKEN_ENCRYPTION_KEY`
 * rotated, marks auth failures `expired`, and backs off transient failures.
 */
export async function refreshExpiringInstagramTokens(options?: {
  includeSandbox?: boolean;
  rotationOnly?: boolean;
  limit?: number;
  workerId?: string;
  liveProviderOverride?: ChannelProvider;
  sandboxProviderOverride?: ChannelProvider;
}): Promise<TokenRefreshBatchResult> {
  const adminDb = createAdminClient();
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const tenDaysIso = new Date(Date.now() + EXPIRING_SOON_MS).toISOString();
  const primaryKeyId = getPrimaryCredentialKeyId();
  const workerId =
    options?.workerId ||
    `token-refresh-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;

  const { data: claimData, error: claimError } = await adminDb.rpc(
    "instadm_claim_token_refresh_candidates",
    {
      p_worker_id: workerId,
      p_include_sandbox: Boolean(options?.includeSandbox),
      p_primary_key_id: primaryKeyId ?? undefined,
      p_expiring_before: tenDaysIso,
      p_limit: limit,
      p_lease_seconds: 120,
      p_rotation_only: Boolean(options?.rotationOnly),
    }
  );

  if (claimError) {
    throw new RouteAccessError(
      500,
      "QUERY_FAILED",
      "Failed to claim expiring Instagram token refresh candidates."
    );
  }

  const claimObj =
    claimData && typeof claimData === "object" && !Array.isArray(claimData)
      ? (claimData as Record<string, unknown>)
      : {};
  const candidates = Array.isArray(claimObj.claimed)
    ? (claimObj.claimed as Array<Record<string, unknown>>)
    : [];

  let refreshed = 0;
  let reencrypted = 0;
  let expired = 0;
  let conflicts = 0;
  let backedOff = 0;
  let failed = 0;

  const nodeEnv = getInstadmProviderEnv().nodeEnv;

  for (const claimed of candidates) {
    const connId = typeof claimed.id === "string" ? claimed.id : "";
    const claimedVersion =
      typeof claimed.token_version === "number" ? claimed.token_version : 0;
    const consecutiveFailures =
      typeof claimed.token_refresh_failures === "number"
        ? claimed.token_refresh_failures
        : 0;
    if (!connId) continue;

    try {
      const loaded = await fetchConnectionAndCredentials(connId);
      const result = await executeTokenRefreshCandidateCore(
        {
          id: loaded.row.id,
          workspaceId: loaded.row.workspace_id,
          providerMode: loaded.row.provider_mode,
          status: loaded.row.status,
          disconnectedAt: loaded.row.disconnected_at,
          hasCredentials: loaded.hasCredentials,
          credentialsCiphertext: loaded.credentialsCiphertext,
          legacyEncryptedBase64: loaded.legacyEncryptedBase64,
          tokenExpiresAt: loaded.row.token_expires_at,
          tokenVersion: claimedVersion || loaded.row.token_version,
          grantedScopes: loaded.row.granted_scopes,
          consecutiveFailures,
        },
        {
          nodeEnv,
          rotationOnly: options?.rotationOnly,
          decryptCredentials: decryptInstagramCredentials,
          encryptCredentials: encryptInstagramCredentials,
          getProvider: (mode) =>
            mode === "sandbox"
              ? options?.sandboxProviderOverride ??
                new SandboxInstagramProvider({ adminDb })
              : options?.liveProviderOverride ?? createLiveInstagramProvider(),
          rotateCredentials: async (params) => {
            const { data: rotateRes, error: rotateErr } = await adminDb.rpc(
              "instadm_rotate_instagram_credentials",
              {
                p_connection_id: params.connectionId,
                p_expected_token_version: params.expectedTokenVersion,
                p_credentials_ciphertext: params.ciphertext,
                p_key_id: params.keyId,
                p_key_version: params.keyVersion,
                p_token_expires_at: params.tokenExpiresAt ?? undefined,
                p_mark_refreshed: params.markRefreshed,
              }
            );
            if (rotateErr) {
              return { ok: false, code: rotateErr.code || "ROTATE_RPC_ERROR" };
            }
            const parsed =
              rotateRes && typeof rotateRes === "object" && !Array.isArray(rotateRes)
                ? (rotateRes as Record<string, unknown>)
                : null;
            return {
              ok: parsed?.ok === true,
              code: typeof parsed?.code === "string" ? parsed.code : null,
            };
          },
          recordFailure: async (params) => {
            const { data: failRes, error: failErr } = await adminDb.rpc(
              "instadm_record_token_refresh_failure",
              {
                p_connection_id: params.connectionId,
                p_expected_token_version: params.expectedTokenVersion,
                p_error_code: params.errorCode,
                p_error_category: params.errorCategory,
                p_error_message: params.errorMessage,
                p_is_auth_failure: params.isAuthFailure,
                p_retry_after_seconds: params.retryAfterSeconds ?? undefined,
              }
            );
            if (failErr) {
              return { ok: false, code: failErr.code || "RECORD_FAILURE_ERROR" };
            }
            const parsed =
              failRes && typeof failRes === "object" && !Array.isArray(failRes)
                ? (failRes as Record<string, unknown>)
                : null;
            return {
              ok: parsed?.ok === true,
              code: typeof parsed?.code === "string" ? parsed.code : null,
            };
          },
        }
      );

      switch (result.outcome) {
        case "rotated":
          if (result.refreshed) refreshed += 1;
          if (result.reencrypted) reencrypted += 1;
          break;
        case "expired":
          expired += 1;
          await notifyWorkspaceAdminsBestEffort(
            {
              workspaceId: loaded.row.workspace_id,
              kind: "reauth_required",
              connectionId: loaded.row.id,
              handle: loaded.row.ig_username,
              reason: "token_refresh_expired",
            },
            adminDb
          );
          break;
        case "backed_off":
          backedOff += 1;
          failed += 1;
          break;
        case "conflict":
          conflicts += 1;
          break;
        case "failed":
          failed += 1;
          break;
        case "skipped":
        default:
          // Release held claim cleanly without marking failure if not eligible
          await adminDb
            .from("instagram_connections")
            .update({
              token_refresh_lease_owner: null,
              token_refresh_lease_expires_at: null,
            })
            .eq("id", connId)
            .eq("token_refresh_lease_owner", workerId);
          break;
      }
    } catch {
      failed += 1;
    }
  }

  return {
    scanned: candidates.length,
    refreshed,
    reencrypted,
    expired,
    conflicts,
    backedOff,
    failed,
    timestamp: new Date().toISOString(),
  };
}

export async function handleMetaDeauthorizeSignedRequest(signedRequest: string): Promise<{
  ok: true;
  connectionsRevoked: number;
  canceledDeliveries: number;
  canceledJobs: number;
}> {
  const env = getInstadmProviderEnv();
  if (!env.instagramAppSecret) {
    throw new RouteAccessError(
      500,
      "PROVIDER_NOT_READY",
      "Instagram App Secret is not configured."
    );
  }
  const payload = parseMetaSignedRequest(signedRequest, env.instagramAppSecret);
  if (!payload || typeof payload.user_id !== "string" || !payload.user_id.trim()) {
    throw new RouteAccessError(400, "INVALID_SIGNED_REQUEST", "Invalid signed_request signature or payload.");
  }

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_process_meta_deauthorize", {
    p_external_user_id: payload.user_id.trim(),
  });
  if (error) {
    throw new RouteAccessError(500, "DEAUTHORIZE_FAILED", "Failed to process deauthorization.");
  }
  const parsed = data as Record<string, unknown> | null;
  return {
    ok: true,
    connectionsRevoked: Number(parsed?.connections_revoked || 0),
    canceledDeliveries: Number(parsed?.canceled_deliveries || 0),
    canceledJobs:
      Number(parsed?.canceled_outbound_jobs || 0) +
      Number(parsed?.canceled_inbound_jobs || 0),
  };
}

export async function handleMetaDataDeletionSignedRequest(
  signedRequest: string,
  requestOrigin: string
): Promise<{
  url: string;
  confirmation_code: string;
  connectionsRevoked: number;
  duplicate: boolean;
}> {
  const env = getInstadmProviderEnv();
  if (!env.instagramAppSecret) {
    throw new RouteAccessError(
      500,
      "PROVIDER_NOT_READY",
      "Instagram App Secret is not configured."
    );
  }
  const payload = parseMetaSignedRequest(signedRequest, env.instagramAppSecret);
  if (!payload || typeof payload.user_id !== "string" || !payload.user_id.trim()) {
    throw new RouteAccessError(400, "INVALID_SIGNED_REQUEST", "Invalid signed_request signature or payload.");
  }

  const externalUserId = payload.user_id.trim();
  const confirmationCode = generateDeletionConfirmationCode();
  const externalUserHash = hashExternalAccountId(externalUserId);

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_process_meta_data_deletion", {
    p_confirmation_code: confirmationCode,
    p_external_user_id: externalUserId,
    p_external_user_id_hash: externalUserHash,
  });
  if (error) {
    throw new RouteAccessError(500, "DELETION_CALLBACK_FAILED", "Failed to process deletion request.");
  }

  const origin = publicSiteOrigin(requestOrigin);
  const parsed = data as Record<string, unknown> | null;
  const resolvedCode =
    typeof parsed?.confirmation_code === "string" && parsed.confirmation_code
      ? parsed.confirmation_code
      : confirmationCode;
  return {
    url: `${origin}/privacy/data-deletion?code=${encodeURIComponent(resolvedCode)}`,
    confirmation_code: resolvedCode,
    connectionsRevoked: Number(parsed?.connections_revoked || 0),
    duplicate: parsed?.duplicate === true,
  };
}
