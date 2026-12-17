import "server-only";
import type { Json } from "@/src/types/database.types";
import type {
  DbDeliveryStage,
  DbDeliveryStatus,
  ProviderModeFilter,
} from "@/lib/instadm/automation-schemas";
import { touchContact } from "@/lib/server/instadm/contacts/service";
import {
  buildOutboundDeliveryDedupKey,
  extractInboundTriggerDetails,
  verifyPostbackDeliveryOwnership,
} from "@/lib/server/instadm/engine/inbound-event-handler-core";
import { readPostbackToken } from "@/lib/server/instadm/engine/postback-token";
import { selectMatchingAutomationForEvent } from "@/lib/server/instadm/engine/selector";
import type {
  ChannelProvider,
  ChannelSession,
} from "@/lib/server/instadm/providers/types";
import type {
  NormalizedCommentEvent,
  NormalizedMessageEvent,
  NormalizedPostbackEvent,
  NormalizedStoryReplyEvent,
  NormalizedWebhookEvent,
} from "@/lib/server/instadm/webhooks/types";
import { createAdminClient } from "@/lib/supabase/admin";

export interface InboundEventHandleResult {
  handled: boolean;
  outcome:
    | "enqueued_start"
    | "enqueued_postback"
    | "skipped_once_per_contact"
    | "duplicate"
    | "no_matching_rule"
    | "invalid_postback"
    | "ignored_inactive";
  ruleId?: string;
  deliveryId?: string;
  jobId?: string | null;
}

async function handleTriggerEvent(params: {
  workspaceId: string;
  connectionId: string;
  channelUsername: string;
  providerMode: ProviderModeFilter;
  inboundEventId: string;
  event:
    | NormalizedCommentEvent
    | NormalizedMessageEvent
    | NormalizedStoryReplyEvent;
  session?: ChannelSession;
  providerOverride?: ChannelProvider;
}): Promise<InboundEventHandleResult> {
  const details = extractInboundTriggerDetails(
    params.event,
    params.inboundEventId
  );

  const contact = await touchContact({
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    externalUserId: details.senderExternalId,
    username: details.senderUsername,
    interactionType: details.triggerKind,
    countInteraction: true,
    providerMode: params.providerMode,
    channelUsername: params.channelUsername,
  });

  const selection = await selectMatchingAutomationForEvent({
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    event: params.event,
    session: params.session,
    providerOverride: params.providerOverride,
  });

  if (!selection) {
    return { handled: false, outcome: "no_matching_rule" };
  }

  const dedupKey = buildOutboundDeliveryDedupKey({
    providerMode: params.providerMode,
    ruleId: selection.automation.id,
    triggerKind: details.triggerKind,
    externalEventId: details.externalEventId,
    inboundEventId: params.inboundEventId,
  });

  const adminDb = createAdminClient();
  let ruleVersionId = selection.automation.currentVersionId;
  if (!ruleVersionId) {
    const { data: latestVer } = await adminDb
      .from("instadm_rule_versions")
      .select("id")
      .eq("rule_id", selection.automation.id)
      .eq("workspace_id", params.workspaceId)
      .order("version_number", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (latestVer?.id) {
      ruleVersionId = latestVer.id;
    } else {
      const { data: createdVer, error: verErr } = await adminDb.rpc(
        "instadm_create_rule_version",
        {
          p_rule_id: selection.automation.id,
          p_workspace_id: params.workspaceId,
        }
      );
      if (
        verErr ||
        !createdVer ||
        typeof createdVer !== "object" ||
        Array.isArray(createdVer) ||
        typeof (createdVer as Record<string, unknown>).version_id !== "string"
      ) {
        throw new Error(
          `MISSING_RULE_VERSION: Could not resolve immutable rule version for ${selection.automation.id}.`
        );
      }
      ruleVersionId = String((createdVer as Record<string, unknown>).version_id);
    }
  }

  const { data, error } = await adminDb.rpc(
    "instadm_enqueue_outbound_delivery_v2",
    {
      p_workspace_id: params.workspaceId,
      p_connection_id: params.connectionId,
      p_rule_id: selection.automation.id,
      p_rule_version_id: ruleVersionId,
      p_inbound_event_id: params.inboundEventId,
      p_contact_id: contact.id,
      p_contact_external_id: details.senderExternalId,
      p_trigger_kind: details.triggerKind,
      p_external_event_id: details.externalEventId,
      p_dedup_key: dedupKey,
      p_once_per_contact: selection.automation.oncePerContact,
      p_matched_keyword: selection.matchedKeyword ?? undefined,
      p_trigger_text: details.triggerText,
      p_rendered_payload: {} as Json,
      p_stage: "PENDING",
    }
  );

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(
      `ENQUEUE_DELIVERY_FAILED: ${error?.message || "Unexpected enqueue response."}`
    );
  }

  const obj = data as Record<string, unknown>;
  if (obj.skipped === true) {
    return {
      handled: false,
      outcome: "skipped_once_per_contact",
      ruleId: selection.automation.id,
    };
  }
  if (obj.duplicate === true) {
    return {
      handled: false,
      outcome: "duplicate",
      ruleId: selection.automation.id,
    };
  }

  return {
    handled: true,
    outcome: "enqueued_start",
    ruleId: selection.automation.id,
    deliveryId: typeof obj.delivery_id === "string" ? obj.delivery_id : undefined,
    jobId: typeof obj.job_id === "string" ? obj.job_id : null,
  };
}

async function handlePostbackEvent(params: {
  workspaceId: string;
  connectionId: string;
  channelUsername: string;
  providerMode: ProviderModeFilter;
  event: NormalizedPostbackEvent;
}): Promise<InboundEventHandleResult> {
  const deliveryId = readPostbackToken(params.event.payload);
  if (!deliveryId) {
    return { handled: false, outcome: "invalid_postback" };
  }

  const adminDb = createAdminClient();
  const { data: row, error } = await adminDb
    .from("instadm_deliveries")
    .select("id, workspace_id, connection_id, contact_external_id, status, stage")
    .eq("id", deliveryId)
    .eq("workspace_id", params.workspaceId)
    .eq("connection_id", params.connectionId)
    .maybeSingle();

  if (error) {
    throw new Error(`POSTBACK_DELIVERY_LOOKUP_FAILED: ${error.message}`);
  }

  const valid = verifyPostbackDeliveryOwnership({
    delivery: row
      ? {
          id: row.id,
          workspaceId: row.workspace_id,
          connectionId: row.connection_id,
          contactExternalId: row.contact_external_id,
          status: row.status as DbDeliveryStatus,
          stage: row.stage as DbDeliveryStage,
        }
      : null,
    expectedWorkspaceId: params.workspaceId,
    expectedConnectionId: params.connectionId,
    senderExternalId: params.event.senderExternalId,
  });

  if (!valid) {
    return { handled: false, outcome: "invalid_postback" };
  }

  await touchContact({
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    externalUserId: params.event.senderExternalId,
    username: params.event.senderUsername ?? undefined,
    interactionType: "postback",
    countInteraction: true,
    providerMode: params.providerMode,
    channelUsername: params.channelUsername,
  });

  const { data: enqData, error: enqErr } = await adminDb.rpc(
    "instadm_enqueue_outbound_postback",
    {
      p_workspace_id: params.workspaceId,
      p_connection_id: params.connectionId,
      p_delivery_id: deliveryId,
      p_sender_external_id: params.event.senderExternalId,
    }
  );

  if (enqErr || !enqData || typeof enqData !== "object" || Array.isArray(enqData)) {
    throw new Error(
      `POSTBACK_ENQUEUE_FAILED: ${enqErr?.message || "Unexpected postback enqueue result."}`
    );
  }

  const obj = enqData as Record<string, unknown>;
  if (obj.ok !== true) {
    return { handled: false, outcome: "invalid_postback" };
  }

  if (obj.duplicate === true || obj.enqueued !== true) {
    return {
      handled: false,
      outcome: "duplicate",
      deliveryId,
    };
  }

  return {
    handled: true,
    outcome: "enqueued_postback",
    deliveryId,
    jobId: typeof obj.job_id === "string" ? obj.job_id : null,
  };
}

/**
 * Turns a canonical inbound webhook event into contact upsert + rule selection +
 * transactional start or postback continuation job in PostgreSQL queues.
 */
export async function handleNormalizedInboundEvent(params: {
  workspaceId: string;
  connectionId: string;
  providerMode: ProviderModeFilter;
  inboundEventId: string;
  event: NormalizedWebhookEvent;
  session?: ChannelSession;
  providerOverride?: ChannelProvider;
}): Promise<InboundEventHandleResult> {
  const adminDb = createAdminClient();
  const { data: conn, error } = await adminDb
    .from("instagram_connections")
    .select("id, workspace_id, provider_mode, status, is_paused, disconnected_at, ig_username")
    .eq("id", params.connectionId)
    .eq("workspace_id", params.workspaceId)
    .maybeSingle();

  if (error) {
    throw new Error(`CONNECTION_CHECK_FAILED: ${error.message}`);
  }

  if (
    !conn ||
    conn.provider_mode !== params.providerMode ||
    conn.disconnected_at !== null ||
    conn.status !== "connected" ||
    conn.is_paused
  ) {
    return { handled: false, outcome: "ignored_inactive" };
  }

  if (params.event.kind === "postback") {
    return handlePostbackEvent({
      workspaceId: params.workspaceId,
      connectionId: params.connectionId,
      channelUsername: conn.ig_username,
      providerMode: params.providerMode,
      event: params.event,
    });
  }

  return handleTriggerEvent({
    workspaceId: params.workspaceId,
    connectionId: params.connectionId,
    channelUsername: conn.ig_username,
    providerMode: params.providerMode,
    inboundEventId: params.inboundEventId,
    event: params.event,
    session: params.session,
    providerOverride: params.providerOverride,
  });
}
