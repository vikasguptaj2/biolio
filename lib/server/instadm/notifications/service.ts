import "server-only";
import crypto from "node:crypto";
import type { InstadmLocale } from "@/lib/instadm/i18n/types";
import { sendTransactionalMail } from "@/lib/server/email/mailer";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  buildNotificationDedupKey,
  buildOperationalNotificationEmail,
  isNotificationEnabledForKind,
  parseNotificationPreferencePatch,
  type InstadmNotificationDispatchResult,
  type InstadmNotificationKind,
  type InstadmNotificationPreferencesDto,
} from "@/lib/server/instadm/notifications/core";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/src/types/database.types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

function asObject(val: unknown): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) return {};
  return val as Record<string, unknown>;
}

function serializePreferencesRow(
  raw: Record<string, unknown>
): InstadmNotificationPreferencesDto {
  return {
    workspaceId: String(raw.workspace_id || ""),
    userId: String(raw.user_id || ""),
    locale: raw.locale === "es" ? "es" : "en",
    tokenExpiringEnabled: raw.token_expiring_enabled !== false,
    channelDisconnectedEnabled: raw.channel_disconnected_enabled !== false,
    criticalFailureEnabled: raw.critical_failure_enabled !== false,
    weeklyDigestEnabled: raw.weekly_digest_enabled === true,
    updatedAt: String(raw.updated_at || new Date().toISOString()),
  };
}

export function isOperationalMailConfigured(): boolean {
  const apiKey = (process.env.RESEND_API_KEY || "").trim();
  const from = (process.env.EMAIL_FROM || process.env.MAIL_FROM || "").trim();
  return Boolean(apiKey && from);
}

export function hashRecipientEmail(email: string): string {
  return crypto
    .createHash("sha256")
    .update(email.trim().toLowerCase(), "utf8")
    .digest("hex");
}

export async function getWorkspaceNotificationPreferences(
  ctx: Pick<InstadmAuthorizedContext, "workspaceId" | "userId">,
  defaultLocale: InstadmLocale = "en",
  db: AdminDbClient = createAdminClient()
): Promise<InstadmNotificationPreferencesDto> {
  const { data, error } = await db.rpc(
    "instadm_get_or_init_notification_preferences",
    {
      p_workspace_id: ctx.workspaceId,
      p_user_id: ctx.userId,
      p_default_locale: defaultLocale,
    }
  );

  if (error) {
    throw new RouteAccessError(
      500,
      "NOTIFICATION_PREFS_FAILED",
      "Could not load workspace notification preferences."
    );
  }

  const row = asObject(data);
  if (row.ok !== true || !row.preferences) {
    if (row.code === "FORBIDDEN") {
      throw new RouteAccessError(
        403,
        "FORBIDDEN",
        "Workspace notification preferences access denied."
      );
    }
    throw new RouteAccessError(
      500,
      "NOTIFICATION_PREFS_FAILED",
      "Could not load workspace notification preferences."
    );
  }

  return serializePreferencesRow(asObject(row.preferences));
}

export async function updateWorkspaceNotificationPreferences(
  ctx: Pick<InstadmAuthorizedContext, "workspaceId" | "userId">,
  rawBody: unknown,
  db: AdminDbClient = createAdminClient()
): Promise<InstadmNotificationPreferencesDto> {
  const parsed = parseNotificationPreferencePatch(rawBody);
  if (!parsed.ok) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", parsed.message);
  }

  const { patch } = parsed;
  const { data, error } = await db.rpc("instadm_upsert_notification_preferences", {
    p_workspace_id: ctx.workspaceId,
    p_user_id: ctx.userId,
    p_actor_id: ctx.userId,
    p_locale: patch.locale ?? undefined,
    p_token_expiring_enabled: patch.tokenExpiringEnabled ?? undefined,
    p_channel_disconnected_enabled: patch.channelDisconnectedEnabled ?? undefined,
    p_critical_failure_enabled: patch.criticalFailureEnabled ?? undefined,
    p_weekly_digest_enabled: patch.weeklyDigestEnabled ?? undefined,
  });

  if (error) {
    throw new RouteAccessError(
      500,
      "NOTIFICATION_PREFS_SAVE_FAILED",
      "Could not save workspace notification preferences."
    );
  }

  const row = asObject(data);
  if (row.ok !== true || !row.preferences) {
    if (row.code === "FORBIDDEN") {
      throw new RouteAccessError(
        403,
        "FORBIDDEN",
        "Workspace notification preferences update denied."
      );
    }
    throw new RouteAccessError(
      400,
      "VALIDATION_FAILED",
      "Invalid notification preference update."
    );
  }

  return serializePreferencesRow(asObject(row.preferences));
}

export async function dispatchOperationalNotification(
  input: {
    workspaceId: string;
    workspaceName: string;
    userId: string;
    recipientEmail: string;
    kind: InstadmNotificationKind;
    connectionId?: string | null;
    handle?: string | null;
    reason?: string | null;
    expiresAtIso?: string | null;
    bucket?: string | null;
    actionUrl?: string;
    defaultLocale?: InstadmLocale;
    metadata?: Record<string, unknown>;
  },
  deps?: {
    db?: AdminDbClient;
    sendMail?: typeof sendTransactionalMail;
  }
): Promise<InstadmNotificationDispatchResult> {
  const db = deps?.db ?? createAdminClient();
  const sendMail = deps?.sendMail ?? sendTransactionalMail;
  const cleanEmail = input.recipientEmail.trim().toLowerCase();

  if (!cleanEmail || !cleanEmail.includes("@")) {
    return {
      ok: true,
      status: "suppressed",
      provider: "none",
      reason: "invalid_recipient_email",
      dedupKey: null,
      deliveryId: null,
      providerMessageId: null,
    };
  }

  const prefs = await getWorkspaceNotificationPreferences(
    { workspaceId: input.workspaceId, userId: input.userId },
    input.defaultLocale ?? "en",
    db
  );

  if (!isNotificationEnabledForKind(prefs, input.kind)) {
    return {
      ok: true,
      status: "suppressed",
      provider: "none",
      reason: "preference_disabled",
      dedupKey: null,
      deliveryId: null,
      providerMessageId: null,
    };
  }

  const dedupKey = buildNotificationDedupKey({
    kind: input.kind,
    workspaceId: input.workspaceId,
    userId: input.userId,
    connectionId: input.connectionId ?? null,
    bucket: input.bucket ?? null,
  });

  const { data: claimData, error: claimError } = await db.rpc(
    "instadm_claim_notification_delivery",
    {
      p_workspace_id: input.workspaceId,
      p_notification_kind: input.kind,
      p_dedup_key: dedupKey,
      p_locale: prefs.locale,
      p_recipient_email_hash: hashRecipientEmail(cleanEmail),
      p_user_id: input.userId,
      p_connection_id: input.connectionId ?? undefined,
      p_metadata: (input.metadata ?? {}) as Json,
    }
  );

  if (claimError) {
    return {
      ok: false,
      status: "failed",
      provider: "none",
      reason: "claim_rpc_failed",
      dedupKey,
      deliveryId: null,
      providerMessageId: null,
    };
  }

  const claimRow = asObject(claimData);
  if (claimRow.claimed !== true || typeof claimRow.delivery_id !== "string") {
    return {
      ok: true,
      status: "suppressed",
      provider: "none",
      reason:
        typeof claimRow.reason === "string"
          ? claimRow.reason
          : "duplicate_dedup_key",
      dedupKey,
      deliveryId: null,
      providerMessageId: null,
    };
  }

  const deliveryId = claimRow.delivery_id;
  const email = buildOperationalNotificationEmail({
    locale: prefs.locale,
    kind: input.kind,
    workspaceName: input.workspaceName,
    handle: input.handle,
    reason: input.reason,
    expiresAtIso: input.expiresAtIso,
    actionUrl: input.actionUrl,
  });

  try {
    const mailRes = await sendMail({
      to: cleanEmail,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });

    const finalStatus = mailRes.delivered
      ? "sent"
      : mailRes.provider === "none"
        ? "skipped_unconfigured"
        : "failed";

    const { data: finData, error: finError } = await db.rpc(
      "instadm_finalize_notification_delivery",
      {
        p_delivery_id: deliveryId,
        p_status: finalStatus,
        p_provider: mailRes.provider,
        p_provider_message_id: mailRes.providerMessageId ?? undefined,
        p_reason: mailRes.reason ?? undefined,
      }
    );
    const finObj = asObject(finData);
    if (finError || finObj.ok !== true) {
      return {
        ok: false,
        status: "failed",
        provider: mailRes.provider,
        reason: "finalize_rpc_failed",
        dedupKey,
        deliveryId,
        providerMessageId: mailRes.providerMessageId,
      };
    }

    return {
      ok: mailRes.delivered || finalStatus === "skipped_unconfigured",
      status: finalStatus,
      provider: mailRes.provider,
      reason: mailRes.reason,
      dedupKey,
      deliveryId,
      providerMessageId: mailRes.providerMessageId,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "send_failed";
    try {
      await db.rpc("instadm_finalize_notification_delivery", {
        p_delivery_id: deliveryId,
        p_status: "failed",
        p_provider: "none",
        p_reason: message.slice(0, 180),
      });
    } catch {
      // Best-effort finalization after transport exception
    }

    return {
      ok: false,
      status: "failed",
      provider: "none",
      reason: "transport_exception",
      dedupKey,
      deliveryId,
      providerMessageId: null,
    };
  }
}

export async function notifyWorkspaceAdminsBestEffort(
  params: {
    workspaceId: string;
    kind: InstadmNotificationKind;
    connectionId?: string | null;
    handle?: string | null;
    reason?: string | null;
    expiresAtIso?: string | null;
    bucket?: string | null;
  },
  db: AdminDbClient = createAdminClient()
): Promise<void> {
  try {
    const [wsRes, membersRes] = await Promise.all([
      db
        .from("workspaces")
        .select("id, name, status")
        .eq("id", params.workspaceId)
        .maybeSingle(),
      db
        .from("workspace_members")
        .select("user_id, role")
        .eq("workspace_id", params.workspaceId)
        .eq("status", "active")
        .in("role", ["owner", "admin"])
        .limit(10),
    ]);

    if (wsRes.error || !wsRes.data || wsRes.data.status !== "active") return;
    if (membersRes.error || !membersRes.data || membersRes.data.length === 0) return;

    const userIds = membersRes.data.map((m) => m.user_id);
    const { data: profiles } = await db
      .from("user_profiles")
      .select("id, email")
      .in("id", userIds);

    for (const profile of profiles || []) {
      if (!profile.email) continue;
      await dispatchOperationalNotification(
        {
          workspaceId: params.workspaceId,
          workspaceName: wsRes.data.name,
          userId: profile.id,
          recipientEmail: profile.email,
          kind: params.kind,
          connectionId: params.connectionId ?? null,
          handle: params.handle ?? null,
          reason: params.reason ?? null,
          expiresAtIso: params.expiresAtIso ?? null,
          bucket: params.bucket ?? null,
        },
        { db }
      );
    }
  } catch {
    // Operational notification failure must never disrupt channel or token maintenance
  }
}
