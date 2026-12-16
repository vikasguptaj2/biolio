import type { InstadmFlagsSnapshot } from "../../../instadm/policy-core";

export interface WebhookIngestionFlagsSnapshot extends InstadmFlagsSnapshot {
  instagramWebhookIngestionEnabled: boolean;
}

export interface WebhookIngressPolicyInput {
  flagsLoaded: boolean;
  flags: WebhookIngestionFlagsSnapshot;
  nodeEnv: string;
  automationPaused: boolean;
  instadmModeRaw: string;
  liveAutomationEnabled: boolean;
}

export type WebhookIngressPolicyDecision =
  | {
      allowed: true;
      mode: "live";
      status: "enabled";
      reason: null;
    }
  | {
      allowed: false;
      status: "paused_by_killswitch" | "paused_live_ingestion" | "flags_unavailable";
      reason: string;
    };

export type OutboundDispatchPolicyDecision =
  | {
      allowed: true;
      mode: "sandbox" | "live";
      reason: null;
    }
  | {
      allowed: false;
      code:
        | "FEATURE_PAUSED"
        | "KILLSWITCH_ACTIVE"
        | "AUTOMATION_DISABLED"
        | "LIVE_MODE_LOCKED";
      reason: string;
    };

/**
 * Evaluates Control 2 (Live Meta Webhook Ingestion via POST /api/webhooks/instagram)
 * cleanly apart from Control 1 (Meta GET verification) and Control 5 (live outbound
 * reply dispatch). Returns fail-closed pause statuses while keeping webhook HTTP
 * responses fast (HTTP 200 acknowledgement when verified and intentionally paused).
 */
export function evaluateLiveWebhookIngestionPolicy(
  input: WebhookIngressPolicyInput
): WebhookIngressPolicyDecision {
  if (!input.flagsLoaded) {
    return {
      allowed: false,
      status: "flags_unavailable",
      reason: "Feature flags could not be loaded safely; webhook ingestion paused fail-closed.",
    };
  }

  if (
    input.flags.instadmGlobalKillswitch ||
    input.flags.instagramWebhooksKillswitch
  ) {
    return {
      allowed: false,
      status: "paused_by_killswitch",
      reason: "Instagram webhook ingestion is paused by platform killswitch.",
    };
  }

  if (input.instadmModeRaw === "disabled") {
    return {
      allowed: false,
      status: "paused_live_ingestion",
      reason: "Biolio InstaDM operating mode is disabled.",
    };
  }

  if (input.automationPaused || !input.flags.instagramWebhookIngestionEnabled) {
    return {
      allowed: false,
      status: "paused_live_ingestion",
      reason:
        "Live webhook ingestion is currently paused while Biolio Bio V1.0 pilot guardrails remain active.",
    };
  }

  return {
    allowed: true,
    mode: "live",
    status: "enabled",
    reason: null,
  };
}

/**
 * Evaluates Control 3 (Sandbox Simulated Ingestion via creator workspace API).
 */
export function evaluateSandboxWebhookIngestionPolicy(input: {
  flagsLoaded: boolean;
  flags: InstadmFlagsSnapshot;
}): { allowed: boolean; code: string | null; reason: string | null } {
  if (!input.flagsLoaded) {
    return {
      allowed: false,
      code: "AUTHORIZATION_UNAVAILABLE",
      reason: "Feature flags could not be loaded safely.",
    };
  }
  if (input.flags.instadmGlobalKillswitch) {
    return {
      allowed: false,
      code: "KILLSWITCH_ACTIVE",
      reason: "Biolio InstaDM is paused globally by administrator killswitch.",
    };
  }
  if (!input.flags.instadmSandboxEnabled) {
    return {
      allowed: false,
      code: "SANDBOX_DISABLED",
      reason: "Sandbox mode is currently disabled by platform configuration.",
    };
  }
  return { allowed: true, code: null, reason: null };
}

/**
 * Evaluates Control 5 (Live/Sandbox Outbound Automation Dispatch).
 * Live dispatch stays unconditionally locked while `automationPaused`,
 * `!liveAutomationEnabled`, `!feature.instagram_automation_enabled`, or killswitch holds.
 */
export function evaluateOutboundDispatchPolicy(
  input: Omit<WebhookIngressPolicyInput, "flags"> & {
    flags: InstadmFlagsSnapshot;
    targetMode: "live" | "sandbox";
  }
): OutboundDispatchPolicyDecision {
  if (
    !input.flagsLoaded ||
    input.flags.instadmGlobalKillswitch ||
    input.flags.automationDispatchKillswitch
  ) {
    return {
      allowed: false,
      code: "KILLSWITCH_ACTIVE",
      reason: "Outbound automation dispatch is paused by platform killswitch.",
    };
  }

  if (input.targetMode === "live") {
    if (input.automationPaused) {
      return {
        allowed: false,
        code: "FEATURE_PAUSED",
        reason: "Live Instagram automation remains paused in Biolio Bio V1.0.",
      };
    }
    if (!input.liveAutomationEnabled || !input.flags.instagramAutomationEnabled) {
      return {
        allowed: false,
        code: "LIVE_MODE_LOCKED",
        reason: "Live outbound Instagram automation is disabled until launch authorization.",
      };
    }
    return { allowed: true, mode: "live", reason: null };
  }

  if (!input.flags.instadmSandboxEnabled) {
    return {
      allowed: false,
      code: "AUTOMATION_DISABLED",
      reason: "Sandbox automation is disabled by platform configuration.",
    };
  }
  return { allowed: true, mode: "sandbox", reason: null };
}
