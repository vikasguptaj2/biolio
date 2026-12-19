import "server-only";
import type { Json } from "@/src/types/database.types";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import type {
  BufferChannelDto,
  BufferOrganizationDto,
  BufferPostDto,
  BufferStatusDto,
} from "@/lib/instadm/automation-schemas";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  loadChannelSessionByConnectionId,
  markConnectionNeedsReauth,
} from "@/lib/server/instadm/accounts/service";
import {
  BufferError,
  BufferGraphqlClient,
  type BufferChannel,
  type BufferOrganization,
  type BufferPost,
} from "@/lib/server/instadm/buffer/client";
import { instagramShortcode } from "@/lib/server/instadm/buffer/permalink";
import { bindAutomationScope } from "@/lib/server/instadm/engine/scope-resolver";
import { ProviderError } from "@/lib/server/instadm/providers/errors";
import { resolveInstagramProviderForConnectionMode } from "@/lib/server/instadm/providers/registry";
import type {
  ChannelProvider,
  InstadmProviderMode,
} from "@/lib/server/instadm/providers/types";
import {
  decryptCredentialEnvelope,
  encryptCredentialEnvelope,
  getPrimaryCredentialKeyId,
} from "@/lib/server/instadm/security/credentials";
import { createAdminClient } from "@/lib/supabase/admin";

const BUFFER_CACHE_TTL_SECONDS = 120;

export type BufferPostView = "scheduled" | "sent";

interface LoadedBufferCredentials {
  workspaceId: string;
  organizationId: string | null;
  organizationName: string | null;
  apiKey: string;
  lastSyncedAt: string | null;
  lastError: string | null;
}

function mapBufferErrorToRouteError(error: unknown): never {
  if (error instanceof RouteAccessError) {
    throw error;
  }
  if (error instanceof BufferError) {
    if (error.kind === "unauthorized") {
      throw new RouteAccessError(
        422,
        "BUFFER_INVALID_KEY",
        "Buffer rejected the API key. Check that the key is valid and active."
      );
    }
    if (error.kind === "rate_limited") {
      throw new RouteAccessError(
        429,
        "BUFFER_RATE_LIMITED",
        "Buffer rate limit reached. Try again in a few minutes."
      );
    }
    throw new RouteAccessError(
      502,
      "PROVIDER_ERROR",
      error.message || "Buffer service is temporarily unavailable."
    );
  }
  throw error;
}

async function runBufferCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    mapBufferErrorToRouteError(err);
  }
}

function parseConnectBufferInput(rawBody: unknown): { apiKey: string } {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid request body.", {
      root: ["invalid_object"],
    });
  }
  const apiKey =
    typeof (rawBody as Record<string, unknown>).apiKey === "string"
      ? (rawBody as Record<string, unknown>).apiKey as string
      : "";
  const trimmed = apiKey.trim();
  if (trimmed.length < 10) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", "Buffer API key is too short.", {
      apiKey: ["too_short"],
    });
  }
  if (trimmed.length > 512) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", "Buffer API key is too long.", {
      apiKey: ["too_long"],
    });
  }
  return { apiKey: trimmed };
}

function parseSelectOrganizationInput(rawBody: unknown): {
  organizationId: string;
} {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid request body.", {
      root: ["invalid_object"],
    });
  }
  const orgId =
    typeof (rawBody as Record<string, unknown>).organizationId === "string"
      ? ((rawBody as Record<string, unknown>).organizationId as string).trim()
      : "";
  if (!orgId || orgId.length > 64) {
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Valid Buffer organizationId is required.",
      { organizationId: ["required"] }
    );
  }
  return { organizationId: orgId };
}

async function loadBufferCredentials(
  workspaceId: string
): Promise<LoadedBufferCredentials> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_buffer_credentials", {
    p_workspace_id: workspaceId,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new RouteAccessError(
      500,
      "BUFFER_CREDENTIAL_LOAD_FAILED",
      "Could not load Buffer integration."
    );
  }

  const obj = data as Record<string, unknown>;
  if (
    obj.found !== true ||
    !obj.integration ||
    typeof obj.integration !== "object" ||
    typeof obj.encrypted_api_key !== "string"
  ) {
    throw new RouteAccessError(
      422,
      "BUFFER_NOT_CONNECTED",
      "Connect Buffer with an API key first."
    );
  }

  const decrypted = decryptCredentialEnvelope(obj.encrypted_api_key);
  const integ = obj.integration as Record<string, unknown>;
  return {
    workspaceId,
    organizationId:
      typeof integ.organization_id === "string" ? integ.organization_id : null,
    organizationName:
      typeof integ.organization_name === "string"
        ? integ.organization_name
        : null,
    apiKey: decrypted.plaintext,
    lastSyncedAt:
      typeof integ.last_synced_at === "string" ? integ.last_synced_at : null,
    lastError: typeof integ.last_error === "string" ? integ.last_error : null,
  };
}

async function loadWithPgCache<T>(
  workspaceId: string,
  cacheKey: string,
  loader: () => Promise<T>
): Promise<T> {
  const adminDb = createAdminClient();
  const { data: cacheHit } = await adminDb.rpc("instadm_get_buffer_cache", {
    p_workspace_id: workspaceId,
    p_cache_key: cacheKey,
  });

  if (
    cacheHit &&
    typeof cacheHit === "object" &&
    !Array.isArray(cacheHit) &&
    (cacheHit as Record<string, unknown>).hit === true
  ) {
    return (cacheHit as Record<string, unknown>).payload as T;
  }

  const value = await runBufferCall(loader);
  await adminDb.rpc("instadm_set_buffer_cache", {
    p_workspace_id: workspaceId,
    p_cache_key: cacheKey,
    p_payload: value as unknown as Json,
    p_ttl_seconds: BUFFER_CACHE_TTL_SECONDS,
  });
  return value;
}

export async function getBufferStatus(
  ctx: InstadmAuthorizedContext
): Promise<BufferStatusDto> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb
    .from("instadm_buffer_integrations")
    .select("organization_id, organization_name, last_synced_at, last_error")
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (error) {
    throw new RouteAccessError(
      500,
      "BUFFER_STATUS_FAILED",
      "Could not check Buffer integration status."
    );
  }

  if (!data) {
    return {
      connected: false,
      organizationId: null,
      organizationName: null,
      lastSyncedAt: null,
      lastError: null,
    };
  }

  return {
    connected: true,
    organizationId: data.organization_id ?? null,
    organizationName: data.organization_name ?? null,
    lastSyncedAt: data.last_synced_at ?? null,
    lastError: data.last_error ?? null,
  };
}

export async function connectBuffer(
  ctx: InstadmAuthorizedContext,
  rawBody: unknown,
  client: BufferGraphqlClient = new BufferGraphqlClient()
): Promise<BufferStatusDto> {
  const { apiKey } = parseConnectBufferInput(rawBody);
  const orgs = await runBufferCall(() => client.organizations(apiKey));
  const onlyOrg = orgs.length === 1 ? orgs[0] : undefined;

  const encrypted = encryptCredentialEnvelope(apiKey);
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_upsert_buffer_connection", {
    p_workspace_id: ctx.workspaceId,
    p_actor_user_id: ctx.userId,
    p_encrypted_api_key: encrypted.ciphertext,
    p_key_version: encrypted.keyVersion,
    p_organization_id: onlyOrg?.id ?? undefined,
    p_organization_name: onlyOrg?.name ?? undefined,
  });

  if (error || !data || typeof data !== "object" || (data as Record<string, unknown>).ok !== true) {
    throw new RouteAccessError(
      500,
      "BUFFER_CONNECT_FAILED",
      "Could not store Buffer integration credentials."
    );
  }

  return getBufferStatus(ctx);
}

export async function disconnectBuffer(
  ctx: InstadmAuthorizedContext
): Promise<{ ok: true; disconnected: boolean }> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc(
    "instadm_disconnect_buffer_connection",
    {
      p_workspace_id: ctx.workspaceId,
      p_actor_user_id: ctx.userId,
    }
  );

  if (error || !data || typeof data !== "object") {
    throw new RouteAccessError(
      500,
      "BUFFER_DISCONNECT_FAILED",
      "Could not disconnect Buffer integration."
    );
  }

  return {
    ok: true,
    disconnected: (data as Record<string, unknown>).disconnected === true,
  };
}

export async function listBufferOrganizations(
  ctx: InstadmAuthorizedContext,
  client: BufferGraphqlClient = new BufferGraphqlClient()
): Promise<BufferOrganizationDto[]> {
  const creds = await loadBufferCredentials(ctx.workspaceId);
  const orgs = await loadWithPgCache<BufferOrganization[]>(
    ctx.workspaceId,
    "organizations",
    () => client.organizations(creds.apiKey)
  );
  return orgs.map((org) => ({ id: org.id, name: org.name }));
}

export async function selectBufferOrganization(
  ctx: InstadmAuthorizedContext,
  rawBody: unknown,
  client: BufferGraphqlClient = new BufferGraphqlClient()
): Promise<BufferStatusDto> {
  const { organizationId } = parseSelectOrganizationInput(rawBody);
  const orgs = await listBufferOrganizations(ctx, client);
  const matched = orgs.find((o) => o.id === organizationId);
  if (!matched) {
    throw new RouteAccessError(404, "NOT_FOUND", "Buffer organization not found.");
  }

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_update_buffer_selection", {
    p_workspace_id: ctx.workspaceId,
    p_organization_id: matched.id,
    p_organization_name: matched.name,
  });

  if (error || !data || typeof data !== "object" || (data as Record<string, unknown>).ok !== true) {
    throw new RouteAccessError(
      500,
      "BUFFER_ORG_UPDATE_FAILED",
      "Could not select Buffer organization."
    );
  }

  return getBufferStatus(ctx);
}

export async function listBufferChannels(
  ctx: InstadmAuthorizedContext,
  client: BufferGraphqlClient = new BufferGraphqlClient()
): Promise<BufferChannelDto[]> {
  const creds = await loadBufferCredentials(ctx.workspaceId);
  if (!creds.organizationId) {
    throw new RouteAccessError(
      422,
      "BUFFER_ORG_REQUIRED",
      "Select a Buffer organization first."
    );
  }

  const targetMode = operatingModeToProviderModeStrict(ctx.mode);
  const adminDb = createAdminClient();

  const [remoteChannels, localRes] = await Promise.all([
    loadWithPgCache<BufferChannel[]>(ctx.workspaceId, "channels", () =>
      client.channels(creds.apiKey, creds.organizationId!)
    ),
    targetMode
      ? adminDb
          .from("instagram_connections")
          .select("id, ig_username")
          .eq("workspace_id", ctx.workspaceId)
          .eq("provider_mode", targetMode)
          .is("disconnected_at", null)
          .neq("status", "not_connected")
      : Promise.resolve({ data: [], error: null }),
  ]);

  const localConnections = localRes.data || [];

  return remoteChannels
    .filter((ch) => ch.service === "instagram" && !ch.isDisconnected)
    .map((ch) => {
      const normalizedHandle = ch.name.replace(/^@+/, "").toLowerCase();
      const linked = localConnections.find(
        (c) => (c.ig_username || "").replace(/^@+/, "").toLowerCase() === normalizedHandle
      );
      return {
        id: ch.id,
        name: ch.displayName ?? ch.name,
        service: ch.service,
        avatar: ch.avatar ?? null,
        linkedChannelId: linked?.id ?? null,
      };
    });
}

export async function listBufferPosts(
  ctx: InstadmAuthorizedContext,
  view: BufferPostView,
  client: BufferGraphqlClient = new BufferGraphqlClient()
): Promise<BufferPostDto[]> {
  const creds = await loadBufferCredentials(ctx.workspaceId);
  if (!creds.organizationId) {
    throw new RouteAccessError(
      422,
      "BUFFER_ORG_REQUIRED",
      "Select a Buffer organization first."
    );
  }

  const igChannels = await listBufferChannels(ctx, client);
  const channelIds = igChannels.map((c) => c.id);
  const posts =
    channelIds.length === 0
      ? []
      : await loadWithPgCache<BufferPost[]>(
          ctx.workspaceId,
          `posts:${view}`,
          () =>
            client.posts(creds.apiKey, creds.organizationId!, {
              status: view === "scheduled" ? ["scheduled", "sending"] : ["sent"],
              channelIds,
            })
        );

  const postIds = posts.map((p) => p.id);
  const adminDb = createAdminClient();
  const targetMode = operatingModeToProviderModeStrict(ctx.mode);

  const [armedRes] = await Promise.all([
    postIds.length > 0 && targetMode
      ? adminDb
          .from("automation_rules")
          .select("id, buffer_post_id, instagram_connection_id")
          .eq("workspace_id", ctx.workspaceId)
          .in("buffer_post_id", postIds)
      : Promise.resolve({ data: [], error: null }),
    adminDb.rpc("instadm_record_buffer_sync_status", {
      p_workspace_id: ctx.workspaceId,
      p_last_synced_at: new Date().toISOString(),
      p_clear_error: true,
    }),
  ]);

  let modeConnIds: Set<string> | null = null;
  if (targetMode && (armedRes.data || []).length > 0) {
    const { data: modeConns } = await adminDb
      .from("instagram_connections")
      .select("id")
      .eq("workspace_id", ctx.workspaceId)
      .eq("provider_mode", targetMode);
    modeConnIds = new Set((modeConns || []).map((c) => c.id));
  }

  const armedRules = (armedRes.data || []).filter((r) =>
    modeConnIds ? modeConnIds.has(r.instagram_connection_id) : false
  );

  return posts.map((post) => ({
    id: post.id,
    channelId: post.channelId,
    text: post.text || "",
    status: post.status,
    dueAt: post.dueAt ?? null,
    sentAt: post.sentAt ?? null,
    externalLink: post.externalLink ?? null,
    thumbnailUrl: post.assets?.find((a) => a.thumbnail)?.thumbnail ?? null,
    automationIds: armedRules
      .filter((r) => r.buffer_post_id === post.id)
      .map((r) => r.id),
  }));
}

/**
 * Resolves `BUFFER_POST` automations whose scheduled Buffer post has transitioned to
 * `sent` with an Instagram permalink, matching shortcode against channel media.
 */
export async function resolveArmedBufferAutomations(options?: {
  allowedModes?: InstadmProviderMode[];
  limit?: number;
  client?: BufferGraphqlClient;
  providerFactory?: (mode: InstadmProviderMode) => ChannelProvider;
}): Promise<{
  checkedRules: number;
  boundCount: number;
  rateLimited: boolean;
  errors: number;
}> {
  const allowedModes = options?.allowedModes ?? ["sandbox"];
  if (allowedModes.length === 0) {
    return { checkedRules: 0, boundCount: 0, rateLimited: false, errors: 0 };
  }

  const adminDb = createAdminClient();
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const client = options?.client ?? new BufferGraphqlClient();

  const { data: waiting, error } = await adminDb
    .from("automation_rules")
    .select("id, workspace_id, instagram_connection_id, buffer_post_id")
    .eq("status", "ACTIVE")
    .eq("post_scope", "BUFFER_POST")
    .is("scope_resolved_at", null)
    .not("buffer_post_id", "is", null)
    .limit(limit);

  if (error) {
    throw new Error(`BUFFER_ARMED_QUERY_FAILED: ${error.message}`);
  }

  const rules = waiting || [];
  let boundCount = 0;
  let errors = 0;
  let rateLimited = false;
  const credsCache = new Map<string, LoadedBufferCredentials | null>();

  for (const rule of rules) {
    if (!rule.buffer_post_id) continue;

    try {
      const loaded = await loadChannelSessionByConnectionId(
        rule.instagram_connection_id,
        {
          expectedWorkspaceId: rule.workspace_id,
          requireConnected: true,
          requireUnpaused: true,
        }
      );

      if (!allowedModes.includes(loaded.providerMode)) {
        continue;
      }

      let creds = credsCache.get(rule.workspace_id);
      if (creds === undefined) {
        try {
          creds = await loadBufferCredentials(rule.workspace_id);
        } catch {
          creds = null;
        }
        credsCache.set(rule.workspace_id, creds);
      }
      if (!creds) continue;

      const post = await client.post(creds.apiKey, rule.buffer_post_id);
      const shortcode =
        post?.status === "sent" ? instagramShortcode(post.externalLink) : null;
      if (!post || !shortcode) continue;

      const provider = options?.providerFactory
        ? options.providerFactory(loaded.providerMode)
        : resolveInstagramProviderForConnectionMode(loaded.providerMode);

      const mediaItems = await provider.listMedia(loaded.session, 25);
      const matched = mediaItems.find(
        (m) => instagramShortcode(m.permalink) === shortcode
      );
      if (!matched) continue;

      const bound = await bindAutomationScope({
        ruleId: rule.id,
        workspaceId: rule.workspace_id,
        mediaId: matched.id,
      });
      if (bound.bound) {
        boundCount += 1;
      }
    } catch (err) {
      errors += 1;
      if (err instanceof BufferError) {
        await adminDb.rpc("instadm_record_buffer_sync_status", {
          p_workspace_id: rule.workspace_id,
          p_last_error: err.kind,
          p_clear_error: false,
        });
        if (err.kind === "rate_limited") {
          rateLimited = true;
          break;
        }
      } else if (err instanceof ProviderError && err.kind === "auth") {
        await markConnectionNeedsReauth({
          workspaceId: rule.workspace_id,
          connectionId: rule.instagram_connection_id,
          errorCode: err.code,
          errorMessage: err.message,
        });
      }
    }
  }

  return {
    checkedRules: rules.length,
    boundCount,
    rateLimited,
    errors,
  };
}

/**
 * Incrementally re-encrypts Buffer integration credentials stored under old key IDs
 * without touching external Buffer GraphQL endpoints or exposing plaintext secrets.
 */
export async function rotateBufferEncryptionKeys(options?: {
  limit?: number;
}): Promise<{
  scanned: number;
  reencrypted: number;
  conflicts: number;
  failed: number;
}> {
  const primaryKeyId = getPrimaryCredentialKeyId();
  if (!primaryKeyId) {
    return { scanned: 0, reencrypted: 0, conflicts: 0, failed: 0 };
  }

  const adminDb = createAdminClient();
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 100);
  const { data, error } = await adminDb.rpc("instadm_list_and_claim_buffer_rotation", {
    p_primary_key_id: primaryKeyId,
    p_limit: limit,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new RouteAccessError(
      500,
      "BUFFER_ROTATION_QUERY_FAILED",
      "Could not scan Buffer credentials for key rotation."
    );
  }

  const items = Array.isArray((data as Record<string, unknown>).items)
    ? ((data as Record<string, unknown>).items as Array<Record<string, unknown>>)
    : [];

  let reencrypted = 0;
  let conflicts = 0;
  let failed = 0;

  for (const item of items) {
    const workspaceId = typeof item.workspace_id === "string" ? item.workspace_id : "";
    const cipher = typeof item.encrypted_api_key === "string" ? item.encrypted_api_key : "";
    if (!workspaceId || !cipher) {
      failed += 1;
      continue;
    }

    try {
      const unwrapped = decryptCredentialEnvelope(cipher);
      const next = encryptCredentialEnvelope(unwrapped.plaintext);
      const { data: rotRes, error: rotErr } = await adminDb.rpc(
        "instadm_rotate_buffer_credential",
        {
          p_workspace_id: workspaceId,
          p_expected_ciphertext: cipher,
          p_new_ciphertext: next.ciphertext,
          p_new_key_id: next.keyId,
          p_new_key_version: next.keyVersion,
        }
      );
      if (rotErr) {
        failed += 1;
        continue;
      }
      const rotObj =
        rotRes && typeof rotRes === "object" && !Array.isArray(rotRes)
          ? (rotRes as Record<string, unknown>)
          : null;
      if (rotObj?.ok === true) {
        reencrypted += 1;
      } else if (rotObj?.code === "VERSION_CONFLICT") {
        conflicts += 1;
      } else {
        failed += 1;
      }
    } catch {
      failed += 1;
    }
  }

  return {
    scanned: items.length,
    reencrypted,
    conflicts,
    failed,
  };
}
