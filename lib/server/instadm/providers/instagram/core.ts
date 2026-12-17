import crypto from "node:crypto";
import type { InstadmProviderEnvConfig } from "@/lib/server/config/env-core";
import type {
  AppCredentialsCheckStatus,
  ChannelCredentials,
  ChannelProvider,
  ChannelSession,
  ConnectedAccountProfile,
  ContactLookupResult,
  InstagramConversationMessage,
  InstagramConversationSummary,
  InstagramMediaItem,
  OutboundMessagePayload,
  RefreshedCredentials,
  SendActionResult,
  SendMessageOptions,
  WebhookSubscriptionResult,
  WebhookVerificationQuery,
} from "@/lib/server/instadm/providers/types";

export const INSTAGRAM_LOGIN_REQUIRED_SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_messages",
  "instagram_business_manage_comments",
] as const;

export const INSTAGRAM_WEBHOOK_SUBSCRIPTION_FIELDS = [
  "comments",
  "messages",
  "messaging_postbacks",
] as const;

export const INSTAGRAM_PROVIDER_CAPABILITIES = {
  commentTriggers: true,
  linkButtons: true,
  postbackPayloadLength: 1000,
  followStatus: "lookup" as const,
} as const;

const DM_TEXT_LIMIT = 640;
const DM_BUTTONS_LIMIT = 3;
const BUTTON_LABEL_LIMIT = 20;
const URL_LIMIT = 2000;
const PUBLIC_REPLY_LIMIT = 300;
const DEFAULT_TIMEOUT_MS = 15_000;
const OAUTH_AUTHORIZE_URL = "https://www.instagram.com/oauth/authorize";
const OAUTH_TOKEN_URL = "https://api.instagram.com/oauth/access_token";
const GRAPH_HOST = "https://graph.instagram.com";
const PROBE_DUMMY_CODE = "biolio-credentials-probe";
const MEDIA_FIELDS =
  "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp";
const PROFILE_FIELDS =
  "user_id,id,username,name,account_type,profile_picture_url";

function redactProviderMessage(input: string): string {
  return String(input || "")
    .replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]")
    .replace(/client_secret=[^&\s"']+/gi, "client_secret=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .slice(0, 500);
}

export type ProviderErrorKind =
  | "auth"
  | "permission"
  | "rate_limit"
  | "window_closed"
  | "private_reply_used"
  | "comment_ineligible"
  | "unsupported_account"
  | "rejected"
  | "transient"
  | "outcome_unknown";

export interface ProviderErrorInit {
  kind: ProviderErrorKind;
  code: string;
  message: string;
  subcode?: number | null;
  httpStatus?: number | null;
  retryAfterSeconds?: number | null;
}

export class ProviderError extends Error {
  public readonly kind: ProviderErrorKind;
  public readonly code: string;
  public readonly subcode: number | null;
  public readonly httpStatus: number | null;
  public readonly retryAfterSeconds: number | null;
  public readonly retryable: boolean;
  public readonly outcomeUnknown: boolean;

  constructor(init: ProviderErrorInit) {
    super(redactProviderMessage(init.message));
    this.name = "ProviderError";
    this.kind = init.kind;
    this.code = init.code;
    this.subcode = init.subcode ?? null;
    this.httpStatus = init.httpStatus ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
    this.outcomeUnknown = init.kind === "outcome_unknown";
    this.retryable = init.kind === "rate_limit" || init.kind === "transient";
  }
}

export function isProviderError(err: unknown): err is ProviderError {
  return err instanceof ProviderError;
}

export interface RawGraphErrorInput {
  code?: number | string | null;
  subcode?: number | null;
  type?: string | null;
  message?: string | null;
  status?: number | null;
  retryAfterHeader?: string | null;
  isPostMutation?: boolean;
  isTimeoutOrNetwork?: boolean;
  networkErrorCode?: string | null;
}

function isPreConnectFailure(networkCode: string | null | undefined, message: string): boolean {
  const combined = `${networkCode || ""} ${message}`.toUpperCase();
  return (
    combined.includes("ECONNREFUSED") ||
    combined.includes("ENOTFOUND") ||
    combined.includes("EAI_AGAIN") ||
    combined.includes("EHOSTUNREACH")
  );
}

function parseRetryAfter(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const numeric = Number(raw.trim());
  if (Number.isFinite(numeric) && numeric >= 0) {
    return Math.min(Math.ceil(numeric), 3600);
  }
  const timestampMs = Date.parse(raw);
  if (!Number.isNaN(timestampMs)) {
    const diff = Math.ceil((timestampMs - Date.now()) / 1000);
    return diff > 0 ? Math.min(diff, 3600) : 60;
  }
  return null;
}

export function classifyGraphError(input: RawGraphErrorInput): ProviderError {
  const rawMessage = redactProviderMessage(
    input.message || "Instagram provider request failed."
  );
  const status = input.status ?? null;
  const subcode = typeof input.subcode === "number" ? input.subcode : null;
  const numericCode =
    typeof input.code === "number"
      ? input.code
      : typeof input.code === "string" && /^\d+$/.test(input.code)
        ? Number(input.code)
        : null;
  const stringCode = input.code != null ? String(input.code) : "PROVIDER_ERROR";
  const retryAfterSeconds = parseRetryAfter(input.retryAfterHeader);

  if (input.isTimeoutOrNetwork) {
    if (input.isPostMutation) {
      if (isPreConnectFailure(input.networkErrorCode, rawMessage)) {
        return new ProviderError({
          kind: "transient",
          code: "META_NETWORK_PRECONNECT",
          message: rawMessage || "Upstream unreachable before POST request dispatch.",
          httpStatus: status ?? 503,
        });
      }
      return new ProviderError({
        kind: "outcome_unknown",
        code: "META_OUTCOME_UNKNOWN",
        message: rawMessage || "Timeout or network error after outbound POST request.",
        httpStatus: status,
      });
    }
    return new ProviderError({
      kind: "transient",
      code: "META_NETWORK_TRANSIENT",
      message: rawMessage || "Temporary network timeout communicating with Instagram.",
      httpStatus: status,
    });
  }

  if (
    input.isPostMutation &&
    (status === 408 || status === 504 || status === 524)
  ) {
    return new ProviderError({
      kind: "outcome_unknown",
      code: `META_TIMEOUT_HTTP_${status}`,
      message:
        rawMessage || `Upstream HTTP ${status} after outbound POST request.`,
      httpStatus: status,
    });
  }

  if (
    (numericCode === 10 && subcode === 2534022) ||
    /outside.*(allowed|24).*(window|hour)|7[- ]day.*window/i.test(rawMessage)
  ) {
    return new ProviderError({
      kind: "window_closed",
      code: "MESSAGING_WINDOW_CLOSED",
      message: "Instagram messaging window is closed for this recipient or comment.",
      subcode,
      httpStatus: status,
    });
  }

  if (
    subcode === 2534014 ||
    numericCode === 10900 ||
    /private repl(?:y|ies).*(?:already|once|limit)/i.test(rawMessage)
  ) {
    return new ProviderError({
      kind: "private_reply_used",
      code: "PRIVATE_REPLY_ALREADY_SENT",
      message: "A private reply was already sent for this comment.",
      subcode,
      httpStatus: status,
    });
  }

  if (
    subcode === 2534015 ||
    subcode === 2018001 ||
    /comment.*(?:deleted|hidden|not found|expired|7 day)|no matching user/i.test(
      rawMessage
    ) ||
    (numericCode === 100 &&
      /(?:recipient|comment|user|media|invalid igsid)/i.test(rawMessage))
  ) {
    return new ProviderError({
      kind: "comment_ineligible",
      code: "COMMENT_OR_RECIPIENT_INELIGIBLE",
      message: "Target comment or Instagram recipient is ineligible, hidden, or unavailable.",
      subcode,
      httpStatus: status,
    });
  }

  if (
    /personal/i.test(rawMessage) &&
    /(?:account|professional|creator|business|unsupported)/i.test(rawMessage)
  ) {
    return new ProviderError({
      kind: "unsupported_account",
      code: "PERSONAL_ACCOUNT_UNSUPPORTED",
      message:
        "Only Instagram Professional (Business or Creator) accounts are supported.",
      subcode,
      httpStatus: status ?? 422,
    });
  }

  if (
    status === 429 ||
    numericCode === 4 ||
    numericCode === 17 ||
    numericCode === 32 ||
    numericCode === 613 ||
    numericCode === 80001 ||
    numericCode === 80002 ||
    numericCode === 80004
  ) {
    return new ProviderError({
      kind: "rate_limit",
      code: "META_RATE_LIMITED",
      message: rawMessage,
      subcode,
      httpStatus: status ?? 429,
      retryAfterSeconds: retryAfterSeconds ?? 60,
    });
  }

  if (
    status === 401 ||
    numericCode === 190 ||
    numericCode === 102 ||
    subcode === 458 ||
    subcode === 459 ||
    subcode === 460 ||
    subcode === 463 ||
    subcode === 467 ||
    stringCode === "invalid_grant" ||
    /invalid oauth access token|session has expired|error validating access token/i.test(
      rawMessage
    )
  ) {
    return new ProviderError({
      kind: "auth",
      code: numericCode ? `META_AUTH_${numericCode}` : "META_AUTH_FAILED",
      message: rawMessage,
      subcode,
      httpStatus: status ?? 401,
    });
  }

  if (
    status === 403 ||
    numericCode === 10 ||
    (numericCode !== null && numericCode >= 200 && numericCode <= 299) ||
    /insufficient developer role|permission|allow access to messages/i.test(rawMessage)
  ) {
    return new ProviderError({
      kind: "permission",
      code: numericCode ? `META_PERMISSION_${numericCode}` : "META_PERMISSION_DENIED",
      message: rawMessage,
      subcode,
      httpStatus: status ?? 403,
    });
  }

  if (
    (status !== null && status >= 500) ||
    numericCode === 1 ||
    numericCode === 2
  ) {
    return new ProviderError({
      kind: "transient",
      code: numericCode ? `META_TRANSIENT_${numericCode}` : `HTTP_${status ?? 503}`,
      message: rawMessage,
      subcode,
      httpStatus: status ?? 503,
    });
  }

  return new ProviderError({
    kind: "rejected",
    code: numericCode ? `META_REJECTED_${numericCode}` : stringCode,
    message: rawMessage,
    subcode,
    httpStatus: status ?? 400,
  });
}

export interface GraphRequestOptions {
  accessToken?: string;
  tokenIn?: "header" | "query";
  method?: "GET" | "POST" | "DELETE";
  query?: Record<string, string | number | undefined>;
  jsonBody?: unknown;
  formBody?: Record<string, string>;
  timeoutMs?: number;
}

export class InstagramGraphClient {
  public readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options?: {
    graphApiVersion?: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  }) {
    const version = (options?.graphApiVersion || "v24.0").trim();
    this.baseUrl = (options?.baseUrl || `${GRAPH_HOST}/${version}`).replace(
      /\/+$/,
      ""
    );
    this.fetchImpl = options?.fetchImpl ?? fetch;
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  public async request<T>(
    pathOrAbsoluteUrl: string,
    options: GraphRequestOptions = {}
  ): Promise<T> {
    const method = options.method || (options.formBody || options.jsonBody ? "POST" : "GET");
    const isAbsolute = /^https?:\/\//i.test(pathOrAbsoluteUrl);
    const url = new URL(
      isAbsolute
        ? pathOrAbsoluteUrl
        : `${this.baseUrl}/${pathOrAbsoluteUrl.replace(/^\/+/, "")}`
    );

    if (options.query) {
      for (const [k, v] of Object.entries(options.query)) {
        if (v !== undefined) {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
    };

    if (options.accessToken) {
      if (options.tokenIn === "query") {
        url.searchParams.set("access_token", options.accessToken);
      } else {
        headers.Authorization = `Bearer ${options.accessToken}`;
      }
    }

    let body: string | undefined;
    if (options.formBody) {
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(options.formBody)) {
        form.set(k, v);
      }
      body = form.toString();
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else if (options.jsonBody !== undefined) {
      body = JSON.stringify(options.jsonBody);
      headers["Content-Type"] = "application/json";
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? this.timeoutMs);

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method,
        headers,
        body,
        signal: controller.signal,
        cache: "no-store",
      });
    } catch (err) {
      clearTimeout(timer);
      const errProps =
        err instanceof Error
          ? (err as { cause?: { code?: unknown }; code?: unknown })
          : null;
      const netCause =
        typeof errProps?.cause?.code === "string"
          ? errProps.cause.code
          : typeof errProps?.code === "string"
            ? errProps.code
            : null;
      throw classifyGraphError({
        message: err instanceof Error ? err.message : "Network error calling Instagram API",
        isTimeoutOrNetwork: true,
        isPostMutation: method === "POST",
        networkErrorCode: netCause,
      });
    } finally {
      clearTimeout(timer);
    }

    const rawText = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : {};
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const errObj =
        parsed && typeof parsed.error === "object" && parsed.error !== null
          ? (parsed.error as Record<string, unknown>)
          : parsed;

      const rawCode =
        errObj?.code ??
        (typeof parsed?.error === "string" ? parsed.error : undefined) ??
        response.status;
      const rawSubcode =
        typeof errObj?.error_subcode === "number" ? errObj.error_subcode : null;
      const rawMessage =
        (typeof errObj?.message === "string" && errObj.message) ||
        (typeof parsed?.error_message === "string" && parsed.error_message) ||
        (typeof parsed?.error_description === "string" && parsed.error_description) ||
        `Instagram Graph API returned HTTP ${response.status}.`;
      const rawType = typeof errObj?.type === "string" ? errObj.type : null;

      throw classifyGraphError({
        code: typeof rawCode === "number" || typeof rawCode === "string" ? rawCode : null,
        subcode: rawSubcode,
        type: rawType,
        message: rawMessage,
        status: response.status,
        retryAfterHeader: response.headers.get("retry-after"),
        isPostMutation: method === "POST",
      });
    }

    if (!parsed) {
      throw new ProviderError({
        kind: method === "POST" ? "outcome_unknown" : "transient",
        code: "META_INVALID_JSON_RESPONSE",
        message: "Instagram API returned non-JSON response.",
        httpStatus: response.status,
      });
    }

    return parsed as T;
  }
}

interface ShortLivedTokenEntry {
  access_token?: string;
  user_id?: string | number;
  permissions?: string[] | string;
}

export function extractShortLivedToken(
  raw: Record<string, unknown>
): { accessToken: string; userId: string | null; permissions: string[] } {
  let entry: ShortLivedTokenEntry | undefined;
  if (Array.isArray(raw.data) && raw.data.length > 0) {
    entry = raw.data[0] as ShortLivedTokenEntry;
  } else {
    entry = raw as unknown as ShortLivedTokenEntry;
  }

  const accessToken = typeof entry?.access_token === "string" ? entry.access_token.trim() : "";
  if (!accessToken) {
    throw new ProviderError({
      kind: "auth",
      code: "META_SHORT_TOKEN_MISSING",
      message: "Instagram token exchange did not return an access_token.",
    });
  }

  const userId =
    entry?.user_id !== undefined && entry?.user_id !== null
      ? String(entry.user_id)
      : null;

  const permissions = Array.isArray(entry?.permissions)
    ? entry.permissions.map(String)
    : typeof entry?.permissions === "string"
      ? entry.permissions
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  return { accessToken, userId, permissions };
}

export function classifyCredentialsProbeResponse(
  status: number,
  body: Record<string, unknown>
): AppCredentialsCheckStatus {
  const errObj =
    typeof body.error === "object" && body.error !== null
      ? (body.error as Record<string, unknown>)
      : body;
  const code = Number(errObj?.code ?? 0);
  const subcode = Number(errObj?.error_subcode ?? 0);
  const message = String(
    errObj?.message || body.error_message || body.error_description || ""
  ).toLowerCase();

  if (
    message.includes("client_secret") ||
    message.includes("invalid client secret") ||
    message.includes("invalid client_id") ||
    message.includes("invalid platform app") ||
    message.includes("error validating client secret") ||
    message.includes("could not find application") ||
    subcode === 1 ||
    code === 101
  ) {
    return "invalid";
  }

  if (
    code === 100 ||
    message.includes("invalid verification code") ||
    message.includes("authorization code") ||
    message.includes("invalid grant") ||
    status === 400
  ) {
    return "valid";
  }

  return "unknown";
}

export function toPlatformInstagramMessage(
  message: OutboundMessagePayload,
  options?: SendMessageOptions
): Record<string, unknown> {
  const cleanText = message.text.trim().slice(0, DM_TEXT_LIMIT);
  const buttons = (message.buttons || []).slice(0, DM_BUTTONS_LIMIT);

  const base: Record<string, unknown> =
    buttons.length > 0
      ? {
          attachment: {
            type: "template",
            payload: {
              template_type: "button",
              text: cleanText,
              buttons: buttons.map((btn) =>
                btn.type === "web_url"
                  ? {
                      type: "web_url",
                      url: btn.url.slice(0, URL_LIMIT),
                      title: btn.label.slice(0, BUTTON_LABEL_LIMIT),
                    }
                  : {
                      type: "postback",
                      title: btn.label.slice(0, BUTTON_LABEL_LIMIT),
                      payload: btn.payload.slice(0, 1000),
                    }
              ),
            },
          },
        }
      : { text: cleanText };

  if (options?.quickReplies && options.quickReplies.length > 0) {
    base.quick_replies = options.quickReplies.slice(0, 13).map((qr) => ({
      content_type: "text",
      title: qr.label.slice(0, BUTTON_LABEL_LIMIT),
      payload: qr.payload.slice(0, 1000),
    }));
  }

  return base;
}

export function normalizeAccountType(rawType?: string | null): "BUSINESS" | "CREATOR" {
  const upper = (rawType || "").trim().toUpperCase();
  if (upper === "PERSONAL") {
    throw new ProviderError({
      kind: "unsupported_account",
      code: "PERSONAL_ACCOUNT_UNSUPPORTED",
      message:
        "PERSONAL Instagram accounts are not supported. Switch to a Professional (Business or Creator) account in Instagram.",
      httpStatus: 422,
    });
  }
  if (upper === "BUSINESS") return "BUSINESS";
  return "CREATOR";
}

export class InstagramProvider implements ChannelProvider {
  public readonly channelType = "INSTAGRAM" as const;
  public readonly providerMode = "live" as const;
  public readonly capabilities = INSTAGRAM_PROVIDER_CAPABILITIES;

  private readonly envConfig: InstadmProviderEnvConfig;
  private readonly client: InstagramGraphClient;
  private readonly facebookClient: InstagramGraphClient | null;
  private readonly fetchImpl: typeof fetch;
  private readonly oauthTokenUrl: string;
  private readonly graphHost: string;

  constructor(options: {
    envConfig: InstadmProviderEnvConfig;
    fetchImpl?: typeof fetch;
    graphBaseUrl?: string;
    graphHost?: string;
    oauthTokenUrl?: string;
  }) {
    this.envConfig = options.envConfig;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.graphHost = (options.graphHost || GRAPH_HOST).replace(/\/+$/, "");
    this.client = new InstagramGraphClient({
      graphApiVersion: this.envConfig.graphApiVersion,
      baseUrl: options.graphBaseUrl ?? `${this.graphHost}/${this.envConfig.graphApiVersion}`,
      fetchImpl: this.fetchImpl,
    });
    this.facebookClient = options.graphBaseUrl
      ? null
      : new InstagramGraphClient({
          graphApiVersion: this.envConfig.graphApiVersion,
          baseUrl: `https://graph.facebook.com/${this.envConfig.graphApiVersion}`,
          fetchImpl: this.fetchImpl,
        });
    this.oauthTokenUrl = options.oauthTokenUrl ?? OAUTH_TOKEN_URL;
  }

  private clientForSession(session?: ChannelSession): InstagramGraphClient {
    if (session?.loginProduct === "facebook_login" && this.facebookClient) {
      return this.facebookClient;
    }
    return this.client;
  }

  public isConfigured(): boolean {
    return this.envConfig.hasInstagramAppConfig;
  }

  public async checkAppCredentials(): Promise<AppCredentialsCheckStatus> {
    if (!this.isConfigured()) return "not_configured";

    const form = new URLSearchParams();
    form.set("client_id", this.envConfig.instagramAppId);
    form.set("client_secret", this.envConfig.instagramAppSecret);
    form.set("grant_type", "authorization_code");
    form.set(
      "redirect_uri",
      this.envConfig.instagramRedirectUri || "https://biolio.site/api/instagram/callback"
    );
    form.set("code", PROBE_DUMMY_CODE);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    try {
      const resp = await this.fetchImpl(this.oauthTokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: controller.signal,
        cache: "no-store",
      });
      const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      return classifyCredentialsProbeResponse(resp.status, json);
    } catch {
      return "unknown";
    } finally {
      clearTimeout(timer);
    }
  }

  public getAuthorizationUrl(params: { state: string; redirectUri: string }): string {
    if (!this.envConfig.instagramAppId) {
      throw new ProviderError({
        kind: "rejected",
        code: "CHANNEL_NOT_CONFIGURED",
        message: "INSTAGRAM_APP_ID is not configured on this server.",
        httpStatus: 503,
      });
    }

    const effectiveRedirectUri =
      this.envConfig.instagramRedirectUri || params.redirectUri;
    const url = new URL(OAUTH_AUTHORIZE_URL);
    url.searchParams.set("enable_fb_login", "0");
    url.searchParams.set("force_authentication", "1");
    url.searchParams.set("client_id", this.envConfig.instagramAppId);
    url.searchParams.set("redirect_uri", effectiveRedirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", INSTAGRAM_LOGIN_REQUIRED_SCOPES.join(","));
    url.searchParams.set("state", params.state);
    return url.toString();
  }

  public async completeAuthorization(params: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectedAccountProfile> {
    if (!this.isConfigured()) {
      throw new ProviderError({
        kind: "rejected",
        code: "CHANNEL_NOT_CONFIGURED",
        message: "INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET are required.",
        httpStatus: 503,
      });
    }

    const effectiveRedirectUri =
      this.envConfig.instagramRedirectUri || params.redirectUri;

    const shortRes = await this.client.request<Record<string, unknown>>(
      this.oauthTokenUrl,
      {
        method: "POST",
        formBody: {
          client_id: this.envConfig.instagramAppId,
          client_secret: this.envConfig.instagramAppSecret,
          grant_type: "authorization_code",
          redirect_uri: effectiveRedirectUri,
          code: params.code,
        },
      }
    );
    const shortLived = extractShortLivedToken(shortRes);

    const longRes = await this.client.request<{
      access_token?: string;
      token_type?: string;
      expires_in?: number;
    }>(`${this.graphHost}/access_token`, {
      method: "GET",
      accessToken: shortLived.accessToken,
      tokenIn: "query",
      query: {
        grant_type: "ig_exchange_token",
        client_secret: this.envConfig.instagramAppSecret,
      },
    });

    const longLivedToken = (longRes.access_token || "").trim();
    if (!longLivedToken) {
      throw new ProviderError({
        kind: "auth",
        code: "META_LONG_TOKEN_MISSING",
        message: "Instagram token exchange failed to issue a long-lived token.",
      });
    }

    const expiresInSec =
      typeof longRes.expires_in === "number" && longRes.expires_in > 0
        ? longRes.expires_in
        : 60 * 24 * 60 * 60;
    const expiresAt = new Date(Date.now() + expiresInSec * 1000);

    const profile = await this.client.request<{
      id?: string;
      user_id?: string;
      username?: string;
      name?: string;
      account_type?: string;
      profile_picture_url?: string;
    }>("me", {
      method: "GET",
      accessToken: longLivedToken,
      query: { fields: PROFILE_FIELDS },
    });

    const externalId = String(profile.user_id || profile.id || shortLived.userId || "").trim();
    const username = String(profile.username || "").trim();
    if (!externalId || !username) {
      throw new ProviderError({
        kind: "rejected",
        code: "META_PROFILE_INCOMPLETE",
        message: "Instagram profile response did not include account ID and username.",
      });
    }

    const accountType = normalizeAccountType(profile.account_type);
    const grantedScopes =
      shortLived.permissions.length > 0
        ? shortLived.permissions
        : [...INSTAGRAM_LOGIN_REQUIRED_SCOPES];

    return {
      externalId,
      username,
      displayName: (profile.name || username).trim(),
      accountType,
      avatarUrl: profile.profile_picture_url || null,
      grantedScopes,
      credentials: { accessToken: longLivedToken },
      expiresAt,
      loginProduct: "instagram_login",
    };
  }

  public async refreshCredentials(
    credentials: ChannelCredentials
  ): Promise<RefreshedCredentials> {
    const res = await this.client.request<{
      access_token?: string;
      expires_in?: number;
    }>(`${this.graphHost}/refresh_access_token`, {
      method: "GET",
      accessToken: credentials.accessToken,
      tokenIn: "query",
      query: { grant_type: "ig_refresh_token" },
    });

    const accessToken = (res.access_token || "").trim();
    if (!accessToken) {
      throw new ProviderError({
        kind: "auth",
        code: "META_REFRESH_EMPTY",
        message: "Instagram token refresh did not return a new access_token.",
      });
    }

    const expiresInSec =
      typeof res.expires_in === "number" && res.expires_in > 0
        ? res.expires_in
        : 60 * 24 * 60 * 60;

    return {
      credentials: { accessToken },
      expiresAt: new Date(Date.now() + expiresInSec * 1000),
    };
  }

  public async getAccountProfile(session: ChannelSession) {
    const profile = await this.client.request<{
      id?: string;
      user_id?: string;
      username?: string;
      name?: string;
      account_type?: string;
      profile_picture_url?: string;
    }>("me", {
      method: "GET",
      accessToken: session.accessToken,
      query: { fields: PROFILE_FIELDS },
    });

    const accountType = normalizeAccountType(profile.account_type);
    return {
      externalId: String(profile.user_id || profile.id || session.externalAccountId),
      username: (profile.username || session.username).trim(),
      displayName: (profile.name || profile.username || session.username).trim(),
      accountType,
      avatarUrl: profile.profile_picture_url || null,
    };
  }

  public async subscribeWebhooks(
    session: ChannelSession
  ): Promise<WebhookSubscriptionResult> {
    const fields = [...INSTAGRAM_WEBHOOK_SUBSCRIPTION_FIELDS];
    try {
      const res = await this.client.request<{ success?: boolean }>(
        `${session.externalAccountId}/subscribed_apps`,
        {
          method: "POST",
          accessToken: session.accessToken,
          query: { subscribed_fields: fields.join(",") },
        }
      );
      return {
        subscribed: res.success !== false,
        fields,
        errorCode: null,
        errorMessage: null,
      };
    } catch (err) {
      if (err instanceof ProviderError && err.kind === "auth") {
        throw err;
      }
      return {
        subscribed: false,
        fields,
        errorCode: err instanceof ProviderError ? err.code : "WEBHOOK_SUBSCRIBE_FAILED",
        errorMessage:
          err instanceof Error ? err.message : "Failed to subscribe webhooks.",
      };
    }
  }

  public verifyWebhookSubscription(query: WebhookVerificationQuery): string | null {
    const expected = this.envConfig.webhookVerifyToken;
    if (!expected || query.mode !== "subscribe" || !query.verifyToken || !query.challenge) {
      return null;
    }
    const actualHash = crypto
      .createHash("sha256")
      .update(query.verifyToken, "utf8")
      .digest();
    const expectedHash = crypto
      .createHash("sha256")
      .update(expected, "utf8")
      .digest();
    if (!crypto.timingSafeEqual(actualHash, expectedHash)) {
      return null;
    }
    if (!/^[A-Za-z0-9._-]{1,256}$/.test(query.challenge)) {
      return null;
    }
    return query.challenge;
  }

  public verifyWebhookSignature(
    rawBody: string | Buffer,
    signatureHeader: string | null
  ): boolean {
    const secret = this.envConfig.instagramAppSecret;
    const match = signatureHeader
      ? /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim())
      : null;
    if (!secret || !match) {
      return false;
    }
    const bodyBuf = Buffer.isBuffer(rawBody)
      ? rawBody
      : Buffer.from(rawBody, "utf8");
    const expectedDigest = crypto
      .createHmac("sha256", secret)
      .update(bodyBuf)
      .digest();
    const actualDigest = Buffer.from(match[1], "hex");
    return (
      actualDigest.length === expectedDigest.length &&
      crypto.timingSafeEqual(actualDigest, expectedDigest)
    );
  }

  public async listMedia(
    session: ChannelSession,
    limit = 30
  ): Promise<InstagramMediaItem[]> {
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const res = await this.client.request<{ data?: Array<Record<string, unknown>> }>(
      `${session.externalAccountId}/media`,
      {
        method: "GET",
        accessToken: session.accessToken,
        query: { fields: MEDIA_FIELDS, limit: bounded },
      }
    );

    return (res.data || []).map((item) => ({
      id: String(item.id || ""),
      caption: typeof item.caption === "string" ? item.caption : null,
      mediaType: String(item.media_type || "IMAGE"),
      thumbnailUrl:
        typeof item.thumbnail_url === "string"
          ? item.thumbnail_url
          : typeof item.media_url === "string"
            ? item.media_url
            : null,
      mediaUrl: typeof item.media_url === "string" ? item.media_url : null,
      permalink: typeof item.permalink === "string" ? item.permalink : null,
      publishedAt: typeof item.timestamp === "string" ? item.timestamp : null,
    }));
  }

  public async getMedia(
    session: ChannelSession,
    mediaId: string
  ): Promise<InstagramMediaItem | null> {
    try {
      const item = await this.client.request<Record<string, unknown>>(mediaId, {
        method: "GET",
        accessToken: session.accessToken,
        query: { fields: MEDIA_FIELDS },
      });
      if (!item.id) return null;
      return {
        id: String(item.id),
        caption: typeof item.caption === "string" ? item.caption : null,
        mediaType: String(item.media_type || "IMAGE"),
        thumbnailUrl:
          typeof item.thumbnail_url === "string"
            ? item.thumbnail_url
            : typeof item.media_url === "string"
              ? item.media_url
              : null,
        mediaUrl: typeof item.media_url === "string" ? item.media_url : null,
        permalink: typeof item.permalink === "string" ? item.permalink : null,
        publishedAt: typeof item.timestamp === "string" ? item.timestamp : null,
      };
    } catch (err) {
      if (err instanceof ProviderError && err.kind === "rejected") {
        return null;
      }
      throw err;
    }
  }

  public async listConversations(
    session: ChannelSession,
    limit = 25
  ): Promise<InstagramConversationSummary[]> {
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 50);
    const res = await this.client.request<{
      data?: Array<{
        id?: string;
        updated_time?: string;
        participants?: { data?: Array<{ id?: string; username?: string }> };
        messages?: { data?: Array<{ message?: string }> };
      }>;
    }>(`${session.externalAccountId}/conversations`, {
      method: "GET",
      accessToken: session.accessToken,
      query: {
        platform: "instagram",
        fields: "id,updated_time,participants{id,username},messages.limit(1){message}",
        limit: bounded,
      },
    });

    return (res.data || []).map((conv) => {
      const other =
        conv.participants?.data?.find(
          (p) => p.id && p.id !== session.externalAccountId
        ) || conv.participants?.data?.[0];
      return {
        id: String(conv.id || ""),
        participant: {
          id: String(other?.id || ""),
          username: other?.username || null,
        },
        lastMessage: conv.messages?.data?.[0]?.message || null,
        updatedAt: conv.updated_time || null,
      };
    });
  }

  public async listMessages(
    session: ChannelSession,
    conversationId: string
  ): Promise<InstagramConversationMessage[]> {
    const res = await this.client.request<{
      messages?: {
        data?: Array<{
          id?: string;
          message?: string;
          created_time?: string;
          from?: { id?: string };
        }>;
      };
    }>(conversationId, {
      method: "GET",
      accessToken: session.accessToken,
      query: { fields: "messages.limit(25){id,message,created_time,from}" },
    });

    const items = (res.messages?.data || []).map((m) => ({
      id: String(m.id || ""),
      text: String(m.message || ""),
      fromSelf: m.from?.id === session.externalAccountId,
      createdAt: m.created_time || new Date().toISOString(),
    }));

    return items.reverse();
  }

  public async sendPrivateReply(
    session: ChannelSession,
    commentId: string,
    message: OutboundMessagePayload
  ): Promise<SendActionResult> {
    const res = await this.clientForSession(session).request<{ message_id?: string }>(
      `${session.externalAccountId}/messages`,
      {
        method: "POST",
        accessToken: session.accessToken,
        jsonBody: {
          recipient: { comment_id: commentId },
          message: toPlatformInstagramMessage(message),
        },
      }
    );
    const providerMessageId = String(res.message_id || "").trim();
    if (!providerMessageId) {
      throw new ProviderError({
        kind: "outcome_unknown",
        code: "META_EMPTY_MESSAGE_ID",
        message: "Instagram API returned 200 without message_id for sendPrivateReply.",
        httpStatus: 200,
      });
    }
    return { providerMessageId };
  }

  public async sendMessage(
    session: ChannelSession,
    recipientId: string,
    message: OutboundMessagePayload,
    options?: SendMessageOptions
  ): Promise<SendActionResult> {
    const res = await this.clientForSession(session).request<{ message_id?: string }>(
      `${session.externalAccountId}/messages`,
      {
        method: "POST",
        accessToken: session.accessToken,
        jsonBody: {
          recipient: { id: recipientId },
          message: toPlatformInstagramMessage(message, options),
        },
      }
    );
    const providerMessageId = String(res.message_id || "").trim();
    if (!providerMessageId) {
      throw new ProviderError({
        kind: "outcome_unknown",
        code: "META_EMPTY_MESSAGE_ID",
        message: "Instagram API returned 200 without message_id for sendMessage.",
        httpStatus: 200,
      });
    }
    return { providerMessageId };
  }

  public async replyToComment(
    session: ChannelSession,
    commentId: string,
    text: string
  ): Promise<SendActionResult> {
    const res = await this.clientForSession(session).request<{ id?: string }>(
      `${commentId}/replies`,
      {
        method: "POST",
        accessToken: session.accessToken,
        jsonBody: {
          message: text.trim().slice(0, PUBLIC_REPLY_LIMIT),
        },
      }
    );
    const providerMessageId = String(res.id || "").trim();
    if (!providerMessageId) {
      throw new ProviderError({
        kind: "outcome_unknown",
        code: "META_EMPTY_COMMENT_REPLY_ID",
        message: "Instagram API returned 200 without reply id for replyToComment.",
        httpStatus: 200,
      });
    }
    return { providerMessageId };
  }

  public async getContactProfile(
    session: ChannelSession,
    contactExternalId: string
  ): Promise<ContactLookupResult> {
    try {
      const res = await this.clientForSession(session).request<{
        username?: string;
        is_user_follow_business?: boolean;
      }>(contactExternalId, {
        method: "GET",
        accessToken: session.accessToken,
        query: { fields: "username,is_user_follow_business" },
      });
      return {
        username: typeof res.username === "string" ? res.username : null,
        followsBusiness:
          typeof res.is_user_follow_business === "boolean"
            ? res.is_user_follow_business
            : null,
      };
    } catch (err) {
      if (err instanceof ProviderError && err.kind === "auth") {
        throw err;
      }
      return { username: null, followsBusiness: null };
    }
  }
}
