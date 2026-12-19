import "server-only";
import crypto from "node:crypto";
import type { Json } from "@/src/types/database.types";
import { CONVERSA_LIMITS } from "@/lib/server/instagram/conversa-core";
import { INSTAGRAM_PROVIDER_CAPABILITIES } from "@/lib/server/instadm/providers/instagram/core";
import { ProviderError } from "@/lib/server/instadm/providers/errors";
import { evaluateSandboxSimulatedFault } from "@/lib/server/instadm/providers/dispatch-core";
import {
  buildDeterministicSandboxMedia,
  deterministicSandboxUserId,
  generateSandboxAccountIdentity,
  isSandboxFollower,
  normalizeSandboxUsername,
} from "@/lib/server/instadm/providers/sandbox/sandbox-events";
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
import { createAdminClient } from "@/lib/supabase/admin";

type AdminDbClient = ReturnType<typeof createAdminClient>;

/**
 * Stateful PostgreSQL-backed Sandbox Instagram Provider (`provider_mode = 'sandbox'`).
 *
 * Replaces real Meta Graph API calls with deterministic local simulation stored in
 * `public.instadm_sandbox_messages` and `public.instadm_media_cache` (zero Redis/network).
 */
export class SandboxInstagramProvider implements ChannelProvider {
  public readonly channelType = "INSTAGRAM" as const;
  public readonly providerMode = "sandbox" as const;
  public readonly capabilities = INSTAGRAM_PROVIDER_CAPABILITIES;

  private readonly adminDb: AdminDbClient;

  constructor(options?: { adminDb?: AdminDbClient }) {
    this.adminDb = options?.adminDb ?? createAdminClient();
  }

  public isConfigured(): boolean {
    return true;
  }

  public async checkAppCredentials(): Promise<AppCredentialsCheckStatus> {
    return "unknown";
  }

  public getAuthorizationUrl(params: { state: string; redirectUri: string }): string {
    const url = new URL(params.redirectUri);
    url.searchParams.set("code", `sandbox_code_${crypto.randomBytes(6).toString("hex")}`);
    url.searchParams.set("state", params.state);
    return url.toString();
  }

  public async completeAuthorization(params: {
    code: string;
    redirectUri: string;
    preferredUsername?: string;
    existingIdentity?: {
      externalId: string;
      username: string;
      displayName: string;
      accountType: "BUSINESS" | "CREATOR";
    };
  }): Promise<ConnectedAccountProfile> {
    void params.redirectUri;
    const identity =
      params.existingIdentity ?? generateSandboxAccountIdentity(params.preferredUsername);
    const token = `sbx_ig_tok_${crypto.randomBytes(16).toString("hex")}`;
    const expiresAt = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);

    return {
      externalId: identity.externalId,
      username: identity.username,
      displayName: identity.displayName,
      accountType: identity.accountType,
      avatarUrl: null,
      grantedScopes: [
        "instagram_business_basic",
        "instagram_business_manage_messages",
        "instagram_business_manage_comments",
      ],
      credentials: { accessToken: token },
      expiresAt,
      loginProduct: "sandbox",
    };
  }

  public async refreshCredentials(
    credentials: ChannelCredentials
  ): Promise<RefreshedCredentials> {
    if (!credentials.accessToken || credentials.accessToken.includes("revoked")) {
      throw new ProviderError({
        kind: "auth",
        code: "SANDBOX_TOKEN_REVOKED",
        message: "Sandbox token simulated revocation requires reconnect.",
        httpStatus: 401,
      });
    }
    return {
      credentials: {
        accessToken: `sbx_ig_tok_ref_${crypto.randomBytes(12).toString("hex")}`,
      },
      expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
    };
  }

  public async getAccountProfile(session: ChannelSession) {
    return {
      externalId: session.externalAccountId,
      username: session.username,
      displayName: `@${session.username} (Sandbox)`,
      accountType: "CREATOR" as const,
      avatarUrl: null,
    };
  }

  public async subscribeWebhooks(
    session: ChannelSession
  ): Promise<WebhookSubscriptionResult> {
    void session;
    return {
      subscribed: true,
      fields: ["comments", "messages", "messaging_postbacks"],
      errorCode: null,
      errorMessage: null,
    };
  }

  public verifyWebhookSubscription(query: WebhookVerificationQuery): string | null {
    const expected = (process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN || "biolio_sandbox_verify").trim();
    if (
      query.mode === "subscribe" &&
      query.verifyToken === expected &&
      query.challenge &&
      /^[\w-]{1,128}$/.test(query.challenge)
    ) {
      return query.challenge;
    }
    return null;
  }

  public verifyWebhookSignature(
    rawBody: string,
    signatureHeader: string | null
  ): boolean {
    const secret = (
      process.env.INSTAGRAM_APP_SECRET ||
      process.env.META_APP_SECRET ||
      "biolio_sandbox_webhook_secret"
    ).trim();
    if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
      return false;
    }
    const actualHex = signatureHeader.slice(7).trim();
    const expectedHex = crypto
      .createHmac("sha256", secret)
      .update(rawBody, "utf8")
      .digest("hex");
    const a = Buffer.from(actualHex, "utf8");
    const b = Buffer.from(expectedHex, "utf8");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  public async syncMediaCache(
    workspaceId: string,
    connectionId: string,
    username: string
  ): Promise<InstagramMediaItem[]> {
    const items = buildDeterministicSandboxMedia(connectionId, username, 6);
    const { data: existingRows } = await this.adminDb
      .from("instadm_media_cache")
      .select("external_media_id")
      .eq("connection_id", connectionId)
      .eq("workspace_id", workspaceId);

    const existingIds = new Set((existingRows || []).map((r) => r.external_media_id));
    const missing = items.filter((item) => !existingIds.has(item.id));
    if (missing.length > 0) {
      await this.adminDb.from("instadm_media_cache").insert(
        missing.map((item) => ({
          workspace_id: workspaceId,
          connection_id: connectionId,
          external_media_id: item.id,
          media_type: item.mediaType,
          caption: item.caption,
          thumbnail_url: item.thumbnailUrl,
          media_url: item.mediaUrl,
          permalink: item.permalink,
          published_at: item.publishedAt,
        }))
      );
    }
    return items;
  }

  public async listMedia(
    session: ChannelSession,
    limit = 30
  ): Promise<InstagramMediaItem[]> {
    const bounded = Math.min(Math.max(Math.trunc(limit), 1), 100);
    const { data: cached } = await this.adminDb
      .from("instadm_media_cache")
      .select(
        "external_media_id, caption, media_type, thumbnail_url, media_url, permalink, published_at"
      )
      .eq("connection_id", session.connectionId)
      .eq("workspace_id", session.workspaceId)
      .order("published_at", { ascending: false })
      .limit(bounded);

    if (cached && cached.length > 0) {
      return cached.map((row) => ({
        id: row.external_media_id,
        caption: row.caption,
        mediaType: row.media_type,
        thumbnailUrl: row.thumbnail_url,
        mediaUrl: row.media_url,
        permalink: row.permalink,
        publishedAt: row.published_at,
      }));
    }

    return this.syncMediaCache(
      session.workspaceId,
      session.connectionId,
      session.username
    );
  }

  public async getMedia(
    session: ChannelSession,
    mediaId: string
  ): Promise<InstagramMediaItem | null> {
    const items = await this.listMedia(session, 30);
    return items.find((m) => m.id === mediaId) ?? null;
  }

  public async seedInitialSandboxConversation(
    workspaceId: string,
    connectionId: string
  ): Promise<void> {
    const { data: existing } = await this.adminDb
      .from("instadm_sandbox_messages")
      .select("id")
      .eq("connection_id", connectionId)
      .eq("workspace_id", workspaceId)
      .limit(1);

    if (existing && existing.length > 0) return;

    const sampleUser = "alex.creator";
    const sampleSenderId = deterministicSandboxUserId(sampleUser);
    const convId = `sbx_conv_${sampleSenderId}`;

    await this.adminDb.rpc("instadm_sandbox_record_message", {
      p_workspace_id: workspaceId,
      p_connection_id: connectionId,
      p_direction: "inbound",
      p_kind: "message",
      p_recipient_external_id: sampleSenderId,
      p_recipient_username: sampleUser,
      p_conversation_id: convId,
      p_message_text: "Hey! Loved your latest reel — where can I find the setup link?",
      p_metadata: { seeded: true },
    });
  }

  private encodeSandboxCursor(createdAt: string, id: string): string {
    return Buffer.from(JSON.stringify({ t: createdAt, i: id }), "utf8").toString(
      "base64url"
    );
  }

  private decodeSandboxCursor(
    raw: string | null | undefined
  ): { createdAt: string; id: string } | null {
    if (!raw || typeof raw !== "string") return null;
    try {
      const parsed = JSON.parse(
        Buffer.from(raw.trim(), "base64url").toString("utf8")
      ) as { t?: unknown; i?: unknown };
      if (typeof parsed.t !== "string" || typeof parsed.i !== "string") {
        return null;
      }
      if (!Number.isFinite(Date.parse(parsed.t))) return null;
      if (!/^[0-9a-f-]{36}$/i.test(parsed.i)) return null;
      return { createdAt: parsed.t, id: parsed.i };
    } catch {
      return null;
    }
  }

  public async listConversationsPage(
    session: ChannelSession,
    options?: { limit?: number; cursor?: string | null }
  ): Promise<{
    items: InstagramConversationSummary[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    const limit = Math.min(Math.max(Math.trunc(options?.limit ?? 25), 1), 50);
    const decoded = this.decodeSandboxCursor(options?.cursor);
    const byConv = new Map<string, InstagramConversationSummary>();
    let lastAnchor: { createdAt: string; id: string } | null = decoded;
    let rawCursor = decoded;
    let exhausted = false;
    const rawPageSize = 250;
    let scannedRows = 0;
    const maxScanRows = 2000;

    while (byConv.size < limit + 1 && scannedRows < maxScanRows && !exhausted) {
      let query = this.adminDb
        .from("instadm_sandbox_messages")
        .select(
          "id, conversation_id, recipient_external_id, recipient_username, message_text, created_at"
        )
        .eq("connection_id", session.connectionId)
        .eq("workspace_id", session.workspaceId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(rawPageSize);

      if (rawCursor) {
        // Strict ISO timestamp + UUID validated above before constructing filter.
        query = query.or(
          `created_at.lt.${rawCursor.createdAt},and(created_at.eq.${rawCursor.createdAt},id.lt.${rawCursor.id})`
        );
      }

      const { data: rows, error } = await query;
      if (error || !rows || rows.length === 0) {
        exhausted = true;
        break;
      }

      scannedRows += rows.length;
      for (const row of rows) {
        rawCursor = { createdAt: row.created_at, id: row.id };
        const convId =
          row.conversation_id || `sbx_conv_${row.recipient_external_id}`;
        if (byConv.has(convId)) continue;
        byConv.set(convId, {
          id: convId,
          participant: {
            id: row.recipient_external_id,
            username: row.recipient_username || null,
          },
          lastMessage: row.message_text || null,
          updatedAt: row.created_at,
        });
        if (byConv.size <= limit) {
          lastAnchor = { createdAt: row.created_at, id: row.id };
        }
        if (byConv.size >= limit + 1) break;
      }

      if (rows.length < rawPageSize) {
        exhausted = true;
      }
    }

    const all = Array.from(byConv.values());
    const hasMore = all.length > limit;
    const items = all.slice(0, limit);
    return {
      items,
      nextCursor:
        hasMore && lastAnchor
          ? this.encodeSandboxCursor(lastAnchor.createdAt, lastAnchor.id)
          : null,
      hasMore,
    };
  }

  public async listConversations(
    session: ChannelSession,
    limit = 25
  ): Promise<InstagramConversationSummary[]> {
    const page = await this.listConversationsPage(session, { limit });
    return page.items;
  }

  public async listMessagesPage(
    session: ChannelSession,
    conversationId: string,
    options?: { limit?: number; beforeCursor?: string | null }
  ): Promise<{
    items: InstagramConversationMessage[];
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    const limit = Math.min(Math.max(Math.trunc(options?.limit ?? 50), 1), 100);
    const decoded = this.decodeSandboxCursor(options?.beforeCursor);
    const recipientFromConv = conversationId.startsWith("sbx_conv_")
      ? conversationId.slice("sbx_conv_".length)
      : "";

    const buildQuery = (filterByRecipient: boolean) => {
      let q = this.adminDb
        .from("instadm_sandbox_messages")
        .select("id, provider_message_id, message_text, direction, created_at")
        .eq("connection_id", session.connectionId)
        .eq("workspace_id", session.workspaceId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(limit + 1);
      q = filterByRecipient
        ? q.eq("recipient_external_id", recipientFromConv)
        : q.eq("conversation_id", conversationId);
      if (decoded) {
        q = q.or(
          `created_at.lt.${decoded.createdAt},and(created_at.eq.${decoded.createdAt},id.lt.${decoded.id})`
        );
      }
      return q;
    };

    const { data: exactRows, error: exactErr } = await buildQuery(false);
    if (exactErr) {
      return { items: [], nextCursor: null, hasMore: false };
    }
    let rows = exactRows || [];
    if (rows.length === 0 && recipientFromConv) {
      const { data: fallbackRows } = await buildQuery(true);
      rows = fallbackRows || [];
    }

    const hasMore = rows.length > limit;
    const pageRowsDesc = rows.slice(0, limit);
    const oldest = pageRowsDesc.at(-1);
    const items = [...pageRowsDesc].reverse().map((row) => ({
      id: row.provider_message_id || row.id,
      text: row.message_text,
      fromSelf: row.direction === "outbound",
      createdAt: row.created_at,
    }));

    return {
      items,
      nextCursor:
        hasMore && oldest
          ? this.encodeSandboxCursor(oldest.created_at, oldest.id)
          : null,
      hasMore,
    };
  }

  public async listMessages(
    session: ChannelSession,
    conversationId: string
  ): Promise<InstagramConversationMessage[]> {
    const page = await this.listMessagesPage(session, conversationId, { limit: 100 });
    return page.items;
  }

  public async sendPrivateReply(
    session: ChannelSession,
    commentId: string,
    message: OutboundMessagePayload
  ): Promise<SendActionResult> {
    const cleanCommentId = commentId.trim();
    const { data: commentRow, error: commentErr } = await this.adminDb
      .from("instadm_sandbox_messages")
      .select("recipient_external_id, recipient_username, media_id")
      .eq("connection_id", session.connectionId)
      .eq("comment_id", cleanCommentId)
      .eq("kind", "comment")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (commentErr) {
      throw new ProviderError({
        kind: "transient",
        code: "SANDBOX_DB_READ_FAILED",
        message: commentErr.message,
        httpStatus: 503,
      });
    }

    const recipientId = commentRow?.recipient_external_id || `sbx_commenter_${cleanCommentId}`;
    const simulatedFault = evaluateSandboxSimulatedFault("sandbox", [
      cleanCommentId,
      recipientId,
      commentRow?.recipient_username,
      message.text,
    ]);
    if (simulatedFault) {
      throw new ProviderError(simulatedFault);
    }

    // Enforce Meta's single-private-reply-per-comment limit in sandbox
    const { data: alreadySent, error: dupCheckErr } = await this.adminDb
      .from("instadm_sandbox_messages")
      .select("id")
      .eq("connection_id", session.connectionId)
      .eq("comment_id", cleanCommentId)
      .eq("direction", "outbound")
      .eq("kind", "private_reply")
      .limit(1)
      .maybeSingle();

    if (dupCheckErr) {
      throw new ProviderError({
        kind: "transient",
        code: "SANDBOX_DB_READ_FAILED",
        message: dupCheckErr.message,
        httpStatus: 503,
      });
    }

    if (alreadySent) {
      throw new ProviderError({
        kind: "private_reply_used",
        code: "PRIVATE_REPLY_ALREADY_SENT",
        message: "A private reply was already sent for this sandbox comment.",
        subcode: 2534014,
        httpStatus: 400,
      });
    }

    const convId = `sbx_conv_${recipientId}`;
    const providerMessageId = `sbx_pr_${crypto.randomBytes(6).toString("hex")}`;

    const { error: writeErr } = await this.adminDb.rpc("instadm_sandbox_record_message", {
      p_workspace_id: session.workspaceId,
      p_connection_id: session.connectionId,
      p_direction: "outbound",
      p_kind: "private_reply",
      p_recipient_external_id: recipientId,
      p_recipient_username: commentRow?.recipient_username || undefined,
      p_comment_id: cleanCommentId,
      p_media_id: commentRow?.media_id || undefined,
      p_conversation_id: convId,
      p_message_text: message.text.trim().slice(0, CONVERSA_LIMITS.dmTextLength),
      p_buttons: (message.buttons || []) as unknown as Json,
      p_provider_message_id: providerMessageId,
    });

    if (writeErr) {
      throw new ProviderError({
        kind: "transient",
        code: "SANDBOX_RPC_WRITE_FAILED",
        message: writeErr.message,
        httpStatus: 503,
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
    const cleanRecipient = recipientId.trim();
    const convId = `sbx_conv_${cleanRecipient}`;
    const providerMessageId = `sbx_dm_${crypto.randomBytes(6).toString("hex")}`;

    const { data: existingPeer, error: peerErr } = await this.adminDb
      .from("instadm_sandbox_messages")
      .select("recipient_username")
      .eq("connection_id", session.connectionId)
      .eq("recipient_external_id", cleanRecipient)
      .not("recipient_username", "is", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (peerErr) {
      throw new ProviderError({
        kind: "transient",
        code: "SANDBOX_DB_READ_FAILED",
        message: peerErr.message,
        httpStatus: 503,
      });
    }

    const simulatedFault = evaluateSandboxSimulatedFault("sandbox", [
      cleanRecipient,
      existingPeer?.recipient_username,
      message.text,
    ]);
    if (simulatedFault) {
      throw new ProviderError(simulatedFault);
    }

    const { error: writeErr } = await this.adminDb.rpc("instadm_sandbox_record_message", {
      p_workspace_id: session.workspaceId,
      p_connection_id: session.connectionId,
      p_direction: "outbound",
      p_kind: "dm",
      p_recipient_external_id: cleanRecipient,
      p_recipient_username: existingPeer?.recipient_username || undefined,
      p_conversation_id: convId,
      p_message_text: message.text.trim().slice(0, CONVERSA_LIMITS.dmTextLength),
      p_buttons: (message.buttons || []) as unknown as Json,
      p_provider_message_id: providerMessageId,
      p_metadata: options?.quickReplies ? { quickReplies: options.quickReplies } : {},
    });

    if (writeErr) {
      throw new ProviderError({
        kind: "transient",
        code: "SANDBOX_RPC_WRITE_FAILED",
        message: writeErr.message,
        httpStatus: 503,
      });
    }

    return { providerMessageId };
  }

  public async replyToComment(
    session: ChannelSession,
    commentId: string,
    text: string
  ): Promise<SendActionResult> {
    const cleanCommentId = commentId.trim();
    const simulatedFault = evaluateSandboxSimulatedFault("sandbox", [
      cleanCommentId,
      text,
    ]);
    if (simulatedFault) {
      throw new ProviderError(simulatedFault);
    }

    const providerMessageId = `sbx_pub_${crypto.randomBytes(6).toString("hex")}`;
    const { error: writeErr } = await this.adminDb.rpc("instadm_sandbox_record_message", {
      p_workspace_id: session.workspaceId,
      p_connection_id: session.connectionId,
      p_direction: "outbound",
      p_kind: "public_reply",
      p_recipient_external_id: cleanCommentId,
      p_comment_id: cleanCommentId,
      p_message_text: text.trim().slice(0, CONVERSA_LIMITS.publicReplyLength),
      p_provider_message_id: providerMessageId,
    });

    if (writeErr) {
      throw new ProviderError({
        kind: "transient",
        code: "SANDBOX_RPC_WRITE_FAILED",
        message: writeErr.message,
        httpStatus: 503,
      });
    }

    return { providerMessageId };
  }

  public async getContactProfile(
    session: ChannelSession,
    contactExternalId: string
  ): Promise<ContactLookupResult> {
    const { data: contact } = await this.adminDb
      .from("instadm_contacts")
      .select("username")
      .eq("workspace_id", session.workspaceId)
      .eq("connection_id", session.connectionId)
      .eq("external_user_id", contactExternalId)
      .maybeSingle();

    let username = contact?.username || null;
    if (!username) {
      const { data: sandboxPeer } = await this.adminDb
        .from("instadm_sandbox_messages")
        .select("recipient_username")
        .eq("connection_id", session.connectionId)
        .eq("recipient_external_id", contactExternalId)
        .not("recipient_username", "is", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      username = sandboxPeer?.recipient_username || null;
    }

    if (!username && !contactExternalId.startsWith("sbx_user_")) {
      username = normalizeSandboxUsername(contactExternalId);
    }

    const checkSubject = `${username || ""} ${contactExternalId}`;
    return {
      username,
      followsBusiness: isSandboxFollower(checkSubject),
    };
  }
}
