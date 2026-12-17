import "server-only";
import type { Json } from "@/src/types/database.types";
import type {
  AutomationResponseDto,
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryActionKind,
  DeliveryActionOutcome,
  DeliveryTriggerKind,
  ProviderModeFilter,
} from "@/lib/instadm/automation-schemas";
import {
  loadChannelSessionByConnectionId,
  markConnectionNeedsReauth,
} from "@/lib/server/instadm/accounts/service";
import { normalizeStoredAutomationResponse } from "@/lib/server/instadm/automations/core";
import { touchContact } from "@/lib/server/instadm/contacts/service";
import {
  buildDeliveryActionIdempotencyKey,
  mapFailureToDeliveryAndActionOutcomes,
  shouldReleasePrivateReplySlotOnError,
  validateDeliveryPreconditions,
  type DeliveryStepExecutionResult,
} from "@/lib/server/instadm/engine/delivery-core";
import {
  createInitialDeliveryPlan,
  createTapFollowupPlan,
  responseMentionsUsername,
} from "@/lib/server/instadm/engine/planner";
import {
  releasePrivateReplySlot,
  takePrivateReplySlot,
} from "@/lib/server/instadm/engine/send-rate-limiter";
import { listSlugsForAutomation } from "@/lib/server/instadm/links/tracked-links";
import { isProviderError } from "@/lib/server/instadm/providers/errors";
import { resolveInstagramProviderForConnectionMode } from "@/lib/server/instadm/providers/registry";
import type {
  ChannelProvider,
  ChannelSession,
  OutboundMessagePayload,
} from "@/lib/server/instadm/providers/types";
import { classifyQueueFailure } from "@/lib/server/instadm/queue/retry-policy";
import { redactSensitiveText } from "@/lib/server/instadm/security/credentials";
import { CONVERSA_CHANNEL_CAPABILITIES } from "@/lib/server/instagram/conversa-core";
import { createAdminClient } from "@/lib/supabase/admin";

interface LoadedExecutionContext {
  delivery: {
    id: string;
    workspaceId: string;
    connectionId: string;
    ruleId: string | null;
    ruleVersionId: string | null;
    contactId: string | null;
    contactExternalId: string;
    triggerKind: DeliveryTriggerKind;
    externalEventId: string;
    status: DbDeliveryStatus;
    stage: DbDeliveryStage;
    followPrompts: number;
    publicReplySentAt: string | null;
  };
  rule: {
    id: string;
    status: string;
    triggerType: "COMMENT" | "MESSAGE";
  } | null;
  response: AutomationResponseDto;
  contact: {
    id: string | null;
    externalId: string;
    username: string | null;
    isFollower: boolean | null;
  };
  connection: {
    status: string;
    disconnectedAt: string | null;
    isPaused: boolean;
    channelType: "instagram" | "tiktok";
    providerMode: ProviderModeFilter;
    username: string;
  };
}

async function recordDeliveryActionSafe(params: {
  deliveryId: string;
  workspaceId: string;
  actionKind: DeliveryActionKind;
  attemptNumber: number;
  stepTag: string;
  outcome: DeliveryActionOutcome;
  httpStatus?: number | null;
  providerMessageId?: string | null;
  providerErrorCode?: string | null;
  providerErrorSubcode?: string | null;
  responseSummary?: string | null;
  requestSummary?: Record<string, unknown>;
}): Promise<void> {
  const adminDb = createAdminClient();
  const key = buildDeliveryActionIdempotencyKey({
    deliveryId: params.deliveryId,
    actionKind: params.actionKind,
    stepTag: params.stepTag,
    attemptNumber: params.attemptNumber,
  });

  await adminDb.rpc("instadm_record_delivery_action", {
    p_delivery_id: params.deliveryId,
    p_workspace_id: params.workspaceId,
    p_action_kind: params.actionKind,
    p_attempt_number: Math.max(1, params.attemptNumber),
    p_idempotency_key: key,
    p_outcome: params.outcome,
    p_http_status: params.httpStatus ?? undefined,
    p_provider_message_id: params.providerMessageId ?? undefined,
    p_provider_error_code: params.providerErrorCode ?? undefined,
    p_provider_error_subcode: params.providerErrorSubcode ?? undefined,
    p_response_summary: params.responseSummary
      ? redactSensitiveText(params.responseSummary)
      : undefined,
    p_step_tag: params.stepTag,
    p_request_summary: (params.requestSummary ?? {}) as Json,
  });
}

async function loadDeliveryExecutionContext(
  deliveryId: string
): Promise<LoadedExecutionContext | null> {
  const adminDb = createAdminClient();
  const { data: deliv, error } = await adminDb
    .from("instadm_deliveries")
    .select("*")
    .eq("id", deliveryId)
    .maybeSingle();

  if (error || !deliv) {
    return null;
  }

  const [connRes, ruleRes, verRes, contactRes] = await Promise.all([
    adminDb
      .from("instagram_connections")
      .select("id, status, disconnected_at, is_paused, channel_type, provider_mode, ig_username")
      .eq("id", deliv.connection_id)
      .eq("workspace_id", deliv.workspace_id)
      .maybeSingle(),
    deliv.rule_id
      ? adminDb
          .from("automation_rules")
          .select(
            "id, status, trigger_type, response_config, private_message_template, cta_button_label, destination_url, send_public_reply, public_reply_template"
          )
          .eq("id", deliv.rule_id)
          .eq("workspace_id", deliv.workspace_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    deliv.rule_version_id
      ? adminDb
          .from("instadm_rule_versions")
          .select("id, trigger_type, response_config")
          .eq("id", deliv.rule_version_id)
          .eq("workspace_id", deliv.workspace_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    deliv.contact_id
      ? adminDb
          .from("instadm_contacts")
          .select("id, external_user_id, username, is_follower")
          .eq("id", deliv.contact_id)
          .eq("workspace_id", deliv.workspace_id)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (!connRes.data) {
    return null;
  }

  const responseSource = verRes.data?.response_config ?? ruleRes.data?.response_config;
  const response = normalizeStoredAutomationResponse(responseSource, {
    privateMessageTemplate: ruleRes.data?.private_message_template,
    ctaButtonLabel: ruleRes.data?.cta_button_label,
    destinationUrl: ruleRes.data?.destination_url,
    sendPublicReply: ruleRes.data?.send_public_reply,
    publicReplyTemplate: ruleRes.data?.public_reply_template,
  });

  const channelType: "instagram" | "tiktok" =
    connRes.data.channel_type === "tiktok" ? "tiktok" : "instagram";
  const providerMode: ProviderModeFilter =
    connRes.data.provider_mode === "live" ? "live" : "sandbox";

  return {
    delivery: {
      id: deliv.id,
      workspaceId: deliv.workspace_id,
      connectionId: deliv.connection_id,
      ruleId: deliv.rule_id,
      ruleVersionId: deliv.rule_version_id,
      contactId: deliv.contact_id,
      contactExternalId: deliv.contact_external_id,
      triggerKind: deliv.trigger_kind as DeliveryTriggerKind,
      externalEventId: deliv.external_event_id,
      status: deliv.status as DbDeliveryStatus,
      stage: deliv.stage as DbDeliveryStage,
      followPrompts: Number(deliv.follow_prompts || 0),
      publicReplySentAt: deliv.public_reply_sent_at ?? null,
    },
    rule: ruleRes.data
      ? {
          id: ruleRes.data.id,
          status: ruleRes.data.status,
          triggerType:
            (verRes.data?.trigger_type ?? ruleRes.data.trigger_type) === "MESSAGE"
              ? "MESSAGE"
              : "COMMENT",
        }
      : null,
    response,
    contact: {
      id: contactRes.data?.id ?? deliv.contact_id,
      externalId: contactRes.data?.external_user_id ?? deliv.contact_external_id,
      username: contactRes.data?.username ?? null,
      isFollower: contactRes.data?.is_follower ?? null,
    },
    connection: {
      status: connRes.data.status,
      disconnectedAt: connRes.data.disconnected_at,
      isPaused: connRes.data.is_paused,
      channelType,
      providerMode,
      username: connRes.data.ig_username,
    },
  };
}

async function refreshContactFromProvider(params: {
  ctx: LoadedExecutionContext;
  provider: ChannelProvider;
  session: ChannelSession;
  attemptNumber: number;
  stepTag: string;
}): Promise<{ username: string | null; isFollower: boolean | null }> {
  const { ctx, provider, session } = params;
  const profile = await provider.getContactProfile(
    session,
    ctx.contact.externalId
  );

  await touchContact({
    workspaceId: ctx.delivery.workspaceId,
    connectionId: ctx.delivery.connectionId,
    externalUserId: ctx.contact.externalId,
    username: profile.username ?? undefined,
    isFollower:
      typeof profile.followsBusiness === "boolean"
        ? profile.followsBusiness
        : undefined,
    countInteraction: false,
    providerMode: ctx.connection.providerMode,
    channelUsername: ctx.connection.username,
  });

  if (profile.username) {
    ctx.contact.username = profile.username;
  }

  const cap =
    ctx.connection.channelType === "tiktok"
      ? CONVERSA_CHANNEL_CAPABILITIES.TIKTOK
      : CONVERSA_CHANNEL_CAPABILITIES.INSTAGRAM;

  const effectiveFollower =
    profile.followsBusiness === null && cap.followStatus === "webhook"
      ? ctx.contact.isFollower
      : profile.followsBusiness;

  return {
    username: ctx.contact.username,
    isFollower: effectiveFollower,
  };
}

async function sendPrimaryStepMessage(params: {
  isCommentPrivateReply: boolean;
  provider: ChannelProvider;
  session: ChannelSession;
  ctx: LoadedExecutionContext;
  outboundMessage: OutboundMessagePayload;
}) {
  if (params.isCommentPrivateReply) {
    return params.provider.sendPrivateReply(
      params.session,
      params.ctx.delivery.externalEventId,
      params.outboundMessage
    );
  }
  return params.provider.sendMessage(
    params.session,
    params.ctx.contact.externalId,
    params.outboundMessage
  );
}

/**
 * Executes the initial `'start'` job of a delivery transactionally with:
 * - Precondition & pause guard
 * - Best-effort DM contact username refresh when `{username}` is referenced
 * - Rolling 750/hr private-reply slot reservation & pre-accept release
 * - Audit action logging (`in_flight` -> `accepted` / error outcome)
 * - Best-effort public reply variant under the trigger comment
 */
export async function executeDeliveryStartStep(params: {
  deliveryId: string;
  attemptNumber: number;
  requestOrigin?: string;
  sessionOverride?: ChannelSession;
  providerOverride?: ChannelProvider;
}): Promise<DeliveryStepExecutionResult> {
  const ctx = await loadDeliveryExecutionContext(params.deliveryId);
  if (!ctx) {
    return {
      status: "completed",
      outcome: "canceled",
      deliveryStatus: "CANCELED",
      deliveryStage: "COMPLETED",
      errorCode: "DELIVERY_NOT_FOUND",
      errorMessage: "Delivery record was removed before execution.",
    };
  }

  const pre = validateDeliveryPreconditions({
    step: "start",
    deliveryStatus: ctx.delivery.status,
    connectionStatus: ctx.connection.status,
    connectionDisconnectedAt: ctx.connection.disconnectedAt,
    connectionPaused: ctx.connection.isPaused,
    ruleStatus: ctx.rule?.status ?? null,
  });

  if (!pre.proceed) {
    if (pre.reason === "ALREADY_HANDLED") {
      return {
        status: "completed",
        outcome: "canceled",
        deliveryStatus: ctx.delivery.status,
        deliveryStage: ctx.delivery.stage,
      };
    }
    return {
      status: "completed",
      outcome: "skipped",
      deliveryStatus: "SKIPPED",
      deliveryStage: "COMPLETED",
      errorCode: pre.reason,
      errorMessage:
        pre.reason === "CHANNEL_INACTIVE"
          ? "Instagram channel is disconnected or paused."
          : "Automation rule was paused before delivery executed.",
    };
  }

  if (!ctx.response.message.text) {
    return {
      status: "failed",
      outcome: "permanent_error",
      errorCode: "INVALID_RESPONSE_CONFIG",
      errorMessage: "Automation response message text is empty.",
    };
  }

  let session: ChannelSession;
  try {
    session =
      params.sessionOverride ??
      (
        await loadChannelSessionByConnectionId(ctx.delivery.connectionId, {
          expectedWorkspaceId: ctx.delivery.workspaceId,
          requireConnected: true,
          requireUnpaused: true,
        })
      ).session;
  } catch (err) {
    const cls = classifyQueueFailure(err);
    return {
      status: "completed",
      outcome: "skipped",
      deliveryStatus: "SKIPPED",
      deliveryStage: "COMPLETED",
      errorCode: cls.code,
      errorMessage: cls.message,
    };
  }

  const provider =
    params.providerOverride ??
    resolveInstagramProviderForConnectionMode(ctx.connection.providerMode);

  const isCommentTrigger =
    ctx.delivery.triggerKind === "comment" || ctx.rule?.triggerType === "COMMENT";

  if (
    !isCommentTrigger &&
    !ctx.contact.username &&
    responseMentionsUsername(ctx.response)
  ) {
    try {
      await refreshContactFromProvider({
        ctx,
        provider,
        session,
        attemptNumber: params.attemptNumber,
        stepTag: "start_profile",
      });
    } catch {
      // Best effort: renderConversaTemplate collapses missing {username} gracefully.
    }
  }

  const slugsByPosition =
    ctx.delivery.ruleId && ctx.response.message.buttons.length > 0
      ? await listSlugsForAutomation(
          ctx.delivery.workspaceId,
          ctx.delivery.ruleId
        )
      : new Map<number, string>();

  const plan = createInitialDeliveryPlan({
    deliveryId: ctx.delivery.id,
    isCommentTrigger,
    channelType: ctx.connection.channelType,
    username: ctx.contact.username,
    response: ctx.response,
    slugsByPosition,
    requestOrigin: params.requestOrigin,
  });

  if (isCommentTrigger) {
    const slot = await takePrivateReplySlot({
      connectionId: ctx.delivery.connectionId,
      deliveryId: ctx.delivery.id,
    });
    if (!slot.taken) {
      return {
        status: "rate_limited",
        nextAvailableAtIso: slot.nextSlotAtIso,
        retryAfterSeconds: slot.retryAfterSeconds,
      };
    }
  }

  await recordDeliveryActionSafe({
    deliveryId: ctx.delivery.id,
    workspaceId: ctx.delivery.workspaceId,
    actionKind: plan.actionKind,
    attemptNumber: params.attemptNumber,
    stepTag: plan.stepTag,
    outcome: "in_flight",
    requestSummary: {
      isCommentTrigger,
      hasButtons: (plan.outboundMessage.buttons?.length || 0) > 0,
      stage: plan.nextDeliveryStage,
    },
  });

  let providerMessageId: string;
  try {
    const res = await sendPrimaryStepMessage({
      isCommentPrivateReply: isCommentTrigger,
      provider,
      session,
      ctx,
      outboundMessage: plan.outboundMessage,
    });
    providerMessageId = res.providerMessageId;
  } catch (err) {
    const cls = classifyQueueFailure(err);
    const mapped = mapFailureToDeliveryAndActionOutcomes(cls);

    if (
      isCommentTrigger &&
      shouldReleasePrivateReplySlotOnError(
        isProviderError(err) ? err.kind : cls.category
      )
    ) {
      await releasePrivateReplySlot({
        connectionId: ctx.delivery.connectionId,
        deliveryId: ctx.delivery.id,
      });
    }

    await recordDeliveryActionSafe({
      deliveryId: ctx.delivery.id,
      workspaceId: ctx.delivery.workspaceId,
      actionKind: plan.actionKind,
      attemptNumber: params.attemptNumber,
      stepTag: plan.stepTag,
      outcome: mapped.actionOutcome,
      httpStatus: isProviderError(err) ? err.httpStatus : undefined,
      providerErrorCode: cls.code,
      providerErrorSubcode: isProviderError(err) && err.subcode ? String(err.subcode) : undefined,
      responseSummary: cls.message,
    });

    if (mapped.needsReauth) {
      await markConnectionNeedsReauth({
        workspaceId: ctx.delivery.workspaceId,
        connectionId: ctx.delivery.connectionId,
        errorCode: cls.code,
        errorMessage: cls.message,
      });
    }

    return {
      status: "failed",
      outcome: mapped.jobOutcome,
      errorCode: cls.code,
      errorMessage: cls.message,
      retryAfterSeconds: cls.suggestedDelaySeconds,
    };
  }

  await recordDeliveryActionSafe({
    deliveryId: ctx.delivery.id,
    workspaceId: ctx.delivery.workspaceId,
    actionKind: plan.actionKind,
    attemptNumber: params.attemptNumber,
    stepTag: plan.stepTag,
    outcome: "accepted",
    providerMessageId,
  });

  // Public comment reply is strictly best-effort AFTER DM send succeeded
  let publicReplySentAt: string | null = ctx.delivery.publicReplySentAt;
  let publicReplyError: string | null = null;

  if (
    isCommentTrigger &&
    plan.publicReplyText &&
    !ctx.delivery.publicReplySentAt
  ) {
    await recordDeliveryActionSafe({
      deliveryId: ctx.delivery.id,
      workspaceId: ctx.delivery.workspaceId,
      actionKind: "public_reply",
      attemptNumber: params.attemptNumber,
      stepTag: "public_reply",
      outcome: "in_flight",
    });

    try {
      const pubRes = await provider.replyToComment(
        session,
        ctx.delivery.externalEventId,
        plan.publicReplyText
      );
      publicReplySentAt = new Date().toISOString();
      await recordDeliveryActionSafe({
        deliveryId: ctx.delivery.id,
        workspaceId: ctx.delivery.workspaceId,
        actionKind: "public_reply",
        attemptNumber: params.attemptNumber,
        stepTag: "public_reply",
        outcome: "accepted",
        providerMessageId: pubRes.providerMessageId,
      });
    } catch (pubErr) {
      const pubCls = classifyQueueFailure(pubErr);
      publicReplyError = pubCls.message.slice(0, 500);
      await recordDeliveryActionSafe({
        deliveryId: ctx.delivery.id,
        workspaceId: ctx.delivery.workspaceId,
        actionKind: "public_reply",
        attemptNumber: params.attemptNumber,
        stepTag: "public_reply",
        outcome: pubCls.outcomeUnknown ? "outcome_unknown" : "permanent_error",
        httpStatus: isProviderError(pubErr) ? pubErr.httpStatus : undefined,
        providerErrorCode: pubCls.code,
        responseSummary: publicReplyError,
      });
      if (pubCls.category === "auth") {
        await markConnectionNeedsReauth({
          workspaceId: ctx.delivery.workspaceId,
          connectionId: ctx.delivery.connectionId,
          errorCode: pubCls.code,
          errorMessage: pubCls.message,
        });
      }
    }
  }

  return {
    status: "completed",
    outcome: plan.isGate ? "awaiting_response" : "sent",
    deliveryStatus: plan.nextDeliveryStatus,
    deliveryStage: plan.nextDeliveryStage,
    providerMessageId,
    publicReplySentAt,
    publicReplyError,
    renderedPayload: plan.outboundMessage as unknown as Record<string, unknown>,
  };
}

/**
 * Executes the `'postback'` continuation job after a contact taps an interactive
 * opening or follow-gate button. Verifies follow status against provider/contact
 * (failing open when unknown) and re-prompts up to MAX_FOLLOW_PROMPTS (3).
 */
export async function executeDeliveryPostbackStep(params: {
  deliveryId: string;
  attemptNumber: number;
  requestOrigin?: string;
  sessionOverride?: ChannelSession;
  providerOverride?: ChannelProvider;
}): Promise<DeliveryStepExecutionResult> {
  const ctx = await loadDeliveryExecutionContext(params.deliveryId);
  if (!ctx) {
    return {
      status: "completed",
      outcome: "canceled",
      deliveryStatus: "CANCELED",
      deliveryStage: "COMPLETED",
      errorCode: "DELIVERY_NOT_FOUND",
      errorMessage: "Delivery record was removed before tap continuation.",
    };
  }

  const pre = validateDeliveryPreconditions({
    step: "postback",
    deliveryStatus: ctx.delivery.status,
    connectionStatus: ctx.connection.status,
    connectionDisconnectedAt: ctx.connection.disconnectedAt,
    connectionPaused: ctx.connection.isPaused,
    ruleStatus: ctx.rule?.status ?? null,
  });

  if (!pre.proceed) {
    if (pre.reason === "ALREADY_HANDLED") {
      return {
        status: "completed",
        outcome: "canceled",
        deliveryStatus: ctx.delivery.status,
        deliveryStage: ctx.delivery.stage,
      };
    }
    return {
      status: "completed",
      outcome: "skipped",
      deliveryStatus: "SKIPPED",
      deliveryStage: "COMPLETED",
      errorCode: pre.reason,
      errorMessage: "Instagram channel is disconnected or paused.",
    };
  }

  let session: ChannelSession;
  try {
    session =
      params.sessionOverride ??
      (
        await loadChannelSessionByConnectionId(ctx.delivery.connectionId, {
          expectedWorkspaceId: ctx.delivery.workspaceId,
          requireConnected: true,
          requireUnpaused: true,
        })
      ).session;
  } catch (err) {
    const cls = classifyQueueFailure(err);
    return {
      status: "completed",
      outcome: "skipped",
      deliveryStatus: "SKIPPED",
      deliveryStage: "COMPLETED",
      errorCode: cls.code,
      errorMessage: cls.message,
    };
  }

  const provider =
    params.providerOverride ??
    resolveInstagramProviderForConnectionMode(ctx.connection.providerMode);

  let effectiveFollower: boolean | null = ctx.contact.isFollower;
  if (ctx.response.followGate.enabled) {
    const followStepTag = `follow_check:${ctx.delivery.followPrompts}`;
    await recordDeliveryActionSafe({
      deliveryId: ctx.delivery.id,
      workspaceId: ctx.delivery.workspaceId,
      actionKind: "follow_check",
      attemptNumber: params.attemptNumber,
      stepTag: followStepTag,
      outcome: "in_flight",
    });

    try {
      const refreshed = await refreshContactFromProvider({
        ctx,
        provider,
        session,
        attemptNumber: params.attemptNumber,
        stepTag: followStepTag,
      });
      effectiveFollower = refreshed.isFollower;
      await recordDeliveryActionSafe({
        deliveryId: ctx.delivery.id,
        workspaceId: ctx.delivery.workspaceId,
        actionKind: "follow_check",
        attemptNumber: params.attemptNumber,
        stepTag: followStepTag,
        outcome: "accepted",
        responseSummary: `follows=${String(effectiveFollower)}`,
      });
    } catch (err) {
      const cls = classifyQueueFailure(err);
      const mapped = mapFailureToDeliveryAndActionOutcomes(cls);
      await recordDeliveryActionSafe({
        deliveryId: ctx.delivery.id,
        workspaceId: ctx.delivery.workspaceId,
        actionKind: "follow_check",
        attemptNumber: params.attemptNumber,
        stepTag: followStepTag,
        outcome: mapped.actionOutcome,
        httpStatus: isProviderError(err) ? err.httpStatus : undefined,
        providerErrorCode: cls.code,
        responseSummary: cls.message,
      });

      if (mapped.needsReauth) {
        await markConnectionNeedsReauth({
          workspaceId: ctx.delivery.workspaceId,
          connectionId: ctx.delivery.connectionId,
          errorCode: cls.code,
          errorMessage: cls.message,
        });
        return {
          status: "failed",
          outcome: "permanent_error",
          errorCode: cls.code,
          errorMessage: cls.message,
        };
      }
      if (cls.retryable) {
        return {
          status: "failed",
          outcome: "transient_error",
          errorCode: cls.code,
          errorMessage: cls.message,
          retryAfterSeconds: cls.suggestedDelaySeconds,
        };
      }
      // Non-auth permanent lookup unavailability fails open so real followers aren't locked out.
      effectiveFollower = null;
    }
  }

  const slugsByPosition =
    ctx.delivery.ruleId && ctx.response.message.buttons.length > 0
      ? await listSlugsForAutomation(
          ctx.delivery.workspaceId,
          ctx.delivery.ruleId
        )
      : new Map<number, string>();

  const plan = createTapFollowupPlan({
    deliveryId: ctx.delivery.id,
    channelType: ctx.connection.channelType,
    username: ctx.contact.username,
    followPrompts: ctx.delivery.followPrompts,
    isFollower: effectiveFollower,
    response: ctx.response,
    slugsByPosition,
    requestOrigin: params.requestOrigin,
  });

  if (plan.action === "exhausted") {
    return {
      status: "completed",
      outcome: "awaiting_response",
      deliveryStatus: "AWAITING_RESPONSE",
      deliveryStage: "AWAITING_FOLLOW",
      incrementFollowPrompts: false,
      errorCode: "MAX_FOLLOW_PROMPTS_REACHED",
      errorMessage: "Follow prompt ceiling reached.",
    };
  }

  await recordDeliveryActionSafe({
    deliveryId: ctx.delivery.id,
    workspaceId: ctx.delivery.workspaceId,
    actionKind: plan.actionKind,
    attemptNumber: params.attemptNumber,
    stepTag: plan.stepTag,
    outcome: "in_flight",
  });

  let providerMessageId: string;
  try {
    const res = await provider.sendMessage(
      session,
      ctx.contact.externalId,
      plan.outboundMessage
    );
    providerMessageId = res.providerMessageId;
  } catch (err) {
    const cls = classifyQueueFailure(err);
    const mapped = mapFailureToDeliveryAndActionOutcomes(cls);
    await recordDeliveryActionSafe({
      deliveryId: ctx.delivery.id,
      workspaceId: ctx.delivery.workspaceId,
      actionKind: plan.actionKind,
      attemptNumber: params.attemptNumber,
      stepTag: plan.stepTag,
      outcome: mapped.actionOutcome,
      httpStatus: isProviderError(err) ? err.httpStatus : undefined,
      providerErrorCode: cls.code,
      providerErrorSubcode: isProviderError(err) && err.subcode ? String(err.subcode) : undefined,
      responseSummary: cls.message,
    });
    if (mapped.needsReauth) {
      await markConnectionNeedsReauth({
        workspaceId: ctx.delivery.workspaceId,
        connectionId: ctx.delivery.connectionId,
        errorCode: cls.code,
        errorMessage: cls.message,
      });
    }
    return {
      status: "failed",
      outcome: mapped.jobOutcome,
      errorCode: cls.code,
      errorMessage: cls.message,
      retryAfterSeconds: cls.suggestedDelaySeconds,
    };
  }

  await recordDeliveryActionSafe({
    deliveryId: ctx.delivery.id,
    workspaceId: ctx.delivery.workspaceId,
    actionKind: plan.actionKind,
    attemptNumber: params.attemptNumber,
    stepTag: plan.stepTag,
    outcome: "accepted",
    providerMessageId,
  });

  return {
    status: "completed",
    outcome: plan.action === "reprompt_follow" ? "awaiting_response" : "sent",
    deliveryStatus: plan.nextDeliveryStatus,
    deliveryStage: plan.nextDeliveryStage,
    providerMessageId,
    incrementFollowPrompts: plan.incrementFollowPrompts,
    renderedPayload: plan.outboundMessage as unknown as Record<string, unknown>,
  };
}
