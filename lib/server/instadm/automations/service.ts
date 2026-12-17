import "server-only";
import type { Database, Json } from "@/src/types/database.types";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import type {
  AutomationDto,
  AutomationRuleVersionDto,
  AutomationStatsDto,
  AutomationStatusDto,
  ProviderModeFilter,
  TrackedLinkDto,
} from "@/lib/instadm/automation-schemas";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  EMPTY_AUTOMATION_STATS,
  normalizeStatsRpcResult,
  parseAutomationRowToDto,
  parseRuleVersionRowToDto,
  validateChannelCompatibilityForAutomation,
  type AutomationRuleRowLike,
} from "@/lib/server/instadm/automations/core";
import {
  generateTrackedLinkSlug,
} from "@/lib/server/instadm/engine/postback-token";
import {
  buildDesiredTrackedLinksPayload,
  listTrackedLinksForAutomation,
} from "@/lib/server/instadm/links/tracked-links";
import { mapTrackedLinkRowToDto } from "@/lib/server/instadm/links/tracked-links-core";
import { assertConnectionMatchesOperatingMode } from "@/lib/server/instadm/providers/registry";
import {
  CONVERSA_CHANNEL_CAPABILITIES,
  ConversaChannelType,
  validateCreateAutomationInput,
  validateSetAutomationStatusInput,
  validateUpdateAutomationInput,
  type ValidatedAutomationPayload,
} from "@/lib/server/instagram/conversa-core";
import { createAdminClient } from "@/lib/supabase/admin";

type AutomationRuleRow = Database["public"]["Tables"]["automation_rules"]["Row"];

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(raw: string, code = "NOT_FOUND"): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!UUID_RE.test(trimmed)) {
    throw new RouteAccessError(code === "NOT_FOUND" ? 404 : 400, code, "Invalid identifier.");
  }
  return trimmed;
}

function throwFromSaveRpcResult(res: unknown): Record<string, unknown> {
  if (!res || typeof res !== "object" || Array.isArray(res)) {
    throw new RouteAccessError(500, "AUTOMATION_RPC_FAILED", "Unexpected automation database response.");
  }
  const obj = res as Record<string, unknown>;
  if (obj.ok !== true) {
    const status = typeof obj.status === "number" ? obj.status : 400;
    const code = typeof obj.code === "string" ? obj.code : "AUTOMATION_SAVE_FAILED";
    const message =
      typeof obj.message === "string" ? obj.message : "Could not save automation rule.";
    throw new RouteAccessError(status, code, message);
  }
  return obj;
}

async function fetchStatsMap(
  workspaceId: string,
  ruleIds: string[]
): Promise<Map<string, AutomationStatsDto>> {
  if (ruleIds.length === 0) return new Map();
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_get_rule_stats", {
    p_workspace_id: workspaceId,
    p_rule_ids: ruleIds,
  });
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    return new Map();
  }
  return normalizeStatsRpcResult((data as Record<string, unknown>).stats);
}

async function loadWorkspaceConnectionOrFail(params: {
  ctx: InstadmAuthorizedContext;
  channelId: string;
  triggerType: "COMMENT" | "MESSAGE";
}) {
  const connectionId = assertUuid(params.channelId, "VALIDATION_FAILED");
  const adminDb = createAdminClient();
  const { data: conn, error } = await adminDb
    .from("instagram_connections")
    .select("id, workspace_id, channel_type, provider_mode, status, disconnected_at")
    .eq("id", connectionId)
    .eq("workspace_id", params.ctx.workspaceId)
    .maybeSingle();

  if (error) {
    throw new RouteAccessError(500, "CHANNEL_LOOKUP_FAILED", "Could not verify selected channel.");
  }

  const channelTypeKey =
    conn?.channel_type === "tiktok"
      ? ConversaChannelType.TIKTOK
      : ConversaChannelType.INSTAGRAM;
  const commentSupported =
    CONVERSA_CHANNEL_CAPABILITIES[channelTypeKey].commentTriggers;

  const check = validateChannelCompatibilityForAutomation({
    channel: conn,
    expectedWorkspaceId: params.ctx.workspaceId,
    triggerType: params.triggerType,
    commentTriggersSupported: commentSupported,
  });

  if (!check.ok) {
    throw new RouteAccessError(
      check.status,
      check.code,
      check.message,
      check.fields
    );
  }

  assertConnectionMatchesOperatingMode(params.ctx.mode, conn!.provider_mode);
  return conn!;
}

async function findRuleAndVerifyMode(
  ctx: InstadmAuthorizedContext,
  rawRuleId: string
): Promise<{
  rule: AutomationRuleRow;
  providerMode: string;
}> {
  const ruleId = assertUuid(rawRuleId);
  const adminDb = createAdminClient();
  const { data: rule, error } = await adminDb
    .from("automation_rules")
    .select("*")
    .eq("id", ruleId)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_LOOKUP_FAILED", "Could not load automation.");
  }
  if (!rule) {
    throw new RouteAccessError(404, "NOT_FOUND", "Automation not found.");
  }

  const { data: conn, error: connErr } = await adminDb
    .from("instagram_connections")
    .select("provider_mode")
    .eq("id", rule.instagram_connection_id)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (connErr || !conn) {
    throw new RouteAccessError(404, "NOT_FOUND", "Automation connection not found.");
  }

  assertConnectionMatchesOperatingMode(ctx.mode, conn.provider_mode);
  return { rule, providerMode: conn.provider_mode };
}

function normalizeValidatedColumns(validated: ValidatedAutomationPayload) {
  const isComment = validated.triggerType === "COMMENT";
  const postScope = isComment ? validated.postScope : "ANY";
  const uniqueMedia =
    postScope === "SPECIFIC" ? [...new Set(validated.mediaIds)] : [];
  const uniqueKeywords =
    validated.matchMode === "KEYWORDS" ? [...new Set(validated.keywords)] : [];
  return {
    postScope,
    mediaIds: uniqueMedia,
    bufferPostId:
      postScope === "BUFFER_POST" ? (validated.bufferPostId ?? null) : null,
    keywords: uniqueKeywords,
  };
}

export async function listAutomations(
  ctx: InstadmAuthorizedContext,
  options?: {
    status?: AutomationStatusDto | null;
    channelId?: string | null;
    providerMode?: ProviderModeFilter | null;
  }
): Promise<AutomationDto[]> {
  const targetMode =
    options?.providerMode ?? operatingModeToProviderModeStrict(ctx.mode);
  if (!targetMode) {
    return [];
  }

  if (options?.providerMode) {
    assertConnectionMatchesOperatingMode(ctx.mode, options.providerMode);
  }

  const adminDb = createAdminClient();
  const { data: matchingConns, error: connErr } = await adminDb
    .from("instagram_connections")
    .select("id")
    .eq("workspace_id", ctx.workspaceId)
    .eq("provider_mode", targetMode);

  if (connErr) {
    throw new RouteAccessError(500, "CHANNEL_LOOKUP_FAILED", "Could not list workspace channels.");
  }

  const connIds = (matchingConns || []).map((c) => c.id);
  if (options?.channelId) {
    const requestedChannel = assertUuid(options.channelId, "VALIDATION_FAILED");
    if (!connIds.includes(requestedChannel)) {
      return [];
    }
  }
  if (connIds.length === 0) {
    return [];
  }

  let query = adminDb
    .from("automation_rules")
    .select("*")
    .eq("workspace_id", ctx.workspaceId)
    .in(
      "instagram_connection_id",
      options?.channelId ? [assertUuid(options.channelId, "VALIDATION_FAILED")] : connIds
    )
    .order("created_at", { ascending: false });

  if (options?.status) {
    query = query.eq("status", options.status);
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_LIST_FAILED", "Could not load automations.");
  }

  const list = rows || [];
  const statsMap = await fetchStatsMap(
    ctx.workspaceId,
    list.map((r) => r.id)
  );

  return list.map((row) =>
    parseAutomationRowToDto(row as AutomationRuleRowLike, {
      stats: statsMap.get(row.id) ?? EMPTY_AUTOMATION_STATS,
    })
  );
}

export async function getAutomation(
  ctx: InstadmAuthorizedContext,
  rawRuleId: string,
  options?: {
    includeTrackedLinks?: boolean;
    includeVersions?: boolean;
  }
): Promise<{
  automation: AutomationDto;
  trackedLinks: TrackedLinkDto[];
  versions?: AutomationRuleVersionDto[];
}> {
  const { rule } = await findRuleAndVerifyMode(ctx, rawRuleId);
  const [statsMap, trackedLinks] = await Promise.all([
    fetchStatsMap(ctx.workspaceId, [rule.id]),
    options?.includeTrackedLinks === false
      ? Promise.resolve<TrackedLinkDto[]>([])
      : listTrackedLinksForAutomation(ctx.workspaceId, rule.id),
  ]);

  let versions: AutomationRuleVersionDto[] | undefined;
  if (options?.includeVersions) {
    const adminDb = createAdminClient();
    const { data: versionRows, error: verErr } = await adminDb
      .from("instadm_rule_versions")
      .select(
        "id, version_number, trigger_type, post_scope, match_mode, keywords, whole_word, once_per_contact, response_config, created_at"
      )
      .eq("workspace_id", ctx.workspaceId)
      .eq("rule_id", rule.id)
      .order("version_number", { ascending: false })
      .limit(20);

    if (verErr) {
      throw new RouteAccessError(500, "VERSIONS_QUERY_FAILED", "Could not load rule versions.");
    }
    versions = (versionRows || []).map((v) => parseRuleVersionRowToDto(v));
  }

  const automation = parseAutomationRowToDto(rule as AutomationRuleRowLike, {
    stats: statsMap.get(rule.id) ?? EMPTY_AUTOMATION_STATS,
    trackedLinks,
  });

  return {
    automation,
    trackedLinks,
    ...(versions ? { versions } : {}),
  };
}

export async function createAutomation(
  ctx: InstadmAuthorizedContext,
  rawBody: unknown
): Promise<AutomationDto> {
  const validation = validateCreateAutomationInput(rawBody);
  if (!validation.ok) {
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Automation configuration validation failed.",
      validation.fields
    );
  }

  const payload = validation.data;
  const conn = await loadWorkspaceConnectionOrFail({
    ctx,
    channelId: payload.channelId,
    triggerType: payload.triggerType,
  });

  const normalized = normalizeValidatedColumns(payload);
  const trackedLinksPayload = buildDesiredTrackedLinksPayload(
    payload.response.message.buttons
  );

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_save_automation_rule", {
    p_workspace_id: ctx.workspaceId,
    p_actor_user_id: ctx.userId,
    p_rule_id: undefined,
    p_connection_id: conn.id,
    p_name: payload.name,
    p_status: payload.status ?? "DRAFT",
    p_trigger_type: payload.triggerType,
    p_post_scope: normalized.postScope,
    p_media_ids: normalized.mediaIds,
    p_buffer_post_id: normalized.bufferPostId ?? undefined,
    p_match_mode: payload.matchMode,
    p_keywords: normalized.keywords,
    p_whole_word: payload.wholeWord,
    p_once_per_contact: payload.oncePerContact,
    p_response_config: payload.response as unknown as Json,
    p_tracked_links: trackedLinksPayload,
    p_priority: 100,
  });

  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_CREATE_FAILED", "Could not create automation.");
  }

  const saved = throwFromSaveRpcResult(data);
  const linksRaw = Array.isArray(saved.tracked_links) ? saved.tracked_links : [];
  const trackedLinks = linksRaw.map((l) =>
    mapTrackedLinkRowToDto(l as Parameters<typeof mapTrackedLinkRowToDto>[0])
  );

  return parseAutomationRowToDto(saved.rule as AutomationRuleRowLike, {
    stats: { ...EMPTY_AUTOMATION_STATS },
    trackedLinks,
  });
}

export async function updateAutomation(
  ctx: InstadmAuthorizedContext,
  rawRuleId: string,
  rawBody: unknown
): Promise<AutomationDto> {
  const { rule: current } = await findRuleAndVerifyMode(ctx, rawRuleId);

  const validation = validateUpdateAutomationInput(rawBody);
  if (!validation.ok) {
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Automation configuration validation failed.",
      validation.fields
    );
  }

  const payload = validation.data;
  const conn = await loadWorkspaceConnectionOrFail({
    ctx,
    channelId: payload.channelId,
    triggerType: payload.triggerType,
  });

  const normalized = normalizeValidatedColumns(payload);
  const trackedLinksPayload = buildDesiredTrackedLinksPayload(
    payload.response.message.buttons
  );

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_save_automation_rule", {
    p_workspace_id: ctx.workspaceId,
    p_actor_user_id: ctx.userId,
    p_rule_id: current.id,
    p_connection_id: conn.id,
    p_name: payload.name,
    p_status: current.status,
    p_trigger_type: payload.triggerType,
    p_post_scope: normalized.postScope,
    p_media_ids: normalized.mediaIds,
    p_buffer_post_id: normalized.bufferPostId ?? undefined,
    p_match_mode: payload.matchMode,
    p_keywords: normalized.keywords,
    p_whole_word: payload.wholeWord,
    p_once_per_contact: payload.oncePerContact,
    p_response_config: payload.response as unknown as Json,
    p_tracked_links: trackedLinksPayload,
    p_priority: current.priority ?? 100,
  });

  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_UPDATE_FAILED", "Could not update automation.");
  }

  const saved = throwFromSaveRpcResult(data);
  const updatedRule = saved.rule as AutomationRuleRowLike;
  const [statsMap, trackedLinks] = await Promise.all([
    fetchStatsMap(ctx.workspaceId, [updatedRule.id]),
    Promise.resolve(
      (Array.isArray(saved.tracked_links) ? saved.tracked_links : []).map((l) =>
        mapTrackedLinkRowToDto(l as Parameters<typeof mapTrackedLinkRowToDto>[0])
      )
    ),
  ]);

  return parseAutomationRowToDto(updatedRule, {
    stats: statsMap.get(updatedRule.id) ?? EMPTY_AUTOMATION_STATS,
    trackedLinks,
  });
}

export async function setAutomationStatus(
  ctx: InstadmAuthorizedContext,
  rawRuleId: string,
  rawBody: unknown
): Promise<AutomationDto> {
  const { rule: current } = await findRuleAndVerifyMode(ctx, rawRuleId);

  const validation = validateSetAutomationStatusInput(rawBody);
  if (!validation.ok) {
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Automation status must be ACTIVE or PAUSED.",
      validation.fields
    );
  }

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_set_automation_rule_status", {
    p_workspace_id: ctx.workspaceId,
    p_actor_user_id: ctx.userId,
    p_rule_id: current.id,
    p_status: validation.data.status,
  });

  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_STATUS_FAILED", "Could not update automation status.");
  }

  const saved = throwFromSaveRpcResult(data);
  const updatedRule = saved.rule as AutomationRuleRowLike;
  const [statsMap, trackedLinks] = await Promise.all([
    fetchStatsMap(ctx.workspaceId, [updatedRule.id]),
    listTrackedLinksForAutomation(ctx.workspaceId, updatedRule.id),
  ]);

  return parseAutomationRowToDto(updatedRule, {
    stats: statsMap.get(updatedRule.id) ?? EMPTY_AUTOMATION_STATS,
    trackedLinks,
  });
}

export async function duplicateAutomation(
  ctx: InstadmAuthorizedContext,
  rawRuleId: string
): Promise<AutomationDto> {
  const { rule: source } = await findRuleAndVerifyMode(ctx, rawRuleId);
  const existingLinks = await listTrackedLinksForAutomation(
    ctx.workspaceId,
    source.id
  );
  const newSlugs = Array.from({ length: existingLinks.length }, () =>
    generateTrackedLinkSlug()
  );

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_duplicate_automation_rule", {
    p_workspace_id: ctx.workspaceId,
    p_actor_user_id: ctx.userId,
    p_source_rule_id: source.id,
    p_new_slugs: newSlugs,
  });

  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_DUPLICATE_FAILED", "Could not duplicate automation.");
  }

  const saved = throwFromSaveRpcResult(data);
  const linksRaw = Array.isArray(saved.tracked_links) ? saved.tracked_links : [];
  const trackedLinks = linksRaw.map((l) =>
    mapTrackedLinkRowToDto(l as Parameters<typeof mapTrackedLinkRowToDto>[0])
  );

  return parseAutomationRowToDto(saved.rule as AutomationRuleRowLike, {
    stats: { ...EMPTY_AUTOMATION_STATS },
    trackedLinks,
  });
}

export async function deleteAutomation(
  ctx: InstadmAuthorizedContext,
  rawRuleId: string
): Promise<{ ok: true; deletedId: string }> {
  const { rule } = await findRuleAndVerifyMode(ctx, rawRuleId);
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_delete_automation_rule", {
    p_workspace_id: ctx.workspaceId,
    p_actor_user_id: ctx.userId,
    p_rule_id: rule.id,
  });

  if (error) {
    throw new RouteAccessError(500, "AUTOMATION_DELETE_FAILED", "Could not delete automation.");
  }

  const parsed = throwFromSaveRpcResult(data);
  return {
    ok: true,
    deletedId: String(parsed.deleted_id || rule.id),
  };
}
