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
  normalizeDeliveryRecoveryRequest,
  parseDeliveryActionRowToDto,
  parseDeliveryRowToDto,
  parseSendAttemptRpcPayload,
  resolveActivityDbStatusFilter,
  type DeliveryActionRowLike,
  type DeliveryRowLike,
  type DeliverySendAttemptDto,
  type OperatorRecoveryAuditDto,
} from "@/lib/server/instadm/activity/core";
import { assertConnectionMatchesOperatingMode } from "@/lib/server/instadm/providers/registry";
import {
  cancelAuditedUnsentAction,
  reconcileAttemptOutcome,
} from "@/lib/server/instadm/queue/dead-letter";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listWorkspaceActivity(
  ctx: InstadmAuthorizedContext,
  options?: {
    automationId?: string | null;
    channelId?: string | null;
    contactId?: string | null;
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

  let filterContactId: string | null = null;
  if (options?.contactId) {
    const trimmed = options.contactId.trim();
    if (!UUID_RE.test(trimmed)) {
      throw new RouteAccessError(400, "VALIDATION_FAILED", "Invalid contactId filter.");
    }
    filterContactId = trimmed;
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
      "id, workspace_id, connection_id, rule_id, rule_version_id, contact_id, contact_external_id, trigger_kind, matched_keyword, trigger_text, status, stage, follow_prompts, last_error_code, last_error_message, public_reply_sent_at, public_reply_error, delivery_confirmation, messaging_eligibility_expires_at, reconciled_at, reconciled_by, attempt_count, created_at, sent_at, failed_at"
    )
    .eq("workspace_id", ctx.workspaceId)
    .in("connection_id", targetChannelIds)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (filterAutomationId) {
    query = query.eq("rule_id", filterAutomationId);
  }

  if (filterContactId) {
    query = query.eq("contact_id", filterContactId);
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

export interface VersionedTrackedLinkDetailDto {
  id: string;
  position: number;
  slug: string;
  label: string;
  destinationUrl: string;
  isActive: boolean;
  clicksTotal: number;
  clicksFiltered: number;
}

export async function getWorkspaceDeliveryDetail(
  ctx: InstadmAuthorizedContext,
  rawDeliveryId: string
): Promise<{
  delivery: DeliveryDto;
  actions: DeliveryActionDto[];
  sendAttempts: DeliverySendAttemptDto[];
  recoveryAudit: OperatorRecoveryAuditDto[];
  versionLinks: VersionedTrackedLinkDetailDto[];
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

  const [connRes, ruleRes, contactRes, actionsRes, attemptsRpcRes, verLinksRes, clicksRes] =
    await Promise.all([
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
      adminDb.rpc("instadm_get_send_attempts_for_delivery", {
        p_workspace_id: ctx.workspaceId,
        p_delivery_id: row.id,
      }),
      row.rule_version_id
        ? adminDb
            .from("instadm_rule_version_links")
            .select("id, position, slug, label, destination_url, is_active")
            .eq("workspace_id", ctx.workspaceId)
            .eq("rule_version_id", row.rule_version_id)
            .order("position", { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      adminDb
        .from("instadm_link_clicks")
        .select("version_link_id, is_bot_suspected")
        .eq("workspace_id", ctx.workspaceId)
        .eq("delivery_id", row.id)
        .limit(500),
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

  const { sendAttempts, recoveryAudit } = attemptsRpcRes.error
    ? { sendAttempts: [], recoveryAudit: [] }
    : parseSendAttemptRpcPayload(attemptsRpcRes.data);

  const clickStats = new Map<string, { total: number; filtered: number }>();
  for (const c of clicksRes.data || []) {
    if (!c.version_link_id) continue;
    const prev = clickStats.get(c.version_link_id) ?? { total: 0, filtered: 0 };
    prev.total += 1;
    if (!c.is_bot_suspected) prev.filtered += 1;
    clickStats.set(c.version_link_id, prev);
  }

  const versionLinks: VersionedTrackedLinkDetailDto[] = (verLinksRes.data || []).map(
    (vl) => {
      const counts = clickStats.get(vl.id) ?? { total: 0, filtered: 0 };
      return {
        id: vl.id,
        position: vl.position,
        slug: vl.slug,
        label: vl.label,
        destinationUrl: vl.destination_url,
        isActive: vl.is_active,
        clicksTotal: counts.total,
        clicksFiltered: counts.filtered,
      };
    }
  );

  return { delivery, actions, sendAttempts, recoveryAudit, versionLinks };
}

export async function executeWorkspaceDeliveryRecovery(
  ctx: InstadmAuthorizedContext,
  rawDeliveryId: string,
  rawBody: unknown
) {
  const deliveryId = typeof rawDeliveryId === "string" ? rawDeliveryId.trim() : "";
  if (!UUID_RE.test(deliveryId)) {
    throw new RouteAccessError(404, "NOT_FOUND", "Delivery not found.");
  }

  const parsed = normalizeDeliveryRecoveryRequest(rawBody);
  if (!parsed.ok) {
    throw new RouteAccessError(400, parsed.code, parsed.message);
  }

  const adminDb = createAdminClient();
  const { data: row, error } = await adminDb
    .from("instadm_deliveries")
    .select("id, workspace_id, connection_id")
    .eq("id", deliveryId)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (error) {
    throw new RouteAccessError(500, "DELIVERY_QUERY_FAILED", "Could not verify delivery ownership.");
  }
  if (!row) {
    throw new RouteAccessError(404, "NOT_FOUND", "Delivery not found.");
  }

  const { data: conn, error: connErr } = await adminDb
    .from("instagram_connections")
    .select("provider_mode")
    .eq("id", row.connection_id)
    .eq("workspace_id", ctx.workspaceId)
    .maybeSingle();

  if (connErr || !conn) {
    throw new RouteAccessError(404, "NOT_FOUND", "Delivery channel not found.");
  }
  assertConnectionMatchesOperatingMode(ctx.mode, conn.provider_mode);

  if (parsed.action === "reconcile_unknown") {
    const { data: attemptsData, error: attemptsErr } = await adminDb.rpc(
      "instadm_get_send_attempts_for_delivery",
      {
        p_workspace_id: ctx.workspaceId,
        p_delivery_id: deliveryId,
      }
    );
    if (attemptsErr) {
      throw new RouteAccessError(500, "ATTEMPTS_LOOKUP_FAILED", "Could not inspect delivery send attempts.");
    }
    const { sendAttempts } = parseSendAttemptRpcPayload(attemptsData);
    const ownsAttempt = sendAttempts.some((a) => a.id === parsed.attemptId);
    if (!ownsAttempt) {
      throw new RouteAccessError(404, "ATTEMPT_NOT_FOUND", "Send attempt does not belong to this delivery.");
    }

    const res = await reconcileAttemptOutcome(
      {
        attemptId: parsed.attemptId,
        actorUserId: ctx.userId,
        actorSurface: "workspace_api",
        resolution: parsed.resolution,
        evidenceType: parsed.evidenceType,
        evidenceRef: parsed.evidenceRef,
        reason: parsed.reason,
      },
      adminDb
    );
    if (!res.ok) {
      throw new RouteAccessError(
        409,
        res.code || "RECONCILE_REJECTED",
        `Reconciliation rejected (${res.code || "STATE_MISMATCH"}).`
      );
    }
  } else {
    const { data: actionRow, error: actErr } = await adminDb
      .from("instadm_delivery_actions")
      .select("id")
      .eq("id", parsed.actionId)
      .eq("delivery_id", deliveryId)
      .eq("workspace_id", ctx.workspaceId)
      .maybeSingle();

    if (actErr) {
      throw new RouteAccessError(500, "ACTION_LOOKUP_FAILED", "Could not verify delivery action.");
    }
    if (!actionRow) {
      throw new RouteAccessError(404, "ACTION_NOT_FOUND", "Action does not belong to this delivery.");
    }

    const res = await cancelAuditedUnsentAction(
      {
        actionId: parsed.actionId,
        actorUserId: ctx.userId,
        actorSurface: "workspace_api",
        reason: parsed.reason,
      },
      adminDb
    );
    if (!res.ok) {
      throw new RouteAccessError(
        409,
        res.code || "CANCEL_REJECTED",
        `Unsent action cancellation rejected (${res.code || "ACTION_NOT_UNSENT"}).`
      );
    }
  }

  return getWorkspaceDeliveryDetail(ctx, deliveryId);
}
