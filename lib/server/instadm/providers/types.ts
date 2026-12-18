import type {
  ConversaChannelCapabilities,
  ConversaChannelType,
} from "@/lib/server/instagram/conversa-core";

export type InstadmProviderMode = "live" | "sandbox";
export type InstadmLoginProduct = "instagram_login" | "facebook_login" | "sandbox";
export type AppCredentialsCheckStatus = "valid" | "invalid" | "unknown" | "not_configured";

export type ProviderDispatchActionKind =
  | "private_reply"
  | "direct_message"
  | "public_reply";

export type ProviderDispatchOutcome =
  | "confirmed_acceptance"
  | "outcome_unknown"
  | "retryable_rejection"
  | "rate_limited"
  | "auth_failure"
  | "permission_failure"
  | "window_closed"
  | "invalid_recipient_or_media"
  | "unsupported_action"
  | "definitive_rejection";

export interface ProviderDispatchResult {
  ok: boolean;
  outcome: ProviderDispatchOutcome;
  providerMode: InstadmProviderMode;
  confirmationSemantics: "provider_accepted_not_read_receipt";
  providerMessageId: string | null;
  httpStatus: number | null;
  errorCode: string | null;
  errorSubcode: string | null;
  sanitizedSummary: string;
  retryAfterSeconds: number | null;
  cooldownSeconds: number | null;
  definitivelyUnsent: boolean;
  rateLimited?: boolean;
  requestDigest?: string;
}

export interface ChannelCredentials {
  accessToken: string;
  refreshToken?: string | null;
}

export interface ChannelSession {
  connectionId: string;
  workspaceId: string;
  channelType: "instagram" | "tiktok";
  providerMode: InstadmProviderMode;
  loginProduct?: InstadmLoginProduct;
  grantedScopes?: string[];
  capabilities?: Partial<ConversaChannelCapabilities>;
  externalAccountId: string;
  username: string;
  accessToken: string;
}

export interface ConnectedAccountProfile {
  externalId: string;
  username: string;
  displayName: string;
  accountType: "BUSINESS" | "CREATOR";
  avatarUrl: string | null;
  grantedScopes: string[];
  credentials: ChannelCredentials;
  expiresAt: Date | null;
  loginProduct: InstadmLoginProduct;
}

export interface RefreshedCredentials {
  credentials: ChannelCredentials;
  expiresAt: Date | null;
}

export interface WebhookSubscriptionResult {
  subscribed: boolean;
  fields: string[];
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface InstagramMediaItem {
  id: string;
  caption: string | null;
  mediaType: string;
  thumbnailUrl: string | null;
  mediaUrl: string | null;
  permalink: string | null;
  publishedAt: string | null;
}

export interface InstagramConversationSummary {
  id: string;
  participant: {
    id: string;
    username: string | null;
  };
  lastMessage: string | null;
  updatedAt: string | null;
}

export interface InstagramConversationMessage {
  id: string;
  text: string;
  fromSelf: boolean;
  createdAt: string;
}

export type OutboundButton =
  | { type: "web_url"; label: string; url: string }
  | { type: "postback"; label: string; payload: string };

export interface OutboundMessagePayload {
  text: string;
  buttons?: OutboundButton[];
}

export interface SendMessageOptions {
  quickReplies?: Array<{ label: string; payload: string }>;
}

export interface SendActionResult {
  providerMessageId: string;
}

export interface ContactLookupResult {
  username: string | null;
  followsBusiness: boolean | null;
}

export interface WebhookVerificationQuery {
  mode: string | null;
  verifyToken: string | null;
  challenge: string | null;
}

export interface ChannelProvider {
  readonly channelType: ConversaChannelType;
  readonly providerMode: InstadmProviderMode;
  readonly capabilities: ConversaChannelCapabilities;

  isConfigured(): boolean;
  checkAppCredentials(): Promise<AppCredentialsCheckStatus>;

  getAuthorizationUrl(params: {
    state: string;
    redirectUri: string;
  }): string;

  completeAuthorization(params: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectedAccountProfile>;

  refreshCredentials(credentials: ChannelCredentials): Promise<RefreshedCredentials>;

  getAccountProfile(session: ChannelSession): Promise<{
    externalId: string;
    username: string;
    displayName: string;
    accountType: "BUSINESS" | "CREATOR";
    avatarUrl: string | null;
  }>;

  subscribeWebhooks(session: ChannelSession): Promise<WebhookSubscriptionResult>;
  verifyWebhookSubscription(query: WebhookVerificationQuery): string | null;
  verifyWebhookSignature(rawBody: string, signatureHeader: string | null): boolean;

  listMedia(session: ChannelSession, limit?: number): Promise<InstagramMediaItem[]>;
  getMedia(session: ChannelSession, mediaId: string): Promise<InstagramMediaItem | null>;

  listConversations(
    session: ChannelSession,
    limit?: number
  ): Promise<InstagramConversationSummary[]>;

  listMessages(
    session: ChannelSession,
    conversationId: string
  ): Promise<InstagramConversationMessage[]>;

  sendPrivateReply(
    session: ChannelSession,
    commentId: string,
    message: OutboundMessagePayload
  ): Promise<SendActionResult>;

  sendMessage(
    session: ChannelSession,
    recipientId: string,
    message: OutboundMessagePayload,
    options?: SendMessageOptions
  ): Promise<SendActionResult>;

  replyToComment(
    session: ChannelSession,
    commentId: string,
    text: string
  ): Promise<SendActionResult>;

  getContactProfile(
    session: ChannelSession,
    contactExternalId: string
  ): Promise<ContactLookupResult>;
}
