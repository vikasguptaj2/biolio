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
  buildRecordOutcomeRpcFields,
  getActiveCooldownRemainingSeconds,
  isDeliveryTerminalOrLocked,
  isMessagingEligibilityExpired,
  mapFailureToDeliveryAndActionOutcomes,
  shouldReleasePrivateReplySlotOnError,
  validateDeliveryPreconditions,
  type DeliveryStepExecutionResult,
  type LeasedOutboundJobExecutionResult,
  type LeasedOutboundJobInput,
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
import { listImmutableSlugsForRuleVersion } from "@/lib/server/instadm/links/tracked-links";
import {
  computeOutboundRequestDigest,
  dispatchOutboundViaProvider,
  resolveEffectiveSessionCapabilities,
} from "@/lib/server/instadm/providers/dispatch";
import { isProviderError } from "@/lib/server/instadm/providers/errors";
import { resolveInstagramProviderForConnectionMode } from "@/lib/server/instadm/providers/registry";
import type {
  ChannelProvider,
  ChannelSession,
  OutboundMessagePayload,
  ProviderDispatchActionKind,
  ProviderDispatchResult,
} from "@/lib/server/instadm/providers/types";
import { classifyQueueFailure } from "@/lib/server/instadm/queue/retry-policy";
import { redactSensitiveText } from "@/lib/server/instadm/security/credentials";
import { CONVERSA_CHANNEL_CAPABILITIES } from "@/lib/server/instagram/conversa-core";
import { createAdminClient } from "@/lib/supabase/admin";

export type { LeasedOutboundJobExecutionResult, LeasedOutboundJobInput };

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
    plannedPublicReplyText: string | null;
    messagingEligibilityExpiresAt: string | null;
    continuationGeneration: number;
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
    cooldownUntil: string | null;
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
  deliveryId: string,
  adminDbOverride?: ReturnType<typeof createAdminClient>
): Promise<LoadedExecutionContext | null> {
  const adminDb = adminDbOverride ?? createAdminClient();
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
      .select(
        "id, status, disconnected_at, is_paused, cooldown_until, channel_type, provider_mode, ig_username"
      )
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
      plannedPublicReplyText: deliv.planned_public_reply_text ?? null,
      messagingEligibilityExpiresAt: deliv.messaging_eligibility_expires_at ?? null,
      continuationGeneration: Number(deliv.continuation_generation || 0),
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
      cooldownUntil: connRes.data.cooldown_until ?? null,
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
      ? ctx.delivery.ruleVersionId
        ? await listImmutableSlugsForRuleVersion(
            ctx.delivery.workspaceId,
            ctx.delivery.ruleVersionId,
            ctx.delivery.ruleId
          )
        : new Map<number, string>()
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
  const effectivePublicReplyText =
    ctx.delivery.plannedPublicReplyText ?? plan.publicReplyText;

  if (
    isCommentTrigger &&
    effectivePublicReplyText &&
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
        effectivePublicReplyText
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
      ? ctx.delivery.ruleVersionId
        ? await listImmutableSlugsForRuleVersion(
            ctx.delivery.workspaceId,
            ctx.delivery.ruleVersionId,
            ctx.delivery.ruleId
          )
        : new Map<number, string>()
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

async function resolveDeliverySlugs(
  ctx: LoadedExecutionContext
): Promise<Map<number, string>> {
  if (!ctx.delivery.ruleId || ctx.response.message.buttons.length === 0) {
    return new Map<number, string>();
  }
  if (ctx.delivery.ruleVersionId) {
    return listImmutableSlugsForRuleVersion(
      ctx.delivery.workspaceId,
      ctx.delivery.ruleVersionId,
      ctx.delivery.ruleId
    );
  }
  return new Map<number, string>();
}

async function deferJobSafely(params: {
  adminDb: ReturnType<typeof createAdminClient>;
  job: LeasedOutboundJobInput;
  workerId: string;
  code: string;
  retryAfterSeconds: number;
  nextAvailableAtIso?: string;
}): Promise<LeasedOutboundJobExecutionResult> {
  const retryAfter = Math.min(Math.max(params.retryAfterSeconds, 5), 3600);
  const nextIso =
    params.nextAvailableAtIso ||
    new Date(Date.now() + retryAfter * 1000).toISOString();

  await params.adminDb.rpc("instadm_reschedule_outbound_rate_limited_v2", {
    p_job_id: params.job.id,
    p_worker_id: params.workerId,
    p_lease_token: params.job.leaseToken,
    p_fence_token: params.job.fenceToken,
    p_next_available_at: nextIso,
    p_max_deferrals: 8,
  });

  return {
    status: "deferred",
    code: params.code,
    retryAfterSeconds: retryAfter,
    nextAvailableAtIso: nextIso,
    queueSettledByRpc: true,
  };
}

async function recordDispatchOutcomeWithLateSave(params: {
  adminDb: ReturnType<typeof createAdminClient>;
  attemptId: string;
  workerId: string;
  leaseToken: string;
  fenceToken: number;
  dispatchResult: ProviderDispatchResult;
  nextDeliveryStatus?: string;
  nextDeliveryStage?: string;
  incrementFollowPrompts: boolean;
  renderedPayload?: Record<string, unknown>;
  isPublicReplyAction?: boolean;
}): Promise<{
  ok: boolean;
  code?: string;
  lateSaved?: boolean;
  deliveryStatus?: string;
  rpcOutcome?: string;
}> {
  const mapped = buildRecordOutcomeRpcFields(params.dispatchResult, {
    nextDeliveryStatus: params.nextDeliveryStatus,
    nextDeliveryStage: params.nextDeliveryStage,
    incrementFollowPrompts: params.incrementFollowPrompts,
    renderedPayload: params.renderedPayload,
    isPublicReplyAction: params.isPublicReplyAction,
    publicReplySentAt:
      params.isPublicReplyAction && params.dispatchResult.ok
        ? new Date().toISOString()
        : undefined,
  });

  const baseArgs = {
    p_attempt_id: params.attemptId,
    p_worker_id: params.workerId,
    p_lease_token: params.leaseToken,
    p_fence_token: params.fenceToken,
    p_provider_outcome: mapped.providerOutcome,
    p_next_delivery_status: mapped.nextDeliveryStatus ?? undefined,
    p_next_delivery_stage: mapped.nextDeliveryStage ?? undefined,
    p_provider_message_id: mapped.providerMessageId ?? undefined,
    p_http_status: mapped.httpStatus ?? undefined,
    p_error_code: mapped.errorCode ?? undefined,
    p_error_subcode: mapped.errorSubcode ?? undefined,
    p_error_message: mapped.errorMessage ?? undefined,
    p_retry_after_seconds: mapped.retryAfterSeconds,
    p_cooldown_seconds: mapped.cooldownSeconds ?? undefined,
    p_increment_follow_prompts: mapped.incrementFollowPrompts,
    p_public_reply_sent_at:
      params.isPublicReplyAction && params.dispatchResult.ok
        ? new Date().toISOString()
        : undefined,
    p_rendered_payload: params.renderedPayload
      ? (params.renderedPayload as Json)
      : undefined,
    p_allow_late_acceptance_save: false,
  };

  const { data, error } = await params.adminDb.rpc(
    "instadm_record_dispatch_outcome",
    baseArgs
  );
  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(
      `RECORD_DISPATCH_OUTCOME_FAILED: ${error?.message || "Unexpected RPC result."}`
    );
  }

  const obj = data as Record<string, unknown>;
  if (obj.ok === true) {
    return {
      ok: true,
      lateSaved: false,
      deliveryStatus:
        typeof obj.delivery_status === "string" ? obj.delivery_status : undefined,
      rpcOutcome: typeof obj.outcome === "string" ? obj.outcome : undefined,
    };
  }

  // Late acceptance save protection: if external send confirmed 200 acceptance just
  // after our lease expired, persist confirmed acceptance safely instead of losing proof!
  if (
    obj.code === "LEASE_FENCE_LOST" &&
    params.dispatchResult.outcome === "confirmed_acceptance"
  ) {
    const { data: lateData, error: lateErr } = await params.adminDb.rpc(
      "instadm_record_dispatch_outcome",
      {
        ...baseArgs,
        p_allow_late_acceptance_save: true,
      }
    );
    if (!lateErr && lateData && typeof lateData === "object" && !Array.isArray(lateData)) {
      const lateObj = lateData as Record<string, unknown>;
      if (lateObj.ok === true) {
        return {
          ok: true,
          lateSaved: true,
          deliveryStatus:
            typeof lateObj.delivery_status === "string"
              ? lateObj.delivery_status
              : undefined,
          rpcOutcome:
            typeof lateObj.outcome === "string" ? lateObj.outcome : undefined,
        };
      }
    }
  }

  return {
    ok: false,
    code: typeof obj.code === "string" ? obj.code : "LEASE_FENCE_LOST",
  };
}

/**
 * Authoritative Phase 7 leased outbound execution engine.
 *
 * Enforces:
 * 1. Fresh DB state, terminal/`OUTCOME_UNKNOWN` locks, cooldowns, and messaging eligibility.
 * 2. Immutable pre-send reservation (`instadm_reserve_outbound_dispatch`) + rolling rate slot.
 * 3. Immediate pre-send killswitch/pause fence (`instadm_mark_dispatch_started`).
 * 4. External HTTP send outside all DB transactions (`dispatchOutboundViaProvider`).
 * 5. Atomic outcome persistence + independent public_reply/early-tap promotion + late-acceptance protection.
 */
export async function executeLeasedOutboundJob(params: {
  job: LeasedOutboundJobInput;
  workerId: string;
  requestOrigin?: string;
  sessionOverride?: ChannelSession;
  providerOverride?: ChannelProvider;
  adminDb?: ReturnType<typeof createAdminClient>;
}): Promise<LeasedOutboundJobExecutionResult> {
  const adminDb = params.adminDb ?? createAdminClient();
  const { job, workerId } = params;
  const ctx = await loadDeliveryExecutionContext(job.deliveryId, adminDb);

  if (!ctx) {
    return {
      status: "completed",
      outcome: "canceled",
      deliveryStatus: "CANCELED",
      deliveryStage: "COMPLETED",
      errorCode: "DELIVERY_NOT_FOUND",
      errorMessage: "Delivery record was removed before dispatch.",
    };
  }

  if (isDeliveryTerminalOrLocked(ctx.delivery.status)) {
    return {
      status: "completed",
      outcome: "already_handled",
      deliveryStatus: ctx.delivery.status,
      deliveryStage: ctx.delivery.stage,
    };
  }

  const cooldownRem = getActiveCooldownRemainingSeconds(ctx.connection.cooldownUntil);
  if (cooldownRem !== null) {
    return deferJobSafely({
      adminDb,
      job,
      workerId,
      code: "ACCOUNT_COOLDOWN_ACTIVE",
      retryAfterSeconds: cooldownRem,
      nextAvailableAtIso: ctx.connection.cooldownUntil ?? undefined,
    });
  }

  if (isMessagingEligibilityExpired(ctx.delivery.messagingEligibilityExpiresAt)) {
    await adminDb
      .from("instadm_deliveries")
      .update({
        status: "EXPIRED",
        stage: "COMPLETED",
        last_error_code: "MESSAGING_ELIGIBILITY_EXPIRED",
        last_error_message: "Messaging eligibility window expired before dispatch.",
        failed_at: new Date().toISOString(),
      })
      .eq("id", ctx.delivery.id)
      .not("status", "in", "(SENT,CANCELED,FAILED,EXPIRED,OUTCOME_UNKNOWN)");

    return {
      status: "failed",
      errorCode: "MESSAGING_ELIGIBILITY_EXPIRED",
      errorMessage: "Messaging eligibility window expired before dispatch.",
      deliveryStatus: "EXPIRED",
    };
  }

  const isPublicReplyJob = job.jobKind === "public_reply";
  if (isPublicReplyJob && ctx.delivery.publicReplySentAt) {
    return {
      status: "completed",
      outcome: "already_handled",
      deliveryStatus: ctx.delivery.status,
      deliveryStage: ctx.delivery.stage,
    };
  }

  if (!isPublicReplyJob) {
    const pre = validateDeliveryPreconditions({
      step: job.jobKind === "postback" ? "postback" : "start",
      deliveryStatus: ctx.delivery.status,
      connectionStatus: ctx.connection.status,
      connectionDisconnectedAt: ctx.connection.disconnectedAt,
      connectionPaused: ctx.connection.isPaused,
      ruleStatus: ctx.rule?.status ?? null,
    });

    if (!pre.proceed) {
      return {
        status: "completed",
        outcome: pre.reason === "ALREADY_HANDLED" ? "already_handled" : "skipped",
        deliveryStatus: ctx.delivery.status,
        deliveryStage: ctx.delivery.stage,
        errorCode: pre.reason,
      };
    }
  } else if (
    ctx.connection.disconnectedAt !== null ||
    ctx.connection.status !== "connected" ||
    ctx.connection.isPaused
  ) {
    return {
      status: "completed",
      outcome: "skipped",
      deliveryStatus: ctx.delivery.status,
      deliveryStage: ctx.delivery.stage,
      errorCode: "CHANNEL_INACTIVE",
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
    return deferJobSafely({
      adminDb,
      job,
      workerId,
      code: cls.code,
      retryAfterSeconds: 60,
    });
  }

  const provider =
    params.providerOverride ??
    resolveInstagramProviderForConnectionMode(ctx.connection.providerMode);
  const effectiveCaps = resolveEffectiveSessionCapabilities(provider, session);
  const isCommentTrigger =
    ctx.delivery.triggerKind === "comment" || ctx.rule?.triggerType === "COMMENT";

  // Build exact action parameters & outbound payload per jobKind
  let dbActionKind: DeliveryActionKind;
  let dispatchKind: ProviderDispatchActionKind;
  let stepTag: string;
  let targetId: string;
  let outboundMessage: OutboundMessagePayload | undefined;
  let publicReplyText: string | undefined;
  let nextDeliveryStatus: string | undefined;
  let nextDeliveryStage: string | undefined;
  let incrementFollowPrompts = false;
  let requireRateSlot = false;
  let scopeKind: "private_reply" | "direct_message" | "public_reply" = "direct_message";

  if (isPublicReplyJob) {
    let textFromAction: string | null = ctx.delivery.plannedPublicReplyText;
    if (!textFromAction && job.actionId) {
      const { data: actionRow } = await adminDb
        .from("instadm_delivery_actions")
        .select("action_payload")
        .eq("id", job.actionId)
        .eq("delivery_id", ctx.delivery.id)
        .maybeSingle();
      if (
        actionRow?.action_payload &&
        typeof actionRow.action_payload === "object" &&
        !Array.isArray(actionRow.action_payload) &&
        typeof (actionRow.action_payload as Record<string, unknown>).text === "string"
      ) {
        textFromAction = String((actionRow.action_payload as Record<string, unknown>).text);
      }
    }
    if (!textFromAction?.trim()) {
      return {
        status: "completed",
        outcome: "canceled",
        deliveryStatus: ctx.delivery.status,
        deliveryStage: ctx.delivery.stage,
        errorCode: "EMPTY_PLANNED_PUBLIC_REPLY",
      };
    }
    dbActionKind = "public_reply";
    dispatchKind = "public_reply";
    stepTag = "public_reply";
    targetId = ctx.delivery.externalEventId;
    publicReplyText = textFromAction.trim();
    requireRateSlot = true;
    scopeKind = "public_reply";
  } else if (job.jobKind === "postback") {
    let effectiveFollower: boolean | null = ctx.contact.isFollower;
    if (ctx.response.followGate.enabled) {
      try {
        const refreshed = await refreshContactFromProvider({
          ctx,
          provider,
          session,
          attemptNumber: job.attemptCount,
          stepTag: `follow_check:${ctx.delivery.followPrompts}`,
        });
        effectiveFollower = refreshed.isFollower;
      } catch (err) {
        const cls = classifyQueueFailure(err);
        if (cls.category === "auth") {
          await markConnectionNeedsReauth({
            workspaceId: ctx.delivery.workspaceId,
            connectionId: ctx.delivery.connectionId,
            errorCode: cls.code,
            errorMessage: cls.message,
          });
          return {
            status: "failed",
            errorCode: cls.code,
            errorMessage: cls.message,
            deliveryStatus: "FAILED",
          };
        }
        if (cls.retryable) {
          return deferJobSafely({
            adminDb,
            job,
            workerId,
            code: cls.code,
            retryAfterSeconds: cls.suggestedDelaySeconds ?? 15,
          });
        }
        effectiveFollower = null;
      }
    }

    const slugsByPosition = await resolveDeliverySlugs(ctx);
    const tapPlan = createTapFollowupPlan({
      deliveryId: ctx.delivery.id,
      channelType: ctx.connection.channelType,
      supportsLinkButtons: effectiveCaps.linkButtons,
      username: ctx.contact.username,
      followPrompts: ctx.delivery.followPrompts,
      isFollower: effectiveFollower,
      response: ctx.response,
      slugsByPosition,
      requestOrigin: params.requestOrigin,
    });

    if (tapPlan.action === "exhausted") {
      await adminDb.rpc("instadm_finish_outbound_job_v2", {
        p_job_id: job.id,
        p_worker_id: workerId,
        p_lease_token: job.leaseToken,
        p_fence_token: job.fenceToken,
        p_outcome: "awaiting_response",
        p_delivery_status: "AWAITING_RESPONSE",
        p_delivery_stage: "AWAITING_FOLLOW",
        p_increment_follow_prompts: false,
        p_error_code: "MAX_FOLLOW_PROMPTS_REACHED",
        p_error_message: "Follow prompt ceiling reached.",
      });
      return {
        status: "completed",
        outcome: "awaiting_response",
        deliveryStatus: "AWAITING_RESPONSE",
        deliveryStage: "AWAITING_FOLLOW",
      };
    }

    dbActionKind = tapPlan.actionKind;
    dispatchKind = "direct_message";
    stepTag = tapPlan.stepTag;
    targetId = ctx.contact.externalId;
    outboundMessage = tapPlan.outboundMessage;
    nextDeliveryStatus = tapPlan.nextDeliveryStatus;
    nextDeliveryStage = tapPlan.nextDeliveryStage;
    incrementFollowPrompts = tapPlan.incrementFollowPrompts;
    requireRateSlot = false;
    scopeKind = "direct_message";
  } else {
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
          attemptNumber: job.attemptCount,
          stepTag: "start_profile",
        });
      } catch {
        // Best-effort profile hydration
      }
    }

    const slugsByPosition = await resolveDeliverySlugs(ctx);
    const startPlan = createInitialDeliveryPlan({
      deliveryId: ctx.delivery.id,
      isCommentTrigger,
      channelType: ctx.connection.channelType,
      username: ctx.contact.username,
      response: ctx.response,
      slugsByPosition,
      requestOrigin: params.requestOrigin,
    });

    dbActionKind = startPlan.actionKind;
    dispatchKind = isCommentTrigger ? "private_reply" : "direct_message";
    stepTag = startPlan.stepTag;
    targetId = isCommentTrigger
      ? ctx.delivery.externalEventId
      : ctx.contact.externalId;
    outboundMessage = startPlan.outboundMessage;
    nextDeliveryStatus = startPlan.nextDeliveryStatus;
    nextDeliveryStage = startPlan.nextDeliveryStage;
    requireRateSlot = isCommentTrigger;
    scopeKind = isCommentTrigger ? "private_reply" : "direct_message";
  }

  const actionPayloadObj: Record<string, unknown> = isPublicReplyJob
    ? { commentId: targetId, text: publicReplyText }
    : { recipientOrCommentId: targetId, message: outboundMessage };

  const requestDigest = computeOutboundRequestDigest({
    providerMode: provider.providerMode,
    connectionId: ctx.delivery.connectionId,
    actionKind: dispatchKind,
    targetId,
    stepTag,
    payload: actionPayloadObj,
  });

  // Step 4: Atomic pre-send durable attempt & rate slot reservation
  const { data: reserveData, error: reserveErr } = await adminDb.rpc(
    "instadm_reserve_outbound_dispatch",
    {
      p_job_id: job.id,
      p_worker_id: workerId,
      p_lease_token: job.leaseToken,
      p_fence_token: job.fenceToken,
      p_action_kind: dbActionKind,
      p_step_tag: stepTag,
      p_action_payload: actionPayloadObj as Json,
      p_request_digest: requestDigest,
      p_scope_kind: scopeKind,
      p_max_per_hour: 750,
      p_require_rate_slot: requireRateSlot,
    }
  );

  if (
    reserveErr ||
    !reserveData ||
    typeof reserveData !== "object" ||
    Array.isArray(reserveData)
  ) {
    throw new Error(
      `RESERVE_DISPATCH_FAILED: ${reserveErr?.message || "Unexpected reservation result."}`
    );
  }

  const resObj = reserveData as Record<string, unknown>;
  if (resObj.rate_limited === true) {
    return deferJobSafely({
      adminDb,
      job,
      workerId,
      code: typeof resObj.code === "string" ? resObj.code : "HOURLY_RATE_LIMIT_REACHED",
      retryAfterSeconds: Number(resObj.retry_after_seconds || 60),
      nextAvailableAtIso:
        typeof resObj.next_slot_at === "string" ? resObj.next_slot_at : undefined,
    });
  }

  if (resObj.reserved !== true) {
    const code = typeof resObj.code === "string" ? resObj.code : "RESERVE_REJECTED";
    if (resObj.defer === true) {
      return deferJobSafely({
        adminDb,
        job,
        workerId,
        code,
        retryAfterSeconds: 60,
      });
    }
    if (code === "LEASE_FENCE_LOST") {
      return { status: "lease_fenced", code };
    }
    if (code === "OUTCOME_UNKNOWN_LOCKED") {
      return {
        status: "outcome_unknown",
        errorCode: code,
        errorMessage: "Delivery locked in OUTCOME_UNKNOWN awaiting operator reconciliation.",
      };
    }
    return {
      status: "completed",
      outcome: "already_handled",
      deliveryStatus: ctx.delivery.status,
      deliveryStage: ctx.delivery.stage,
      actionId: typeof resObj.action_id === "string" ? resObj.action_id : null,
      errorCode: code,
    };
  }

  const attemptId = String(resObj.attempt_id);
  const actionId = typeof resObj.action_id === "string" ? resObj.action_id : null;

  // Step 5: Final pre-send gate ('reserved' -> 'dispatching') right before external API
  const { data: startData, error: startErr } = await adminDb.rpc(
    "instadm_mark_dispatch_started",
    {
      p_attempt_id: attemptId,
      p_worker_id: workerId,
      p_lease_token: job.leaseToken,
      p_fence_token: job.fenceToken,
    }
  );

  if (
    startErr ||
    !startData ||
    typeof startData !== "object" ||
    Array.isArray(startData)
  ) {
    throw new Error(
      `MARK_DISPATCH_STARTED_FAILED: ${startErr?.message || "Unexpected gate response."}`
    );
  }

  const startObj = startData as Record<string, unknown>;
  if (startObj.started !== true) {
    const code = typeof startObj.code === "string" ? startObj.code : "PRE_SEND_ABORTED";
    if (code === "LEASE_FENCE_LOST") {
      return { status: "lease_fenced", code };
    }
    if (code === "DISPATCH_KILLSWITCH_ACTIVE" || code === "AUTOMATION_DISABLED") {
      return deferJobSafely({
        adminDb,
        job,
        workerId,
        code,
        retryAfterSeconds: 60,
      });
    }
    return {
      status: "completed",
      outcome: "skipped",
      deliveryStatus: ctx.delivery.status,
      deliveryStage: ctx.delivery.stage,
      attemptId,
      actionId,
      errorCode: code,
    };
  }

  // Step 6: External HTTP / Sandbox dispatch OUTSIDE any DB transaction
  const dispatchResult = await dispatchOutboundViaProvider(provider, session, {
    actionKind: dispatchKind,
    targetId,
    stepTag,
    message: outboundMessage,
    publicReplyText,
  });

  // Step 7: Authoritative DB outcome persistence + independent unblock + early tap promotion
  const persistRes = await recordDispatchOutcomeWithLateSave({
    adminDb,
    attemptId,
    workerId,
    leaseToken: job.leaseToken,
    fenceToken: job.fenceToken,
    dispatchResult,
    nextDeliveryStatus,
    nextDeliveryStage,
    incrementFollowPrompts,
    renderedPayload: actionPayloadObj,
    isPublicReplyAction: isPublicReplyJob,
  });

  if (dispatchResult.outcome === "auth_failure") {
    await markConnectionNeedsReauth({
      workspaceId: ctx.delivery.workspaceId,
      connectionId: ctx.delivery.connectionId,
      errorCode: dispatchResult.errorCode || "META_AUTH_FAILED",
      errorMessage: dispatchResult.sanitizedSummary,
    });
  }

  if (!persistRes.ok) {
    return {
      status: "lease_fenced",
      code: persistRes.code || "LEASE_FENCE_LOST",
    };
  }

  if (dispatchResult.outcome === "confirmed_acceptance") {
    return {
      status: "completed",
      outcome: nextDeliveryStatus === "AWAITING_RESPONSE" ? "awaiting_response" : "sent",
      deliveryStatus:
        persistRes.deliveryStatus ?? nextDeliveryStatus ?? ctx.delivery.status,
      deliveryStage: nextDeliveryStage ?? ctx.delivery.stage,
      attemptId,
      actionId,
      providerMessageId: dispatchResult.providerMessageId,
      lateAcceptanceSaved: persistRes.lateSaved,
      queueSettledByRpc: true,
    };
  }

  if (dispatchResult.outcome === "outcome_unknown") {
    return {
      status: "outcome_unknown",
      attemptId,
      errorCode: dispatchResult.errorCode || "META_OUTCOME_UNKNOWN",
      errorMessage: dispatchResult.sanitizedSummary,
      queueSettledByRpc: true,
    };
  }

  if (
    (dispatchResult.outcome === "retryable_rejection" ||
      dispatchResult.outcome === "rate_limited") &&
    persistRes.rpcOutcome !== "permanent_failure"
  ) {
    return {
      status: "retry_scheduled",
      attemptId,
      errorCode: dispatchResult.errorCode || "RETRYABLE_REJECTION",
      errorMessage: dispatchResult.sanitizedSummary,
      retryAfterSeconds: dispatchResult.retryAfterSeconds ?? 30,
      queueSettledByRpc: true,
    };
  }

  return {
    status: "failed",
    attemptId,
    errorCode: dispatchResult.errorCode || "PERMANENT_FAILURE",
    errorMessage: dispatchResult.sanitizedSummary,
    deliveryStatus: persistRes.deliveryStatus ?? ctx.delivery.status,
    queueSettledByRpc: true,
  };
}
