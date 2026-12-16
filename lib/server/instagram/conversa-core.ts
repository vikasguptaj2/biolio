/**
 * Conversa Pure Domain Core adapted for Biolio InstaDM.
 *
 * Provenance: github.com/demogar/conversa @ commit e729bc18744d1a27b60c907d1ad1b245aea993e8
 * License: MIT — Copyright (c) 2026 Demóstenes García and the Conversa contributors
 * See ./CONVERSA-LICENSE.txt for full MIT license terms.
 *
 * Pure zero-dependency TypeScript ports of Conversa's domain enums, limits,
 * channel capabilities, Unicode keyword matcher, template renderer, automation
 * rule selector, validation schemas, and Instagram webhook normalization.
 */

export const CONVERSA_LIMITS = {
  keywordsPerAutomation: 20,
  keywordLength: 50,
  publicReplyVariants: 5,
  publicReplyLength: 300,
  /** Instagram's button template caps text at 640 characters. */
  dmTextLength: 640,
  /** Instagram allows up to three buttons in a button template. */
  dmButtons: 3,
  /** Instagram caps a button title at 20 characters. */
  buttonLabelLength: 20,
  urlLength: 2000,
  mediaIdsPerAutomation: 20,
  automationNameLength: 80,
  workspaceNameLength: 60,
} as const;

export const ConversaChannelType = {
  INSTAGRAM: "INSTAGRAM",
  TIKTOK: "TIKTOK",
} as const;
export type ConversaChannelType =
  (typeof ConversaChannelType)[keyof typeof ConversaChannelType];

export const ConversaChannelStatus = {
  ACTIVE: "ACTIVE",
  NEEDS_REAUTH: "NEEDS_REAUTH",
  DISCONNECTED: "DISCONNECTED",
} as const;
export type ConversaChannelStatus =
  (typeof ConversaChannelStatus)[keyof typeof ConversaChannelStatus];

export const ConversaAutomationStatus = {
  DRAFT: "DRAFT",
  ACTIVE: "ACTIVE",
  PAUSED: "PAUSED",
} as const;
export type ConversaAutomationStatus =
  (typeof ConversaAutomationStatus)[keyof typeof ConversaAutomationStatus];

export const ConversaTriggerType = {
  COMMENT: "COMMENT",
  MESSAGE: "MESSAGE",
} as const;
export type ConversaTriggerType =
  (typeof ConversaTriggerType)[keyof typeof ConversaTriggerType];

export const ConversaPostScope = {
  ANY: "ANY",
  SPECIFIC: "SPECIFIC",
  NEXT_POST: "NEXT_POST",
  BUFFER_POST: "BUFFER_POST",
} as const;
export type ConversaPostScope =
  (typeof ConversaPostScope)[keyof typeof ConversaPostScope];

export const ConversaMatchMode = {
  KEYWORDS: "KEYWORDS",
  ANYTHING: "ANYTHING",
} as const;
export type ConversaMatchMode =
  (typeof ConversaMatchMode)[keyof typeof ConversaMatchMode];

export const ConversaDeliveryStatus = {
  PENDING: "PENDING",
  AWAITING_TAP: "AWAITING_TAP",
  AWAITING_FOLLOW: "AWAITING_FOLLOW",
  SENT: "SENT",
  FAILED: "FAILED",
  SKIPPED: "SKIPPED",
} as const;
export type ConversaDeliveryStatus =
  (typeof ConversaDeliveryStatus)[keyof typeof ConversaDeliveryStatus];

export const ConversaSkipReason = {
  RATE_LIMITED: "RATE_LIMITED",
  AUTOMATION_PAUSED: "AUTOMATION_PAUSED",
  CHANNEL_INACTIVE: "CHANNEL_INACTIVE",
} as const;
export type ConversaSkipReason =
  (typeof ConversaSkipReason)[keyof typeof ConversaSkipReason];

export interface ConversaChannelCapabilities {
  commentTriggers: boolean;
  linkButtons: boolean;
  postbackPayloadLength: number;
  followStatus: "lookup" | "webhook";
}

export const CONVERSA_CHANNEL_CAPABILITIES: Record<
  ConversaChannelType,
  ConversaChannelCapabilities
> = {
  INSTAGRAM: {
    commentTriggers: true,
    linkButtons: true,
    postbackPayloadLength: 1000,
    followStatus: "lookup",
  },
  // TikTok stays deferred in Biolio V1.0 while keeping the provider matrix extensible.
  TIKTOK: {
    commentTriggers: false,
    linkButtons: false,
    postbackPayloadLength: 40,
    followStatus: "webhook",
  },
};

// Construct Unicode property regexes via RegExp(...) so strict `--target ES2017`
// parses them without ES2018 literal syntax errors while runtime V8 executes `/u`.
const COMBINING_MARK_RE = new RegExp("\\p{M}", "u");
const LATIN_SCRIPT_RE = new RegExp("\\p{Script=Latin}", "u");
const NON_WORD_RE = new RegExp("[^\\p{L}\\p{N}\\p{M}]+", "gu");

function foldLatinAccents(text: string): string {
  let out = "";
  let previousIsLatin = false;
  for (const char of text.normalize("NFD")) {
    if (COMBINING_MARK_RE.test(char)) {
      if (!previousIsLatin) out += char;
      continue;
    }
    previousIsLatin = LATIN_SCRIPT_RE.test(char);
    out += char;
  }
  return out.normalize("NFC");
}

/**
 * Normalizes comment/message text into NFKC-composed lowercase with Latin accents
 * folded and non-word runs collapsed to single spaces. Non-Latin diacritics are
 * preserved so distinct words in other scripts do not collide.
 */
export function normalizeConversaText(text: string): string {
  return foldLatinAccents(String(text || "").normalize("NFKC"))
    .toLowerCase()
    .replace(NON_WORD_RE, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface ConversaKeywordMatch {
  matched: boolean;
  /** Original keyword text from rule config for audit logs and analytics. */
  keyword: string | null;
}

const NO_KEYWORD_MATCH: ConversaKeywordMatch = { matched: false, keyword: null };

/**
 * Matches normalized keywords against normalized text.
 * When `wholeWord` is true, boundaries require non-letter/non-digit neighbors.
 */
export function matchConversaKeywords(
  text: string,
  keywords: readonly string[],
  wholeWord = true
): ConversaKeywordMatch {
  const haystack = normalizeConversaText(text);
  if (!haystack) return NO_KEYWORD_MATCH;

  for (const keyword of keywords) {
    const needle = normalizeConversaText(keyword);
    if (!needle) continue;
    if (wholeWord) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`,
        "u"
      );
      if (pattern.test(haystack)) {
        return { matched: true, keyword };
      }
    } else if (haystack.includes(needle)) {
      return { matched: true, keyword };
    }
  }
  return NO_KEYWORD_MATCH;
}

export interface LegacyRuleMatchAdaptation {
  matchMode: ConversaMatchMode;
  wholeWord: boolean;
  /** True only when translating legacy whole-comment exact/prefix matching rules. */
  legacyMode:
    | "exact_token"
    | "exact_comment"
    | "contains"
    | "starts_with"
    | "keyword_list"
    | "all_comments";
}

/**
 * Explicit lossless mapping between Biolio's historical `ig_match_mode` enum
 * values and Conversa's `(matchMode, wholeWord)` model so migration tooling
 * never silently alters rule semantics.
 */
export function mapLegacyMatchModeToConversa(
  rawLegacyMode: string
): LegacyRuleMatchAdaptation {
  const mode = String(rawLegacyMode || "exact_token").toLowerCase();
  if (mode === "all_comments") {
    return {
      matchMode: ConversaMatchMode.ANYTHING,
      wholeWord: true,
      legacyMode: "all_comments",
    };
  }
  if (mode === "contains" || mode === "contains_keyword") {
    return {
      matchMode: ConversaMatchMode.KEYWORDS,
      wholeWord: false,
      legacyMode: "contains",
    };
  }
  if (mode === "exact" || mode === "exact_comment" || mode === "exact_match") {
    return {
      matchMode: ConversaMatchMode.KEYWORDS,
      wholeWord: true,
      legacyMode: "exact_comment",
    };
  }
  if (mode === "starts_with") {
    return {
      matchMode: ConversaMatchMode.KEYWORDS,
      wholeWord: true,
      legacyMode: "starts_with",
    };
  }
  if (mode === "keyword_list") {
    return {
      matchMode: ConversaMatchMode.KEYWORDS,
      wholeWord: true,
      legacyMode: "keyword_list",
    };
  }
  return {
    matchMode: ConversaMatchMode.KEYWORDS,
    wholeWord: true,
    legacyMode: "exact_token",
  };
}

export interface ConversaTemplateContext {
  username?: string | null;
}

/**
 * Interpolates `{username}` placeholders while collapsing consecutive spaces
 * when username is missing. Unknown `{tokens}` remain literal.
 */
export function renderConversaTemplate(
  template: string,
  context: ConversaTemplateContext
): string {
  const cleanHandle = context.username
    ? `@${String(context.username).replace(/^@+/, "").trim()}`
    : "";
  return String(template || "")
    .replace(/\{username\}/g, () => cleanHandle)
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export interface ConversaCandidateAutomation {
  id: string;
  postScope: ConversaPostScope;
  mediaIds: string[];
  scopeResolvedAt: Date | null;
  matchMode: ConversaMatchMode;
  keywords: string[];
  wholeWord: boolean;
  createdAt: Date;
}

export interface ConversaAutomationSelection<
  T extends ConversaCandidateAutomation,
> {
  automation: T;
  matchedKeyword: string | null;
}

/**
 * Deterministically picks at most one matching automation for an inbound event:
 * post-bound (`SPECIFIC` or resolved post media) beats `ANY`; `KEYWORDS` beats
 * `ANYTHING`; ties break toward the newest `createdAt`.
 */
export function selectConversaAutomation<T extends ConversaCandidateAutomation>(
  candidates: readonly T[],
  event: { text: string; mediaIds?: readonly string[] }
): ConversaAutomationSelection<T> | null {
  let best: { selection: ConversaAutomationSelection<T>; score: number } | null =
    null;

  for (const automation of candidates) {
    let scopeScore = 0;
    if (event.mediaIds) {
      const boundToPost = automation.mediaIds.some((id) =>
        event.mediaIds?.includes(id)
      );
      if (automation.postScope === ConversaPostScope.ANY) scopeScore = 1;
      else if (boundToPost) scopeScore = 2;
      else continue;
    }

    let matchedKeyword: string | null = null;
    if (automation.matchMode === ConversaMatchMode.KEYWORDS) {
      const match = matchConversaKeywords(
        event.text,
        automation.keywords,
        automation.wholeWord
      );
      if (!match.matched) continue;
      matchedKeyword = match.keyword;
    }

    const score = scopeScore * 10 + (matchedKeyword ? 1 : 0);
    const isBetter =
      !best ||
      score > best.score ||
      (score === best.score &&
        automation.createdAt.getTime() >
          best.selection.automation.createdAt.getTime());
    if (isBetter) {
      best = { selection: { automation, matchedKeyword }, score };
    }
  }
  return best?.selection ?? null;
}

// ---------------------------------------------------------------------------
// Instagram Webhook Normalization
// ---------------------------------------------------------------------------

export interface NormalizedInstagramCommentEvent {
  kind: "comment";
  accountExternalId: string;
  commentId: string;
  text: string;
  author: { externalId: string; username: string | null };
  mediaIds: string[];
  createdTime?: number | null;
}

export interface NormalizedInstagramSender {
  externalId: string;
  username?: string | null;
  follows?: boolean | null;
}

export interface NormalizedInstagramMessageEvent {
  kind: "message";
  accountExternalId: string;
  messageId: string;
  text: string;
  sender: NormalizedInstagramSender;
  isStoryReply: boolean;
}

export interface NormalizedInstagramPostbackEvent {
  kind: "postback";
  accountExternalId: string;
  sender: NormalizedInstagramSender;
  payload: string;
}

export type NormalizedInstagramInboundEvent =
  | NormalizedInstagramCommentEvent
  | NormalizedInstagramMessageEvent
  | NormalizedInstagramPostbackEvent;

interface RawCommentValue {
  id?: unknown;
  text?: unknown;
  created_time?: unknown;
  from?: { id?: unknown; username?: unknown };
  media?: { id?: unknown; original_media_id?: unknown };
}

interface RawMessagingItem {
  sender?: { id?: unknown };
  recipient?: { id?: unknown };
  message?: {
    mid?: unknown;
    text?: unknown;
    is_echo?: unknown;
    is_deleted?: unknown;
    is_unsupported?: unknown;
    quick_reply?: { payload?: unknown };
    reply_to?: { story?: { id?: unknown } };
  };
  postback?: { payload?: unknown };
}

interface RawWebhookPayload {
  object?: unknown;
  entry?: Array<{
    id?: unknown;
    time?: unknown;
    changes?: Array<{ field?: unknown; value?: RawCommentValue }>;
    messaging?: RawMessagingItem[];
  }>;
}

function asBoundedId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 256
    ? value
    : null;
}

function parseMessagingItem(
  accountId: string,
  item: RawMessagingItem
): NormalizedInstagramInboundEvent | null {
  const senderId = asBoundedId(item?.sender?.id);
  if (!senderId || senderId === accountId) return null;

  const postbackPayload =
    asBoundedId(item.postback?.payload) ??
    asBoundedId(item.message?.quick_reply?.payload);
  if (postbackPayload) {
    return {
      kind: "postback",
      accountExternalId: accountId,
      sender: { externalId: senderId },
      payload: postbackPayload,
    };
  }

  const message = item.message;
  if (
    !message ||
    Boolean(message.is_echo) ||
    Boolean(message.is_deleted) ||
    Boolean(message.is_unsupported)
  ) {
    return null;
  }
  const messageId = asBoundedId(message.mid);
  const text = typeof message.text === "string" ? message.text.trim() : "";
  if (!messageId || !text) return null;

  return {
    kind: "message",
    accountExternalId: accountId,
    messageId,
    text: text.slice(0, 2_200),
    sender: { externalId: senderId },
    isStoryReply: Boolean(message.reply_to?.story),
  };
}

function parseCommentChange(
  accountId: string,
  value: RawCommentValue | undefined,
  entryTime: unknown
): NormalizedInstagramCommentEvent | null {
  if (!value) return null;
  const commentId = asBoundedId(value.id);
  const authorId = asBoundedId(value.from?.id);
  const mediaId = asBoundedId(value.media?.id);
  if (!commentId || !authorId || !mediaId || authorId === accountId) {
    return null;
  }
  const original = asBoundedId(value.media?.original_media_id);
  const rawCreatedTime =
    typeof value.created_time === "number" && Number.isFinite(value.created_time)
      ? value.created_time
      : typeof entryTime === "number" && Number.isFinite(entryTime)
        ? entryTime
        : null;

  return {
    kind: "comment",
    accountExternalId: accountId,
    commentId,
    text: (typeof value.text === "string" ? value.text : "").slice(0, 2_200),
    author: {
      externalId: authorId,
      username: asBoundedId(value.from?.username),
    },
    mediaIds:
      original && original !== mediaId ? [mediaId, original] : [mediaId],
    createdTime: rawCreatedTime,
  };
}

/**
 * Normalizes a verified Meta Instagram webhook delivery into typed comment,
 * DM/story-reply, and postback events. Malformed or unknown shapes drop cleanly.
 */
export function parseInstagramWebhookPayload(
  input: unknown
): NormalizedInstagramInboundEvent[] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  const payload = input as RawWebhookPayload;
  if (payload.object !== "instagram" || !Array.isArray(payload.entry)) {
    return [];
  }

  const events: NormalizedInstagramInboundEvent[] = [];
  for (const entry of payload.entry) {
    if (!entry || typeof entry !== "object") continue;
    const accountId = asBoundedId(entry.id);
    if (!accountId) continue;

    if (Array.isArray(entry.changes)) {
      for (const change of entry.changes) {
        if (!change || change.field !== "comments") continue;
        const parsed = parseCommentChange(accountId, change.value, entry.time);
        if (parsed) events.push(parsed);
      }
    }

    if (Array.isArray(entry.messaging)) {
      for (const item of entry.messaging) {
        if (!item || typeof item !== "object") continue;
        const parsed = parseMessagingItem(accountId, item);
        if (parsed) events.push(parsed);
      }
    }
  }
  return events;
}

// ---------------------------------------------------------------------------
// Strict Pure Validation (Conversa Automation Schema Parity, Zero Runtime Deps)
// ---------------------------------------------------------------------------

export interface ConversaLinkButton {
  label: string;
  url: string;
}

export interface ConversaGateConfig {
  enabled: boolean;
  text: string;
  buttonLabel: string;
}

export interface ConversaAutomationResponse {
  publicReply: {
    enabled: boolean;
    variants: string[];
  };
  message: {
    text: string;
    buttons: ConversaLinkButton[];
  };
  opening: ConversaGateConfig;
  followGate: ConversaGateConfig;
}

export interface ValidatedAutomationPayload {
  name: string;
  channelId: string;
  triggerType: ConversaTriggerType;
  postScope: ConversaPostScope;
  mediaIds: string[];
  bufferPostId: string | null;
  matchMode: ConversaMatchMode;
  keywords: string[];
  wholeWord: boolean;
  oncePerContact: boolean;
  response: ConversaAutomationResponse;
  status?: Extract<ConversaAutomationStatus, "DRAFT" | "ACTIVE">;
}

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; fields: Record<string, string[]> };

function addFieldError(
  fields: Record<string, string[]>,
  path: string,
  code: string
): void {
  if (!fields[path]) fields[path] = [];
  fields[path].push(code);
}

export function isAllowedHttpUrl(value: string): boolean {
  const clean = value.trim();
  if (!clean || clean.length > CONVERSA_LIMITS.urlLength) return false;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function asTrimmedString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseGateConfig(
  raw: unknown,
  pathPrefix: "opening" | "followGate",
  fields: Record<string, string[]>
): ConversaGateConfig {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const enabled = Boolean(obj.enabled);
  const text = asTrimmedString(obj.text);
  const buttonLabel = asTrimmedString(obj.buttonLabel);

  if (text.length > CONVERSA_LIMITS.dmTextLength) {
    addFieldError(fields, `${pathPrefix}.text`, "too_long");
  }
  if (buttonLabel.length > CONVERSA_LIMITS.buttonLabelLength) {
    addFieldError(fields, `${pathPrefix}.buttonLabel`, "too_long");
  }
  if (enabled) {
    if (!text) addFieldError(fields, `${pathPrefix}.text`, "required");
    if (!buttonLabel) {
      addFieldError(fields, `${pathPrefix}.buttonLabel`, "required");
    }
  }
  return { enabled, text, buttonLabel };
}

function isPublicReplyEnabled(rawResponse: unknown): boolean {
  if (!rawResponse || typeof rawResponse !== "object" || Array.isArray(rawResponse)) {
    return false;
  }
  const rawPub = (rawResponse as Record<string, unknown>).publicReply;
  if (!rawPub || typeof rawPub !== "object" || Array.isArray(rawPub)) {
    return false;
  }
  return Boolean((rawPub as Record<string, unknown>).enabled);
}

export function validateAutomationResponseInput(
  raw: unknown
): ValidationResult<ConversaAutomationResponse> {
  const fields: Record<string, string[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    addFieldError(fields, "response", "invalid_object");
    return { ok: false, fields };
  }
  const obj = raw as Record<string, unknown>;

  const rawPub =
    obj.publicReply &&
    typeof obj.publicReply === "object" &&
    !Array.isArray(obj.publicReply)
      ? (obj.publicReply as Record<string, unknown>)
      : {};
  const pubEnabled = Boolean(rawPub.enabled);
  const variants: string[] = [];
  if (Array.isArray(rawPub.variants)) {
    for (let i = 0; i < rawPub.variants.length; i++) {
      const v = asTrimmedString(rawPub.variants[i]);
      if (!v) {
        addFieldError(fields, `publicReply.variants.${i}`, "required");
      } else if (v.length > CONVERSA_LIMITS.publicReplyLength) {
        addFieldError(fields, `publicReply.variants.${i}`, "too_long");
      } else {
        variants.push(v);
      }
    }
  } else if (rawPub.variants !== undefined) {
    addFieldError(fields, "publicReply.variants", "invalid_array");
  }
  if (
    Array.isArray(rawPub.variants) &&
    rawPub.variants.length > CONVERSA_LIMITS.publicReplyVariants
  ) {
    addFieldError(fields, "publicReply.variants", "too_many");
  }
  if (pubEnabled && variants.length === 0) {
    addFieldError(fields, "publicReply.variants", "required");
  }

  const rawMsg =
    obj.message &&
    typeof obj.message === "object" &&
    !Array.isArray(obj.message)
      ? (obj.message as Record<string, unknown>)
      : {};
  const msgText = asTrimmedString(rawMsg.text);
  if (!msgText) {
    addFieldError(fields, "message.text", "message_required");
  } else if (msgText.length > CONVERSA_LIMITS.dmTextLength) {
    addFieldError(fields, "message.text", "too_long");
  }

  const buttons: ConversaLinkButton[] = [];
  if (Array.isArray(rawMsg.buttons)) {
    for (let i = 0; i < rawMsg.buttons.length; i++) {
      const b = rawMsg.buttons[i];
      if (!b || typeof b !== "object" || Array.isArray(b)) {
        addFieldError(fields, `message.buttons.${i}`, "invalid_object");
        continue;
      }
      const btnObj = b as Record<string, unknown>;
      const label = asTrimmedString(btnObj.label);
      const url = asTrimmedString(btnObj.url);
      if (!label) {
        addFieldError(fields, `message.buttons.${i}.label`, "required");
      } else if (label.length > CONVERSA_LIMITS.buttonLabelLength) {
        addFieldError(fields, `message.buttons.${i}.label`, "too_long");
      }
      if (!isAllowedHttpUrl(url)) {
        addFieldError(fields, `message.buttons.${i}.url`, "invalid_url");
      }
      if (label && isAllowedHttpUrl(url)) {
        buttons.push({ label, url });
      }
    }
  } else if (rawMsg.buttons !== undefined) {
    addFieldError(fields, "message.buttons", "invalid_array");
  }
  if (
    Array.isArray(rawMsg.buttons) &&
    rawMsg.buttons.length > CONVERSA_LIMITS.dmButtons
  ) {
    addFieldError(fields, "message.buttons", "too_many");
  }

  const opening = parseGateConfig(obj.opening, "opening", fields);
  const followGate = parseGateConfig(obj.followGate, "followGate", fields);

  if (Object.keys(fields).length > 0) {
    return { ok: false, fields };
  }
  return {
    ok: true,
    data: {
      publicReply: { enabled: pubEnabled, variants },
      message: { text: msgText, buttons },
      opening,
      followGate,
    },
  };
}

function validateAutomationBase(
  raw: unknown,
  includeCreateStatus: boolean
): ValidationResult<ValidatedAutomationPayload> {
  const fields: Record<string, string[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    addFieldError(fields, "root", "invalid_object");
    return { ok: false, fields };
  }
  const obj = raw as Record<string, unknown>;

  const name = asTrimmedString(obj.name);
  if (!name) addFieldError(fields, "name", "required");
  else if (name.length > CONVERSA_LIMITS.automationNameLength) {
    addFieldError(fields, "name", "too_long");
  }

  const channelId = asTrimmedString(obj.channelId);
  if (!channelId || channelId.length > 64) {
    addFieldError(fields, "channelId", "invalid_id");
  }

  const triggerType = obj.triggerType;
  if (
    triggerType !== ConversaTriggerType.COMMENT &&
    triggerType !== ConversaTriggerType.MESSAGE
  ) {
    addFieldError(fields, "triggerType", "invalid_enum");
  }

  const postScopeRaw = obj.postScope ?? ConversaPostScope.ANY;
  const postScope =
    postScopeRaw === ConversaPostScope.ANY ||
    postScopeRaw === ConversaPostScope.SPECIFIC ||
    postScopeRaw === ConversaPostScope.NEXT_POST ||
    postScopeRaw === ConversaPostScope.BUFFER_POST
      ? postScopeRaw
      : null;
  if (!postScope) addFieldError(fields, "postScope", "invalid_enum");

  const mediaIds: string[] = [];
  if (Array.isArray(obj.mediaIds)) {
    for (let i = 0; i < obj.mediaIds.length; i++) {
      const m = asTrimmedString(obj.mediaIds[i]);
      if (!m || m.length > 64) {
        addFieldError(fields, `mediaIds.${i}`, "invalid_id");
      } else {
        mediaIds.push(m);
      }
    }
  } else if (obj.mediaIds !== undefined) {
    addFieldError(fields, "mediaIds", "invalid_array");
  }
  if (mediaIds.length > CONVERSA_LIMITS.mediaIdsPerAutomation) {
    addFieldError(fields, "mediaIds", "too_many");
  }

  const rawBufferId = obj.bufferPostId;
  const bufferPostId =
    rawBufferId === undefined || rawBufferId === null
      ? null
      : asTrimmedString(rawBufferId) || null;
  if (bufferPostId && bufferPostId.length > 64) {
    addFieldError(fields, "bufferPostId", "too_long");
  }

  const matchModeRaw = obj.matchMode ?? ConversaMatchMode.KEYWORDS;
  const matchMode =
    matchModeRaw === ConversaMatchMode.KEYWORDS ||
    matchModeRaw === ConversaMatchMode.ANYTHING
      ? matchModeRaw
      : null;
  if (!matchMode) addFieldError(fields, "matchMode", "invalid_enum");

  const keywords: string[] = [];
  if (Array.isArray(obj.keywords)) {
    for (let i = 0; i < obj.keywords.length; i++) {
      const kw = asTrimmedString(obj.keywords[i]);
      if (!kw) {
        addFieldError(fields, `keywords.${i}`, "required");
      } else if (kw.length > CONVERSA_LIMITS.keywordLength) {
        addFieldError(fields, `keywords.${i}`, "too_long");
      } else {
        keywords.push(kw);
      }
    }
  } else if (obj.keywords !== undefined) {
    addFieldError(fields, "keywords", "invalid_array");
  }
  if (keywords.length > CONVERSA_LIMITS.keywordsPerAutomation) {
    addFieldError(fields, "keywords", "too_many");
  }

  const wholeWord = obj.wholeWord === undefined ? true : Boolean(obj.wholeWord);
  const oncePerContact =
    obj.oncePerContact === undefined ? true : Boolean(obj.oncePerContact);

  const responseResult = validateAutomationResponseInput(obj.response);
  if (!responseResult.ok) {
    for (const [key, errs] of Object.entries(responseResult.fields)) {
      for (const err of errs) {
        addFieldError(fields, `response.${key}`, err);
      }
    }
  }

  let status: Extract<ConversaAutomationStatus, "DRAFT" | "ACTIVE"> | undefined;
  if (includeCreateStatus) {
    const statusRaw = obj.status ?? ConversaAutomationStatus.DRAFT;
    if (
      statusRaw !== ConversaAutomationStatus.DRAFT &&
      statusRaw !== ConversaAutomationStatus.ACTIVE
    ) {
      addFieldError(fields, "status", "invalid_enum");
    } else {
      status = statusRaw;
    }
  }

  if (matchMode === ConversaMatchMode.KEYWORDS && keywords.length === 0) {
    addFieldError(fields, "keywords", "keywords_required");
  }
  if (triggerType === ConversaTriggerType.COMMENT) {
    if (postScope === ConversaPostScope.SPECIFIC && mediaIds.length === 0) {
      addFieldError(fields, "mediaIds", "posts_required");
    }
    if (postScope === ConversaPostScope.BUFFER_POST && !bufferPostId) {
      addFieldError(fields, "bufferPostId", "buffer_post_required");
    }
  } else if (
    triggerType === ConversaTriggerType.MESSAGE &&
    ((responseResult.ok && responseResult.data.publicReply.enabled) ||
      isPublicReplyEnabled(obj.response))
  ) {
    addFieldError(
      fields,
      "response.publicReply.enabled",
      "public_reply_comment_only"
    );
  }

  if (Object.keys(fields).length > 0 || !responseResult.ok || !postScope || !matchMode) {
    return { ok: false, fields };
  }

  return {
    ok: true,
    data: {
      name,
      channelId,
      triggerType: triggerType as ConversaTriggerType,
      postScope,
      mediaIds,
      bufferPostId,
      matchMode,
      keywords,
      wholeWord,
      oncePerContact,
      response: responseResult.data,
      ...(includeCreateStatus ? { status } : {}),
    },
  };
}

export function validateCreateAutomationInput(
  raw: unknown
): ValidationResult<ValidatedAutomationPayload> {
  return validateAutomationBase(raw, true);
}

export function validateUpdateAutomationInput(
  raw: unknown
): ValidationResult<ValidatedAutomationPayload> {
  return validateAutomationBase(raw, false);
}

export function validateSetAutomationStatusInput(
  raw: unknown
): ValidationResult<{
  status: Extract<ConversaAutomationStatus, "ACTIVE" | "PAUSED">;
}> {
  const fields: Record<string, string[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    addFieldError(fields, "root", "invalid_object");
    return { ok: false, fields };
  }
  const status = (raw as Record<string, unknown>).status;
  if (
    status !== ConversaAutomationStatus.ACTIVE &&
    status !== ConversaAutomationStatus.PAUSED
  ) {
    addFieldError(fields, "status", "invalid_enum");
    return { ok: false, fields };
  }
  return { ok: true, data: { status } };
}
