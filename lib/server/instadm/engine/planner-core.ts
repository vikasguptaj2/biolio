/**
 * Pure gate precedence, `{username}` rendering, tracked URL button assembly,
 * and postback continuation step planning for Biolio InstaDM deliveries.
 *
 * Uses `import type` only so `node --test` can inject real `conversa-core` and
 * `postback-token` functions directly without Next.js bundler aliases.
 */

import type {
  AutomationResponseDto,
  DbDeliveryStage,
  DbDeliveryStatus,
  DeliveryActionKind,
  GateConfigDto,
} from "../../../instadm/automation-schemas";
import type { OutboundMessagePayload } from "../providers/types";

export const MAX_FOLLOW_PROMPTS = 3;
export const DM_TEXT_SAFE_LIMIT = 640;
export const PUBLIC_REPLY_SAFE_LIMIT = 300;
export const PRIVATE_REPLY_WINDOW_HOURS = 7 * 24;
export const DIRECT_MESSAGE_WINDOW_HOURS = 24;

export interface ActiveGatePlan {
  kind: "opening" | "follow_gate";
  config: GateConfigDto;
  actionKind: Extract<DeliveryActionKind, "opening_dm" | "follow_gate_dm">;
  awaitingStage: Extract<DbDeliveryStage, "AWAITING_OPENING" | "AWAITING_FOLLOW">;
}

export interface PlannerDependencies {
  renderTemplate: (template: string, ctx: { username?: string | null }) => string;
  createPostbackToken: (deliveryId: string, maxLength?: number) => string;
  buildTrackedButtonUrl: (params: {
    slug: string;
    deliveryId: string;
  }) => string;
  randomInt: (maxExclusive: number) => number;
}

export interface InitialStepPlan {
  isGate: boolean;
  actionKind: Extract<
    DeliveryActionKind,
    "opening_dm" | "follow_gate_dm" | "content_dm"
  >;
  stepTag: string;
  nextDeliveryStatus: Extract<DbDeliveryStatus, "AWAITING_RESPONSE" | "SENT">;
  nextDeliveryStage: Extract<
    DbDeliveryStage,
    "AWAITING_OPENING" | "AWAITING_FOLLOW" | "COMPLETED"
  >;
  outboundMessage: OutboundMessagePayload;
  publicReplyText: string | null;
  publicReplyVariantIndex: number | null;
}

export interface CompleteDeliveryDagPlan {
  deliveryId: string;
  primaryActionKind: Extract<
    DeliveryActionKind,
    "opening_dm" | "follow_gate_dm" | "content_dm"
  >;
  primaryStepTag: string;
  primaryPayload: OutboundMessagePayload;
  hasGate: boolean;
  hasFollowGate: boolean;
  finalPayload: OutboundMessagePayload;
  plannedPublicReplyText: string | null;
  plannedPublicReplyVariantIndex: number | null;
  eligibilityExpiresAtIso: string;
}

/**
 * Strips disallowed C0 control bytes from template inputs while keeping tabs/newlines,
 * cleans redundant punctuation spacing when `{username}` is missing, and bounds output length.
 */
export function renderSafeOutboundText(
  template: string,
  username: string | null | undefined,
  renderTemplate: (tpl: string, ctx: { username?: string | null }) => string,
  maxLength = DM_TEXT_SAFE_LIMIT
): string {
  const safeUser =
    typeof username === "string"
      ? username
          .replace(/[\x00-\x1f\x7f]/g, "")
          .replace(/^@+/, "")
          .trim()
          .slice(0, 64) || null
      : null;

  const safeTemplate = String(template || "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  const rendered = renderTemplate(safeTemplate, { username: safeUser })
    .replace(/\s+([,!?])/g, "$1")
    .trim();

  return rendered.slice(0, Math.max(1, maxLength)).trim();
}

/**
 * Computes conservative provider messaging eligibility window:
 * - Comment triggers -> 7-day Private Reply limit from comment creation.
 * - Direct messages / story replies -> 24-hour customer messaging window from event.
 */
export function computeMessagingEligibilityExpiresAt(params: {
  triggerKind: "comment" | "message" | "story_reply";
  occurredAtIso?: string | null;
}): string {
  const baseMs = params.occurredAtIso ? Date.parse(params.occurredAtIso) : Number.NaN;
  const startMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const hours =
    params.triggerKind === "comment"
      ? PRIVATE_REPLY_WINDOW_HOURS
      : DIRECT_MESSAGE_WINDOW_HOURS;
  return new Date(startMs + hours * 60 * 60 * 1000).toISOString();
}

export type TapFollowupPlan =
  | { action: "exhausted" }
  | {
      action: "reprompt_follow";
      actionKind: "follow_gate_dm";
      stepTag: string;
      nextDeliveryStatus: "AWAITING_RESPONSE";
      nextDeliveryStage: "AWAITING_FOLLOW";
      incrementFollowPrompts: true;
      outboundMessage: OutboundMessagePayload;
    }
  | {
      action: "send_content";
      actionKind: "content_dm";
      stepTag: "content";
      nextDeliveryStatus: "SENT";
      nextDeliveryStage: "COMPLETED";
      incrementFollowPrompts: false;
      outboundMessage: OutboundMessagePayload;
    };

/**
 * Precedence: opening gate > follow gate > content.
 */
export function resolveActiveGate(
  response: AutomationResponseDto
): ActiveGatePlan | null {
  if (response.opening.enabled) {
    return {
      kind: "opening",
      config: response.opening,
      actionKind: "opening_dm",
      awaitingStage: "AWAITING_OPENING",
    };
  }
  if (response.followGate.enabled) {
    return {
      kind: "follow_gate",
      config: response.followGate,
      actionKind: "follow_gate_dm",
      awaitingStage: "AWAITING_FOLLOW",
    };
  }
  return null;
}

export function responseMentionsUsername(
  response: AutomationResponseDto
): boolean {
  return [
    response.message.text,
    response.opening.text,
    response.followGate.text,
    ...response.publicReply.variants,
  ].some((text) => typeof text === "string" && text.includes("{username}"));
}

export function buildGateMessage(
  params: {
    deliveryId: string;
    username: string | null;
    gate: Pick<GateConfigDto, "text" | "buttonLabel">;
    postbackPayloadLimit: number;
  },
  deps: Pick<PlannerDependencies, "renderTemplate" | "createPostbackToken">
): OutboundMessagePayload {
  return {
    text: renderSafeOutboundText(
      params.gate.text,
      params.username,
      deps.renderTemplate,
      DM_TEXT_SAFE_LIMIT
    ),
    buttons: [
      {
        type: "postback",
        label: params.gate.buttonLabel.trim().slice(0, 20),
        payload: deps.createPostbackToken(
          params.deliveryId,
          params.postbackPayloadLimit
        ),
      },
    ],
  };
}

export function buildContentMessage(
  params: {
    deliveryId: string;
    username: string | null;
    response: AutomationResponseDto;
    slugsByPosition: ReadonlyMap<number, string>;
    supportsLinkButtons?: boolean;
  },
  deps: Pick<PlannerDependencies, "renderTemplate" | "buildTrackedButtonUrl">
): OutboundMessagePayload {
  const baseText = renderSafeOutboundText(
    params.response.message.text,
    params.username,
    deps.renderTemplate,
    DM_TEXT_SAFE_LIMIT
  );

  const linkButtons = params.response.message.buttons.slice(0, 3).map((button, position) => {
    const slug = params.slugsByPosition.get(position);
    return {
      type: "web_url" as const,
      label: button.label.trim().slice(0, 20),
      url: slug
        ? deps.buildTrackedButtonUrl({ slug, deliveryId: params.deliveryId })
        : button.url,
    };
  });

  if (params.supportsLinkButtons === false && linkButtons.length > 0) {
    const linkLines = linkButtons.map((b) => `${b.label}: ${b.url}`).join("\n");
    const combined = `${baseText}\n\n${linkLines}`.slice(0, DM_TEXT_SAFE_LIMIT).trim();
    return { text: combined, buttons: [] };
  }

  return {
    text: baseText,
    buttons: linkButtons,
  };
}

export function pickPublicReplyVariant(
  params: {
    response: AutomationResponseDto;
    username: string | null;
  },
  deps: Pick<PlannerDependencies, "renderTemplate" | "randomInt">
): { text: string | null; variantIndex: number | null } {
  if (!params.response.publicReply.enabled) {
    return { text: null, variantIndex: null };
  }
  const variants = params.response.publicReply.variants;
  if (!Array.isArray(variants) || variants.length === 0) {
    return { text: null, variantIndex: null };
  }
  const index =
    variants.length === 1
      ? 0
      : Math.min(Math.max(deps.randomInt(variants.length), 0), variants.length - 1);
  const picked = variants[index] ?? "";
  const rendered = renderSafeOutboundText(
    picked,
    params.username,
    deps.renderTemplate,
    PUBLIC_REPLY_SAFE_LIMIT
  );
  return rendered ? { text: rendered, variantIndex: index } : { text: null, variantIndex: null };
}

export function pickPublicReplyText(
  params: {
    response: AutomationResponseDto;
    username: string | null;
  },
  deps: Pick<PlannerDependencies, "renderTemplate" | "randomInt">
): string | null {
  return pickPublicReplyVariant(params, deps).text;
}

export function planInitialDeliveryStep(
  params: {
    deliveryId: string;
    isCommentTrigger: boolean;
    username: string | null;
    response: AutomationResponseDto;
    slugsByPosition: ReadonlyMap<number, string>;
    postbackPayloadLimit: number;
    supportsLinkButtons?: boolean;
  },
  deps: PlannerDependencies
): InitialStepPlan {
  const gate = resolveActiveGate(params.response);
  const publicReplyPick = params.isCommentTrigger
    ? pickPublicReplyVariant(
        { response: params.response, username: params.username },
        deps
      )
    : { text: null, variantIndex: null };

  if (gate) {
    return {
      isGate: true,
      actionKind: gate.actionKind,
      stepTag: gate.kind === "opening" ? "opening" : "follow_gate",
      nextDeliveryStatus: "AWAITING_RESPONSE",
      nextDeliveryStage: gate.awaitingStage,
      outboundMessage: buildGateMessage(
        {
          deliveryId: params.deliveryId,
          username: params.username,
          gate: gate.config,
          postbackPayloadLimit: params.postbackPayloadLimit,
        },
        deps
      ),
      publicReplyText: publicReplyPick.text,
      publicReplyVariantIndex: publicReplyPick.variantIndex,
    };
  }

  return {
    isGate: false,
    actionKind: "content_dm",
    stepTag: "start",
    nextDeliveryStatus: "SENT",
    nextDeliveryStage: "COMPLETED",
    outboundMessage: buildContentMessage(
      {
        deliveryId: params.deliveryId,
        username: params.username,
        response: params.response,
        slugsByPosition: params.slugsByPosition,
        supportsLinkButtons: params.supportsLinkButtons,
      },
      deps
    ),
    publicReplyText: publicReplyPick.text,
    publicReplyVariantIndex: publicReplyPick.variantIndex,
  };
}

/**
 * Plans the complete immutable delivery DAG before persistence so retries never
 * re-pick random public replies or rewrite tracked links after rule edits.
 */
export function planCompleteDeliveryDag(
  params: {
    deliveryId: string;
    triggerKind: "comment" | "message" | "story_reply";
    occurredAtIso?: string | null;
    username: string | null;
    response: AutomationResponseDto;
    slugsByPosition: ReadonlyMap<number, string>;
    postbackPayloadLimit: number;
    supportsLinkButtons?: boolean;
  },
  deps: PlannerDependencies
): CompleteDeliveryDagPlan {
  const initial = planInitialDeliveryStep(
    {
      deliveryId: params.deliveryId,
      isCommentTrigger: params.triggerKind === "comment",
      username: params.username,
      response: params.response,
      slugsByPosition: params.slugsByPosition,
      postbackPayloadLimit: params.postbackPayloadLimit,
      supportsLinkButtons: params.supportsLinkButtons,
    },
    deps
  );

  const finalPayload = initial.isGate
    ? buildContentMessage(
        {
          deliveryId: params.deliveryId,
          username: params.username,
          response: params.response,
          slugsByPosition: params.slugsByPosition,
          supportsLinkButtons: params.supportsLinkButtons,
        },
        deps
      )
    : initial.outboundMessage;

  return {
    deliveryId: params.deliveryId,
    primaryActionKind: initial.actionKind,
    primaryStepTag: initial.stepTag,
    primaryPayload: initial.outboundMessage,
    hasGate: initial.isGate,
    hasFollowGate: params.response.followGate.enabled,
    finalPayload,
    plannedPublicReplyText: initial.publicReplyText,
    plannedPublicReplyVariantIndex: initial.publicReplyVariantIndex,
    eligibilityExpiresAtIso: computeMessagingEligibilityExpiresAt({
      triggerKind: params.triggerKind,
      occurredAtIso: params.occurredAtIso,
    }),
  };
}

/**
 * Plans the response after a contact taps an interactive gate button:
 * - `followGate.enabled && isFollower === false` re-prompts up to MAX_FOLLOW_PROMPTS (3).
 * - `isFollower === true` or `isFollower === null` (fail-open unknown check) sends content.
 */
export function planFollowupAfterTap(
  params: {
    deliveryId: string;
    username: string | null;
    followPrompts: number;
    isFollower: boolean | null;
    response: AutomationResponseDto;
    slugsByPosition: ReadonlyMap<number, string>;
    postbackPayloadLimit: number;
    supportsLinkButtons?: boolean;
  },
  deps: Omit<PlannerDependencies, "randomInt">
): TapFollowupPlan {
  if (params.response.followGate.enabled && params.isFollower === false) {
    if (params.followPrompts >= MAX_FOLLOW_PROMPTS) {
      return { action: "exhausted" };
    }
    return {
      action: "reprompt_follow",
      actionKind: "follow_gate_dm",
      stepTag: `prompt:${params.followPrompts}`,
      nextDeliveryStatus: "AWAITING_RESPONSE",
      nextDeliveryStage: "AWAITING_FOLLOW",
      incrementFollowPrompts: true,
      outboundMessage: buildGateMessage(
        {
          deliveryId: params.deliveryId,
          username: params.username,
          gate: params.response.followGate,
          postbackPayloadLimit: params.postbackPayloadLimit,
        },
        deps
      ),
    };
  }

  return {
    action: "send_content",
    actionKind: "content_dm",
    stepTag: "content",
    nextDeliveryStatus: "SENT",
    nextDeliveryStage: "COMPLETED",
    incrementFollowPrompts: false,
    outboundMessage: buildContentMessage(
      {
        deliveryId: params.deliveryId,
        username: params.username,
        response: params.response,
        slugsByPosition: params.slugsByPosition,
        supportsLinkButtons: params.supportsLinkButtons,
      },
      deps
    ),
  };
}
