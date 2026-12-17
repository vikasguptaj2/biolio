import "server-only";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import {
  clampPageLimit,
  decodeCursor,
  encodeCursor,
  mapDbDeliveryStatusToDisplay,
  normalizeDeliveryStatusFilter,
  type CursorPageDto,
  type DeliveryActionDto,
  type DeliveryDto,
  type ProviderModeFilter,
} from "@/lib/instadm/automation-schemas";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  buildDeliveryCursorFilter,
  parseDeliveryActionRowToDto,
  parseDeliveryRowToDto,
  resolveActivityDbStatusFilter,
  type DeliveryActionRowLike,
  type DeliveryRowLike,
} from "@/lib/server/instadm/activity/core";
import { assertConnectionMatchesOperatingMode } from "@/lib/server/instadm/providers/registry";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listWorkspaceActivity(
  ctx: InstadmAuthorizedContext,
  options?: {
    automationId?: string | null;
    channelId?: string | null;
    status?: string | null;
    cursor?: string | null;
    limit?: string | number | null;
    providerMode?: ProviderModeFilter | null;
  }
): Promise<CursorPageDto<DeliveryDto>> {
  const targetMode =
    options?.providerMode ?? operatingModeToProviderModeStrict(ctx.mode);
  if (!targetMode) {
    return { items: [], nextCursor: null, hasMore: false };
  }
  if (options?.providerMode) {
    assertConnectionMatchesOperatingMode(ctx.mode, options.providerMode);
  }

  let cursorPos = null;
  if (typeof options?.cursor === "string" && options.cursor.trim() !== "") {
    cursorPos = decodeCursor(options.cursor);
    if (!cursorPos || !UUID_RE.test(cursorPos.id)) {
      throw new RouteAccessError(400, "INVALID_CURSOR", "Invalid pagination cursor.");
    }
  }

  let filterAutomationId: string | null = null;
  if (options?.automationId) {
    const trimmed = options.automationId.trim();
    if (!UUID_RE.test(trimmed)) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid automationId filter.");
    }
    filterAutomationId = trimmed;
  }

  let filterChannelId: string | null = null;
  if (options?.channelId) {
    const trimmed = options.channelId.trim();
    if (!UUID_RE.test(trimmed)) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid channelId filter.");
    }
    filterChannelId = trimmed;
  }

  let normalizedStatus = null;
  if (typeof options?.status === "string" && options.status.trim() !== "") {
    normalizedStatus = normalizeDeliveryStatusFilter(options.status);
    if (!normalizedStatus) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid activity status filter.");
    }
  }

  const limit = clampPageLimit(options?.limit, 25, 50);
  const adminDb = createAdminClient();

  const { data: conns, error: connErr } = await adminDb
    .from("instagram_connections")
    .select("id, ig_username, provider_mode")
    .eq("workspace_id", ctx.workspaceId)
    .eq("provider_mode", targetMode);

  if (connErr) {
    throw new RouteAccessError(500, "CHANNEL_LOOKUP_FAILED", "Could not load workspace channels.");
  }

  const connMap = new Map<
    string,
    { username: string | null; providerMode: ProviderModeFilter }
  >();
  for (const c of conns || []) {
    connMap.set(c.id, {
      username: c.ig_username,
      providerMode: c.provider_mode === "live" ? "live" : "sandbox",
    });
  }

  const targetChannelIds = filterChannelId
    ? connMap.has(filterChannelId)
      ? [filterChannelId]
      : []
    : [...connMap.keys()];

  if (targetChannelIds.length === 0) {
    return { items: [], nextCursor: null, hasMore: false };
  }

  let query = adminDb
    .from("instadm_deliveries")
    .select(
      "id, workspace_id, connection_id, rule_id, contact_id, contact_external_id, trigger_kind, matched_keyword, trigger_text, status, stage, follow_prompts, last_error_code, last_error_message, public_reply_sent_at, public_reply_error, attempt_count, created_at, sent_at, failed_at"
    )
    .eq("workspace_id", ctx.workspaceId)
    .in("connection_id", targetChannelIds)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (filterAutomationId) {
    query = query.eq("rule_id", filterAutomationId);
  }

  if (normalizedStatus) {
    const resolved = resolveActivityDbStatusFilter(normalizedStatus);
    query = query.in("status", resolved.dbStatuses);
    if (resolved.stage) {
      query = query.eq("stage", resolved.stage);
    }
  }

  if (cursorPos) {
    query = query.or(buildDeliveryCursorFilter(cursorPos));
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new RouteAccessError(500, "ACTIVITY_QUERY_FAILED", "Could not load automation activity.");
  }

  const list = (rows || []) as DeliveryRowLike[];
  const hasMore = list.length > limit;
  const pageRows = list.slice(0, limit);

  const ruleIds = [...new Set(pageRows.map((r) => r.rule_id).filter((v): v is string => Boolean(v)))];
  const contactIds = [...new Set(pageRows.map((r) => r.contact_id).filter((v): v is string => Boolean(v)))];

  const [rulesRes, contactsRes] = await Promise.all([
    ruleIds.length > 0
      ? adminDb
          .from("automation_rules")
          .select("id, name")
          .eq("workspace_id", ctx.workspaceId)
          .in("id", ruleIds)
      : Promise.resolve({ data: [], error: null }),
    contactIds.length > 0
      ? adminDb
          .from("instadm_contacts")
          .select("id, username")
          .eq("workspace_id", ctx.workspaceId)
          .in("id", contactIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const ruleNameMap = new Map((rulesRes.data || []).map((r) => [r.id, r.name]));
  const contactNameMap = new Map((contactsRes.data || []).map((c) => [c.id, c.username]));

  const lastRow = pageRows.at(-1);
  return {
    items: pageRows.map((row) => {
      const ch = connMap.get(row.connection_id);
      return parseDeliveryRowToDto(row, {
        mapDisplayStatus: mapDbDeliveryStatusToDisplay,
        ruleName: row.rule_id ? (ruleNameMap.get(row.rule_id) ?? null) : null,
        contactUsername: row.contact_id ? (contactNameMap.get(row.contact_id) ?? null) : null,
        channelUsername: ch?.username ?? null,
        providerMode: ch?.providerMode ?? targetMode,
      });
    }),
    nextCursor:
      hasMore && lastRow ? encodeCursor(lastRow.created_at, lastRow.id) : null,
    hasMore,
  };
}

export async function getWorkspaceDeliveryDetail(
  ctx: InstadmAuthorizedContext,
  rawDeliveryId: string
): Promise<{
  delivery: DeliveryDto;
  actions: DeliveryActionDto[];
}> {
  const deliveryId = typeof rawDeliveryId === "string" ? rawDeliveryId.trim() : "";
  if (!UUID_RE.test(deliveryId)) {
    throw new RouteAccessError(404, "NOT_FOUND", "Delivery not found.");
  }

  const adminDb = createAdminClient();
  const { data: row, error } = await adminDb
    .from("instadm_deliveries")
    .select("*")
    .eq("id", deliveryId)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (error) {
    throw new RouteAccessError(500, "DELIVERY_QUERY_FAILED", "Could not load delivery details.");
  }
  if (!row) {
    throw new RouteAccessError(404, "NOT_FOUND", "Delivery not found.");
  }

  const [connRes, ruleRes, contactRes, actionsRes] = await Promise.all([
    adminDb
      .from("instagram_connections")
      .select("id, ig_username, provider_mode")
      .eq("id", row.connection_id)
      .eq("workspace_id", ctx.workspaceId)
      .maybeSingle(),
    row.rule_id
      ? adminDb
          .from("automation_rules")
          .select("id, name")
          .eq("id", row.rule_id)
          .eq("workspace_id", ctx.workspaceId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    row.contact_id
      ? adminDb
          .from("instadm_contacts")
          .select("id, username")
          .eq("id", row.contact_id)
          .eq("workspace_id", ctx.workspaceId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    adminDb
      .from("instadm_delivery_actions")
      .select("*")
      .eq("delivery_id", row.id)
      .eq("workspace_id", ctx.workspaceId)
      .order("attempt_number", { ascending: true })
      .order("created_at", { ascending: true }),
  ]);

  if (!connRes.data) {
    throw new RouteAccessError(404, "NOT_FOUND", "Delivery channel not found.");
  }

  assertConnectionMatchesOperatingMode(ctx.mode, connRes.data.provider_mode);

  const delivery = parseDeliveryRowToDto(row as DeliveryRowLike, {
    mapDisplayStatus: mapDbDeliveryStatusToDisplay,
    ruleName: ruleRes.data?.name ?? null,
    contactUsername: contactRes.data?.username ?? null,
    channelUsername: connRes.data.ig_username,
    providerMode: connRes.data.provider_mode === "live" ? "live" : "sandbox",
  });

  const actions = ((actionsRes.data || []) as DeliveryActionRowLike[]).map(
    parseDeliveryActionRowToDto
  );

  return { delivery, actions };
}
