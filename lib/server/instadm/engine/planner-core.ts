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
    text: deps.renderTemplate(params.gate.text, { username: params.username }),
    buttons: [
      {
        type: "postback",
        label: params.gate.buttonLabel,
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
  },
  deps: Pick<PlannerDependencies, "renderTemplate" | "buildTrackedButtonUrl">
): OutboundMessagePayload {
  return {
    text: deps.renderTemplate(params.response.message.text, {
      username: params.username,
    }),
    buttons: params.response.message.buttons.map((button, position) => {
      const slug = params.slugsByPosition.get(position);
      return {
        type: "web_url",
        label: button.label,
        url: slug
          ? deps.buildTrackedButtonUrl({ slug, deliveryId: params.deliveryId })
          : button.url,
      };
    }),
  };
}

export function pickPublicReplyText(
  params: {
    response: AutomationResponseDto;
    username: string | null;
  },
  deps: Pick<PlannerDependencies, "renderTemplate" | "randomInt">
): string | null {
  if (!params.response.publicReply.enabled) return null;
  const variants = params.response.publicReply.variants;
  if (!Array.isArray(variants) || variants.length === 0) return null;
  const index =
    variants.length === 1
      ? 0
      : Math.min(Math.max(deps.randomInt(variants.length), 0), variants.length - 1);
  const picked = variants[index] ?? "";
  const rendered = deps.renderTemplate(picked, { username: params.username });
  return rendered ? rendered : null;
}

export function planInitialDeliveryStep(
  params: {
    deliveryId: string;
    isCommentTrigger: boolean;
    username: string | null;
    response: AutomationResponseDto;
    slugsByPosition: ReadonlyMap<number, string>;
    postbackPayloadLimit: number;
  },
  deps: PlannerDependencies
): InitialStepPlan {
  const gate = resolveActiveGate(params.response);
  const publicReplyText = params.isCommentTrigger
    ? pickPublicReplyText(
        { response: params.response, username: params.username },
        deps
      )
    : null;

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
      publicReplyText,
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
      },
      deps
    ),
    publicReplyText,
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
      },
      deps
    ),
  };
}
