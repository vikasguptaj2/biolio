import "server-only";
import { randomInt } from "node:crypto";
import type { AutomationResponseDto } from "@/lib/instadm/automation-schemas";
import {
  MAX_FOLLOW_PROMPTS,
  planFollowupAfterTap,
  planInitialDeliveryStep,
  resolveActiveGate,
  responseMentionsUsername,
  type InitialStepPlan,
  type PlannerDependencies,
  type TapFollowupPlan,
} from "@/lib/server/instadm/engine/planner-core";
import { createPostbackToken } from "@/lib/server/instadm/engine/postback-token";
import { buildPublicTrackedButtonUrl } from "@/lib/server/instadm/links/tracked-links";
import {
  CONVERSA_CHANNEL_CAPABILITIES,
  renderConversaTemplate,
} from "@/lib/server/instagram/conversa-core";

export { MAX_FOLLOW_PROMPTS, resolveActiveGate, responseMentionsUsername };

function buildRuntimePlannerDeps(
  requestOrigin?: string
): PlannerDependencies {
  return {
    renderTemplate: (template, ctx) => renderConversaTemplate(template, ctx),
    createPostbackToken: (deliveryId, maxLength) =>
      createPostbackToken(deliveryId, maxLength),
    buildTrackedButtonUrl: ({ slug, deliveryId }) =>
      buildPublicTrackedButtonUrl({ slug, deliveryId, requestOrigin }),
    randomInt: (maxExclusive) =>
      maxExclusive > 1 ? randomInt(maxExclusive) : 0,
  };
}

export function createInitialDeliveryPlan(params: {
  deliveryId: string;
  isCommentTrigger: boolean;
  channelType?: "instagram" | "tiktok";
  username: string | null;
  response: AutomationResponseDto;
  slugsByPosition: ReadonlyMap<number, string>;
  requestOrigin?: string;
}): InitialStepPlan {
  const cap =
    params.channelType === "tiktok"
      ? CONVERSA_CHANNEL_CAPABILITIES.TIKTOK
      : CONVERSA_CHANNEL_CAPABILITIES.INSTAGRAM;

  return planInitialDeliveryStep(
    {
      deliveryId: params.deliveryId,
      isCommentTrigger: params.isCommentTrigger,
      username: params.username,
      response: params.response,
      slugsByPosition: params.slugsByPosition,
      postbackPayloadLimit: cap.postbackPayloadLength,
    },
    buildRuntimePlannerDeps(params.requestOrigin)
  );
}

export function createTapFollowupPlan(params: {
  deliveryId: string;
  channelType?: "instagram" | "tiktok";
  username: string | null;
  followPrompts: number;
  isFollower: boolean | null;
  response: AutomationResponseDto;
  slugsByPosition: ReadonlyMap<number, string>;
  requestOrigin?: string;
}): TapFollowupPlan {
  const cap =
    params.channelType === "tiktok"
      ? CONVERSA_CHANNEL_CAPABILITIES.TIKTOK
      : CONVERSA_CHANNEL_CAPABILITIES.INSTAGRAM;

  return planFollowupAfterTap(
    {
      deliveryId: params.deliveryId,
      username: params.username,
      followPrompts: params.followPrompts,
      isFollower: params.isFollower,
      response: params.response,
      slugsByPosition: params.slugsByPosition,
      postbackPayloadLimit: cap.postbackPayloadLength,
    },
    buildRuntimePlannerDeps(params.requestOrigin)
  );
}
