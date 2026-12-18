/**
 * Pure TypeScript DTOs, draft helpers, query parsers, and UI field-constraint
 * metadata for Biolio InstaDM Phase 6 automations, deliveries, contacts, links,
 * Buffer scheduling, and analytics.
 *
 * Kept strictly pure (`import type` only, zero server-only or Node builtins)
 * so Next.js client components, API routes, and `node --test` share one contract.
 */

import type {
  ConversaAutomationResponse,
  ConversaAutomationStatus,
  ConversaChannelStatus,
  ConversaChannelType,
  ConversaDeliveryStatus,
  ConversaLinkButton,
  ConversaMatchMode,
  ConversaPostScope,
  ConversaTriggerType,
} from "../server/instagram/conversa-core";

export const AUTOMATION_FIELD_LIMITS = {
  keywordsPerAutomation: 20,
  keywordLength: 50,
  publicReplyVariants: 5,
  publicReplyLength: 300,
  dmTextLength: 640,
  dmButtons: 3,
  buttonLabelLength: 20,
  urlLength: 2000,
  mediaIdsPerAutomation: 20,
  automationNameLength: 80,
} as const;

export type AutomationStatusDto = ConversaAutomationStatus;
export type TriggerTypeDto = ConversaTriggerType;
export type PostScopeDto = ConversaPostScope;
export type MatchModeDto = ConversaMatchMode;
export type ChannelTypeDto = ConversaChannelType;
export type ChannelStatusDto = ConversaChannelStatus;
export type DisplayDeliveryStatusDto = ConversaDeliveryStatus;

export type DbDeliveryStatus =
  | "PLANNED"
  | "QUEUED"
  | "PROCESSING"
  | "AWAITING_RESPONSE"
  | "SENT"
  | "SUPPRESSED"
  | "FAILED"
  | "EXPIRED"
  | "OUTCOME_UNKNOWN"
  | "SKIPPED"
  | "CANCELED";

export type DbDeliveryStage =
  | "PENDING"
  | "AWAITING_OPENING"
  | "AWAITING_FOLLOW"
  | "CONTENT_PENDING"
  | "COMPLETED";

export type DeliveryTriggerKind =
  | "comment"
  | "message"
  | "story_reply"
  | "postback";

export type DeliveryActionKind =
  | "opening_dm"
  | "follow_check"
  | "follow_gate_dm"
  | "content_dm"
  | "public_reply";

export type DeliveryActionOutcome =
  | "in_flight"
  | "accepted"
  | "transient_error"
  | "permanent_error"
  | "outcome_unknown"
  | "rate_limited";

export type ProviderModeFilter = "live" | "sandbox";

export type LinkButtonDto = ConversaLinkButton;

export interface GateConfigDto {
  enabled: boolean;
  text: string;
  buttonLabel: string;
}

export interface PublicReplyConfigDto {
  enabled: boolean;
  variants: string[];
}

export type AutomationResponseDto = ConversaAutomationResponse;

export interface AutomationStatsDto {
  triggered: number;
  sent: number;
  failed: number;
  clicks: number;
}

export interface TrackedLinkDto {
  id: string;
  position: number;
  slug: string;
  label: string;
  destinationUrl: string;
  shortPath: string;
  clickCount?: number;
}

export interface AutomationRuleVersionDto {
  id: string;
  versionNumber: number;
  triggerType: TriggerTypeDto;
  postScope: PostScopeDto;
  matchMode: MatchModeDto;
  keywords: string[];
  wholeWord: boolean;
  oncePerContact: boolean;
  response: AutomationResponseDto;
  createdAt: string;
}

export interface AutomationDto {
  id: string;
  workspaceId: string;
  channelId: string;
  name: string;
  status: AutomationStatusDto;
  triggerType: TriggerTypeDto;
  postScope: PostScopeDto;
  mediaIds: string[];
  targetMediaIds: string[];
  bufferPostId: string | null;
  matchMode: MatchModeDto;
  keywords: string[];
  wholeWord: boolean;
  oncePerContact: boolean;
  priority: number;
  currentVersionId: string | null;
  armedAt: string | null;
  scopeResolvedAt: string | null;
  response: AutomationResponseDto;
  stats: AutomationStatsDto;
  trackedLinks?: TrackedLinkDto[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateAutomationInput {
  name: string;
  channelId: string;
  triggerType: TriggerTypeDto;
  postScope?: PostScopeDto;
  mediaIds?: string[];
  bufferPostId?: string | null;
  matchMode?: MatchModeDto;
  keywords?: string[];
  wholeWord?: boolean;
  oncePerContact?: boolean;
  response: AutomationResponseDto;
  status?: Extract<AutomationStatusDto, "DRAFT" | "ACTIVE">;
}

export interface UpdateAutomationInput {
  name: string;
  channelId: string;
  triggerType: TriggerTypeDto;
  postScope?: PostScopeDto;
  mediaIds?: string[];
  bufferPostId?: string | null;
  matchMode?: MatchModeDto;
  keywords?: string[];
  wholeWord?: boolean;
  oncePerContact?: boolean;
  response: AutomationResponseDto;
}

export interface SetAutomationStatusInput {
  status: Extract<AutomationStatusDto, "ACTIVE" | "PAUSED">;
}

export interface AutomationDraft {
  name: string;
  channelId: string;
  triggerType: TriggerTypeDto;
  postScope: PostScopeDto;
  mediaIds: string[];
  bufferPostId: string | null;
  matchMode: MatchModeDto;
  keywords: string[];
  wholeWord: boolean;
  oncePerContact: boolean;
  response: AutomationResponseDto;
}

export interface DraftDefaults {
  channelId?: string | null;
  bufferPostId?: string | null;
  triggerType?: TriggerTypeDto;
}

export interface DeliveryActionDto {
  id: string;
  deliveryId: string;
  attemptNumber: number;
  actionKind: DeliveryActionKind;
  stepTag: string;
  outcome: DeliveryActionOutcome;
  actionState?: string;
  dependsOnActionId?: string | null;
  httpStatus: number | null;
  providerMessageId: string | null;
  providerErrorCode: string | null;
  providerErrorSubcode: string | null;
  responseSummary: string | null;
  providerAcceptedAt?: string | null;
  outcomeUnknownAt?: string | null;
  deadLetteredAt?: string | null;
  canceledAt?: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface DeliveryDto {
  id: string;
  automationId: string | null;
  automationName: string;
  channelId: string;
  channelUsername: string | null;
  providerMode: ProviderModeFilter;
  triggerKind: DeliveryTriggerKind;
  contact: {
    id: string | null;
    externalId: string;
    username: string | null;
  };
  triggerText: string;
  matchedKeyword: string | null;
  status: DisplayDeliveryStatusDto;
  dbStatus: DbDeliveryStatus;
  stage: DbDeliveryStage;
  followPrompts: number;
  skipReason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  publicReplySent: boolean;
  publicReplySentAt: string | null;
  publicReplyError: string | null;
  attempts: number;
  ruleVersionId?: string | null;
  deliveryConfirmation?: string | null;
  messagingEligibilityExpiresAt?: string | null;
  reconciledAt?: string | null;
  reconciledBy?: string | null;
  createdAt: string;
  sentAt: string | null;
  failedAt: string | null;
}

export interface ContactDto {
  id: string;
  channelId: string;
  channelUsername: string | null;
  providerMode: ProviderModeFilter;
  externalId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  interactions: number;
  isFollower: boolean | null;
  firstSeenAt: string;
  lastInteractionAt: string;
}

export interface CursorPageDto<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface CursorPosition {
  sortAt: string;
  id: string;
}

export interface DashboardAnalyticsDto {
  providerMode: ProviderModeFilter;
  range: { from: string; to: string; days: number };
  totals: {
    triggered: number;
    sent: number;
    failed: number;
    clicks: number;
    contacts: number;
  };
  activeAutomations: number;
  channels: number;
  daily: Array<{ date: string; sent: number; failed: number; clicks: number }>;
  topAutomations: Array<{
    id: string;
    name: string;
    sent: number;
    clicks: number;
  }>;
}

export interface BufferStatusDto {
  connected: boolean;
  organizationId: string | null;
  organizationName: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface BufferOrganizationDto {
  id: string;
  name: string;
}

export interface BufferChannelDto {
  id: string;
  name: string;
  service: string;
  avatar: string | null;
  linkedChannelId: string | null;
}

export interface BufferPostDto {
  id: string;
  channelId: string;
  text: string;
  status: string;
  dueAt: string | null;
  sentAt: string | null;
  externalLink: string | null;
  thumbnailUrl: string | null;
  automationIds: string[];
}

export type FieldValidationErrors = Record<string, string[]>;

export function createDefaultAutomationResponse(): AutomationResponseDto {
  return {
    publicReply: { enabled: false, variants: [] },
    message: { text: "", buttons: [] },
    opening: { enabled: false, text: "", buttonLabel: "" },
    followGate: { enabled: false, text: "", buttonLabel: "" },
  };
}

export function emptyAutomationDraft({
  channelId = null,
  bufferPostId = null,
  triggerType = "COMMENT",
}: DraftDefaults = {}): AutomationDraft {
  return {
    name: "",
    channelId: channelId ?? "",
    triggerType,
    postScope: bufferPostId ? "BUFFER_POST" : "ANY",
    mediaIds: [],
    bufferPostId,
    matchMode: "KEYWORDS",
    keywords: [],
    wholeWord: true,
    oncePerContact: true,
    response: createDefaultAutomationResponse(),
  };
}

export function draftFromAutomation(automation: AutomationDto): AutomationDraft {
  return {
    name: automation.name,
    channelId: automation.channelId,
    triggerType: automation.triggerType,
    postScope: automation.postScope,
    mediaIds: [...automation.mediaIds],
    bufferPostId: automation.bufferPostId,
    matchMode: automation.matchMode,
    keywords: [...automation.keywords],
    wholeWord: automation.wholeWord,
    oncePerContact: automation.oncePerContact,
    response: {
      publicReply: {
        enabled: automation.response.publicReply.enabled,
        variants: [...automation.response.publicReply.variants],
      },
      message: {
        text: automation.response.message.text,
        buttons: automation.response.message.buttons.map((b) => ({ ...b })),
      },
      opening: { ...automation.response.opening },
      followGate: { ...automation.response.followGate },
    },
  };
}

/**
 * Strips comment-only options when switching to a MESSAGE trigger so schemas
 * do not reject hidden fields that cannot run on DMs/story replies.
 */
export function draftToInput(draft: AutomationDraft): Record<string, unknown> {
  const isComment = draft.triggerType === "COMMENT";
  return {
    ...draft,
    postScope: isComment ? draft.postScope : "ANY",
    mediaIds:
      isComment && draft.postScope === "SPECIFIC" ? [...draft.mediaIds] : [],
    bufferPostId:
      isComment && draft.postScope === "BUFFER_POST" ? draft.bufferPostId : null,
    keywords: draft.matchMode === "KEYWORDS" ? [...draft.keywords] : [],
    response: {
      ...draft.response,
      publicReply: isComment
        ? {
            enabled: draft.response.publicReply.enabled,
            variants: [...draft.response.publicReply.variants],
          }
        : { enabled: false, variants: [] },
    },
  };
}

export function getFirstFieldError(
  fields: FieldValidationErrors | undefined | null,
  path: string
): string | null {
  if (!fields) return null;
  const list = fields[path];
  return Array.isArray(list) && list.length > 0 ? list[0] : null;
}

export function mapDbDeliveryStatusToDisplay(
  dbStatus: DbDeliveryStatus,
  stage: DbDeliveryStage
): DisplayDeliveryStatusDto {
  switch (dbStatus) {
    case "SENT":
      return "SENT";
    case "FAILED":
    case "EXPIRED":
    case "OUTCOME_UNKNOWN":
      return "FAILED";
    case "SKIPPED":
    case "CANCELED":
    case "SUPPRESSED":
      return "SKIPPED";
    case "AWAITING_RESPONSE":
      return stage === "AWAITING_FOLLOW" ? "AWAITING_FOLLOW" : "AWAITING_TAP";
    case "PLANNED":
    case "QUEUED":
    case "PROCESSING":
    default:
      return "PENDING";
  }
}

export function normalizeAutomationStatusFilter(
  raw: unknown
): AutomationStatusDto | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  if (upper === "DRAFT" || upper === "ACTIVE" || upper === "PAUSED") {
    return upper;
  }
  return null;
}

export function normalizeDeliveryStatusFilter(
  raw: unknown
): DisplayDeliveryStatusDto | DbDeliveryStatus | null {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  switch (upper) {
    case "PENDING":
    case "AWAITING_TAP":
    case "AWAITING_FOLLOW":
    case "SENT":
    case "FAILED":
    case "SKIPPED":
    case "PLANNED":
    case "QUEUED":
    case "PROCESSING":
    case "AWAITING_RESPONSE":
    case "SUPPRESSED":
    case "EXPIRED":
    case "OUTCOME_UNKNOWN":
    case "CANCELED":
      return upper;
    default:
      return null;
  }
}

export function normalizeProviderModeFilter(
  raw: unknown
): ProviderModeFilter | null {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (lower === "live" || lower === "sandbox") {
    return lower;
  }
  return null;
}

const UUID_OR_SAFE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function toBase64UrlUtf8(text: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(text, "utf8").toString("base64url");
  }
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64UrlUtf8(encoded: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return null;
  try {
    if (typeof Buffer !== "undefined") {
      return Buffer.from(encoded, "base64url").toString("utf8");
    }
    const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (base64.length % 4)) % 4;
    const padded = base64 + "=".repeat(padLen);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

export function encodeCursor(sortAt: string, id: string): string {
  const parsedTime = Date.parse(sortAt);
  if (!Number.isFinite(parsedTime) || !UUID_OR_SAFE_ID_RE.test(id)) {
    throw new Error("INVALID_CURSOR_COMPONENTS");
  }
  return toBase64UrlUtf8(
    JSON.stringify({ t: new Date(parsedTime).toISOString(), i: id })
  );
}

export function decodeCursor(
  raw: string | null | undefined
): CursorPosition | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  const jsonText = fromBase64UrlUtf8(trimmed);
  if (!jsonText) return null;
  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.t !== "string" ||
      typeof parsed.i !== "string"
    ) {
      return null;
    }
    const ms = Date.parse(parsed.t);
    if (!Number.isFinite(ms) || !UUID_OR_SAFE_ID_RE.test(parsed.i)) {
      return null;
    }
    return {
      sortAt: new Date(ms).toISOString(),
      id: parsed.i,
    };
  } catch {
    return null;
  }
}

export function clampPageLimit(
  raw: string | number | null | undefined,
  defaultLimit = 25,
  maxLimit = 50
): number {
  const parsed =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number.parseInt(raw.trim(), 10)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 1) return defaultLimit;
  return Math.min(Math.trunc(parsed), maxLimit);
}

export function clampAnalyticsDays(
  raw: string | number | null | undefined,
  defaultDays = 30,
  maxDays = 90
): number {
  const parsed =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && raw.trim() !== ""
        ? Number.parseInt(raw.trim(), 10)
        : Number.NaN;
  if (!Number.isFinite(parsed) || parsed < 1) return defaultDays;
  return Math.min(Math.trunc(parsed), maxDays);
}

export function formatIsoUtcOrNull(
  value: string | Date | null | undefined
): string | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}
