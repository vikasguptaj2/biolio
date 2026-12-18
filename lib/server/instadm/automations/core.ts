/**
 * Pure serialization, response-config reconstruction, channel compatibility
 * checks, and rule version helpers for Biolio InstaDM automations.
 *
 * Uses `import type` only so `node --test` and Next.js share exact parity.
 */

import type {
  AutomationDto,
  AutomationResponseDto,
  AutomationRuleVersionDto,
  AutomationStatsDto,
  AutomationStatusDto,
  MatchModeDto,
  PostScopeDto,
  TrackedLinkDto,
  TriggerTypeDto,
} from "../../../instadm/automation-schemas";

export const EMPTY_AUTOMATION_STATS: AutomationStatsDto = {
  triggered: 0,
  sent: 0,
  failed: 0,
  clicks: 0,
};

export interface AutomationRuleRowLike {
  id: string;
  workspace_id: string;
  instagram_connection_id: string;
  name: string;
  status: string;
  trigger_type: string;
  post_scope: string;
  target_media_id?: string | null;
  target_media_ids?: string[] | null;
  buffer_post_id?: string | null;
  match_mode?: string | null;
  conversa_match_mode?: string | null;
  keywords?: string[] | null;
  whole_word?: boolean | null;
  once_per_contact?: boolean | null;
  priority?: number | null;
  current_version_id?: string | null;
  armed_at?: string | null;
  scope_resolved_at?: string | null;
  private_message_template?: string | null;
  cta_button_label?: string | null;
  destination_url?: string | null;
  send_public_reply?: boolean | null;
  public_reply_template?: string | null;
  response_config?: unknown;
  created_at: string;
  updated_at: string;
}

export interface RuleVersionRowLike {
  id: string;
  version_number: number;
  trigger_type: string;
  post_scope: string;
  match_mode: string;
  keywords?: string[] | null;
  whole_word: boolean;
  once_per_contact: boolean;
  response_config?: unknown;
  created_at: string;
}

function asAutomationStatus(raw: string): AutomationStatusDto {
  const upper = String(raw || "DRAFT").toUpperCase();
  if (upper === "ACTIVE" || upper === "PAUSED") return upper;
  return "DRAFT";
}

function asTriggerType(raw: string): TriggerTypeDto {
  return String(raw || "COMMENT").toUpperCase() === "MESSAGE" ? "MESSAGE" : "COMMENT";
}

function asPostScope(raw: string): PostScopeDto {
  const upper = String(raw || "ANY").toUpperCase();
  if (upper === "SPECIFIC" || upper === "NEXT_POST" || upper === "BUFFER_POST") {
    return upper;
  }
  return "ANY";
}

function asMatchMode(
  conversaMode: string | null | undefined,
  legacyMode: string | null | undefined
): MatchModeDto {
  const c = String(conversaMode || "").toUpperCase();
  if (c === "ANYTHING") return "ANYTHING";
  if (c === "KEYWORDS") return "KEYWORDS";
  return String(legacyMode || "") === "all_comments" ? "ANYTHING" : "KEYWORDS";
}

function normalizeGate(raw: unknown): {
  enabled: boolean;
  text: string;
  buttonLabel: string;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { enabled: false, text: "", buttonLabel: "" };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: obj.enabled === true,
    text: typeof obj.text === "string" ? obj.text : "",
    buttonLabel: typeof obj.buttonLabel === "string" ? obj.buttonLabel : "",
  };
}

export function normalizeStoredAutomationResponse(
  rawConfig: unknown,
  legacyFallback?: {
    privateMessageTemplate?: string | null;
    ctaButtonLabel?: string | null;
    destinationUrl?: string | null;
    sendPublicReply?: boolean | null;
    publicReplyTemplate?: string | null;
  }
): AutomationResponseDto {
  const obj =
    rawConfig && typeof rawConfig === "object" && !Array.isArray(rawConfig)
      ? (rawConfig as Record<string, unknown>)
      : {};

  const rawMsg =
    obj.message && typeof obj.message === "object" && !Array.isArray(obj.message)
      ? (obj.message as Record<string, unknown>)
      : null;

  const hasModernMsg = Boolean(rawMsg && typeof rawMsg.text === "string");
  const msgText = hasModernMsg
    ? String(rawMsg?.text || "")
    : String(legacyFallback?.privateMessageTemplate || "");

  const buttons: Array<{ label: string; url: string }> = [];
  if (rawMsg && Array.isArray(rawMsg.buttons)) {
    for (const item of rawMsg.buttons) {
      if (
        item &&
        typeof item === "object" &&
        !Array.isArray(item) &&
        typeof (item as Record<string, unknown>).label === "string" &&
        typeof (item as Record<string, unknown>).url === "string"
      ) {
        buttons.push({
          label: String((item as Record<string, unknown>).label),
          url: String((item as Record<string, unknown>).url),
        });
      }
    }
  } else if (
    !hasModernMsg &&
    legacyFallback?.ctaButtonLabel &&
    legacyFallback?.destinationUrl
  ) {
    buttons.push({
      label: legacyFallback.ctaButtonLabel,
      url: legacyFallback.destinationUrl,
    });
  }

  const rawPub =
    obj.publicReply &&
    typeof obj.publicReply === "object" &&
    !Array.isArray(obj.publicReply)
      ? (obj.publicReply as Record<string, unknown>)
      : null;

  const pubEnabled = rawPub
    ? rawPub.enabled === true
    : legacyFallback?.sendPublicReply === true;

  const variants: string[] = [];
  if (rawPub && Array.isArray(rawPub.variants)) {
    for (const v of rawPub.variants) {
      if (typeof v === "string" && v.trim()) {
        variants.push(v);
      }
    }
  } else if (!rawPub && pubEnabled && legacyFallback?.publicReplyTemplate) {
    variants.push(legacyFallback.publicReplyTemplate);
  }

  return {
    publicReply: { enabled: pubEnabled, variants },
    message: { text: msgText, buttons },
    opening: normalizeGate(obj.opening),
    followGate: normalizeGate(obj.followGate),
  };
}

export function parseAutomationRowToDto(
  row: AutomationRuleRowLike,
  options?: {
    stats?: AutomationStatsDto;
    trackedLinks?: TrackedLinkDto[];
  }
): AutomationDto {
  const targetMediaIds =
    Array.isArray(row.target_media_ids) && row.target_media_ids.length > 0
      ? [...row.target_media_ids]
      : row.target_media_id
        ? [row.target_media_id]
        : [];

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    channelId: row.instagram_connection_id,
    name: row.name,
    status: asAutomationStatus(row.status),
    triggerType: asTriggerType(row.trigger_type),
    postScope: asPostScope(row.post_scope),
    mediaIds: [...targetMediaIds],
    targetMediaIds,
    bufferPostId: row.buffer_post_id ?? null,
    matchMode: asMatchMode(row.conversa_match_mode, row.match_mode),
    keywords: Array.isArray(row.keywords) ? [...row.keywords] : [],
    wholeWord: row.whole_word ?? true,
    oncePerContact: row.once_per_contact ?? true,
    priority: typeof row.priority === "number" ? row.priority : 100,
    currentVersionId: row.current_version_id ?? null,
    armedAt: row.armed_at ?? null,
    scopeResolvedAt: row.scope_resolved_at ?? null,
    response: normalizeStoredAutomationResponse(row.response_config, {
      privateMessageTemplate: row.private_message_template,
      ctaButtonLabel: row.cta_button_label,
      destinationUrl: row.destination_url,
      sendPublicReply: row.send_public_reply,
      publicReplyTemplate: row.public_reply_template,
    }),
    stats: options?.stats ? { ...options.stats } : { ...EMPTY_AUTOMATION_STATS },
    ...(options?.trackedLinks ? { trackedLinks: options.trackedLinks } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function parseRuleVersionRowToDto(
  row: RuleVersionRowLike
): AutomationRuleVersionDto {
  return {
    id: row.id,
    versionNumber: Number(row.version_number),
    triggerType: asTriggerType(row.trigger_type),
    postScope: asPostScope(row.post_scope),
    matchMode: row.match_mode === "ANYTHING" ? "ANYTHING" : "KEYWORDS",
    keywords: Array.isArray(row.keywords) ? [...row.keywords] : [],
    wholeWord: row.whole_word,
    oncePerContact: row.once_per_contact,
    response: normalizeStoredAutomationResponse(row.response_config),
    createdAt: row.created_at,
  };
}

export function normalizeStatsRpcResult(
  rawStatsArray: unknown
): Map<string, AutomationStatsDto> {
  const map = new Map<string, AutomationStatsDto>();
  if (!Array.isArray(rawStatsArray)) return map;
  for (const item of rawStatsArray) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const ruleId = typeof obj.rule_id === "string" ? obj.rule_id : null;
    if (!ruleId) continue;
    map.set(ruleId, {
      triggered: Number(obj.triggered || 0),
      sent: Number(obj.sent || 0),
      failed: Number(obj.failed || 0),
      clicks: Number(obj.clicks || 0),
    });
  }
  return map;
}

export function validateChannelCompatibilityForAutomation(params: {
  channel: {
    id: string;
    workspace_id: string;
    channel_type: string;
    provider_mode: string;
    status: string;
    disconnected_at: string | null;
  } | null;
  expectedWorkspaceId: string;
  triggerType: TriggerTypeDto;
  commentTriggersSupported: boolean;
}):
  | { ok: true }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      fields?: Record<string, string[]>;
    } {
  if (
    !params.channel ||
    params.channel.workspace_id !== params.expectedWorkspaceId ||
    params.channel.disconnected_at !== null ||
    params.channel.status === "not_connected"
  ) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Selected Instagram channel does not belong to this workspace or is disconnected.",
      fields: { channelId: ["not_found"] },
    };
  }

  if (params.triggerType === "COMMENT" && !params.commentTriggersSupported) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_FAILED",
      message: "Selected channel does not support comment triggers.",
      fields: { triggerType: ["not_supported_by_channel"] },
    };
  }

  return { ok: true };
}
