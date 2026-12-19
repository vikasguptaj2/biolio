/**
 * Pure bilingual (EN/ES) operational notification helpers, dedup key builders,
 * preference validation, and XSS-safe email templates.
 *
 * Uses `import type` only so `node --test` and Next.js share exact parity.
 */

import type { InstadmLocale } from "../../../instadm/i18n/types";

export const INSTADM_NOTIFICATION_KINDS = [
  "token_expiring",
  "reauth_required",
  "channel_disconnected",
  "critical_delivery_failure",
  "weekly_digest",
] as const;

export type InstadmNotificationKind =
  (typeof INSTADM_NOTIFICATION_KINDS)[number];

export interface InstadmNotificationPreferencesDto {
  workspaceId: string;
  userId: string;
  locale: InstadmLocale;
  tokenExpiringEnabled: boolean;
  channelDisconnectedEnabled: boolean;
  criticalFailureEnabled: boolean;
  weeklyDigestEnabled: boolean;
  updatedAt: string;
}

export interface NotificationPreferencePatch {
  locale?: InstadmLocale;
  tokenExpiringEnabled?: boolean;
  channelDisconnectedEnabled?: boolean;
  criticalFailureEnabled?: boolean;
  weeklyDigestEnabled?: boolean;
}

export interface BuiltOperationalNotificationEmail {
  subject: string;
  text: string;
  html: string;
}

export interface InstadmNotificationDispatchResult {
  ok: boolean;
  status: "sent" | "suppressed" | "skipped_unconfigured" | "failed";
  provider: "resend" | "none";
  reason: string;
  dedupKey: string | null;
  deliveryId: string | null;
  providerMessageId: string | null;
}

export function isInstadmNotificationKind(
  raw: unknown
): raw is InstadmNotificationKind {
  return (
    typeof raw === "string" &&
    (INSTADM_NOTIFICATION_KINDS as readonly string[]).includes(raw)
  );
}

export function parseNotificationPreferencePatch(
  raw: unknown
): { ok: true; patch: NotificationPreferencePatch } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      message: "Notification preferences payload must be a JSON object.",
    };
  }

  const record = raw as Record<string, unknown>;
  const patch: NotificationPreferencePatch = {};

  if (record.locale !== undefined) {
    if (record.locale !== "en" && record.locale !== "es") {
      return { ok: false, message: "Notification locale must be 'en' or 'es'." };
    }
    patch.locale = record.locale;
  }

  const booleanFields: Array<
    [
      keyof Pick<
        NotificationPreferencePatch,
        | "tokenExpiringEnabled"
        | "channelDisconnectedEnabled"
        | "criticalFailureEnabled"
        | "weeklyDigestEnabled"
      >,
      string,
    ]
  > = [
    ["tokenExpiringEnabled", "tokenExpiringEnabled"],
    ["channelDisconnectedEnabled", "channelDisconnectedEnabled"],
    ["criticalFailureEnabled", "criticalFailureEnabled"],
    ["weeklyDigestEnabled", "weeklyDigestEnabled"],
  ];

  for (const [key, label] of booleanFields) {
    if (record[key] !== undefined) {
      if (typeof record[key] !== "boolean") {
        return { ok: false, message: `${label} must be a boolean.` };
      }
      patch[key] = record[key];
    }
  }

  if (Object.keys(patch).length === 0) {
    return {
      ok: false,
      message: "Provide at least one notification preference setting to update.",
    };
  }

  return { ok: true, patch };
}

export function isNotificationEnabledForKind(
  prefs: Pick<
    InstadmNotificationPreferencesDto,
    | "tokenExpiringEnabled"
    | "channelDisconnectedEnabled"
    | "criticalFailureEnabled"
    | "weeklyDigestEnabled"
  >,
  kind: InstadmNotificationKind
): boolean {
  switch (kind) {
    case "token_expiring":
    case "reauth_required":
      return prefs.tokenExpiringEnabled;
    case "channel_disconnected":
      return prefs.channelDisconnectedEnabled;
    case "critical_delivery_failure":
      return prefs.criticalFailureEnabled;
    case "weekly_digest":
      return prefs.weeklyDigestEnabled;
    default:
      return false;
  }
}

export function utcNotificationDayBucket(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function buildNotificationDedupKey(params: {
  kind: InstadmNotificationKind;
  workspaceId: string;
  userId?: string | null;
  connectionId?: string | null;
  bucket?: string | null;
  now?: Date;
}): string {
  const bucketRaw = (params.bucket || utcNotificationDayBucket(params.now)).trim();
  const safeBucket = bucketRaw.replace(/[^a-zA-Z0-9._:-]/g, "_").slice(0, 48) || "default";
  const scope = params.connectionId
    ? `conn:${params.connectionId}`
    : `ws:${params.workspaceId}`;
  const userPart = params.userId ? `:u:${params.userId}` : "";
  return `${params.kind}:${scope}${userPart}:${safeBucket}`.slice(0, 230);
}

export function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeSafeReason(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw
    .trim()
    .replace(/[\r\n]+/g, " ")
    .replace(/\b(EAA[a-zA-Z0-9_-]{8,}|v1\.[a-f0-9]{8}\.[a-zA-Z0-9_-]+)\b/gi, "[REDACTED]");
  return trimmed.slice(0, 180) || null;
}

function normalizeDashboardActionUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return "https://biolio.site/dashboard/automation/accounts";
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // Fall through to safe default URL
  }
  return "https://biolio.site/dashboard/automation/accounts";
}

export function buildOperationalNotificationEmail(params: {
  locale: InstadmLocale;
  kind: InstadmNotificationKind;
  workspaceName: string;
  handle?: string | null;
  reason?: string | null;
  expiresAtIso?: string | null;
  actionUrl?: string;
}): BuiltOperationalNotificationEmail {
  const isEs = params.locale === "es";
  const workspaceName = (params.workspaceName || "Biolio Workspace").trim().slice(0, 80);
  const handle = params.handle
    ? `@${params.handle.replace(/^@+/, "").trim().slice(0, 60)}`
    : isEs
      ? "tu cuenta de Instagram"
      : "your Instagram account";
  const safeReason = sanitizeSafeReason(params.reason);
  const safeExpires = params.expiresAtIso
    ? params.expiresAtIso.trim().slice(0, 32)
    : null;
  const actionUrl = normalizeDashboardActionUrl(params.actionUrl);

  let subject = "";
  let headline = "";
  let summary = "";
  let ctaLabel = isEs ? "Abrir Biolio InstaDM" : "Open Biolio InstaDM";

  switch (params.kind) {
    case "token_expiring":
      subject = isEs
        ? `[Biolio] Tu token de Instagram (${handle}) vence pronto`
        : `[Biolio] Your Instagram token (${handle}) expires soon`;
      headline = isEs ? "Renovación de token próxima" : "Instagram token expiring soon";
      summary = isEs
        ? `La conexión ${handle} en "${workspaceName}" vence pronto${safeExpires ? ` (${safeExpires} UTC)` : ""}. Biolio intentará renovarla automáticamente; revisa tus canales si ves una alerta de reconexión.`
        : `The Instagram connection ${handle} in "${workspaceName}" is nearing expiration${safeExpires ? ` (${safeExpires} UTC)` : ""}. Biolio attempts automatic renewal; review your account settings if manual reconnection is needed.`;
      ctaLabel = isEs ? "Revisar cuentas conectadas" : "Review connected accounts";
      break;

    case "reauth_required":
      subject = isEs
        ? `[Biolio] Acción requerida: reconecta ${handle}`
        : `[Biolio] Action required: reconnect ${handle}`;
      headline = isEs ? "Se requiere nueva autorización" : "Instagram reconnection required";
      summary = isEs
        ? `No pudimos renovar el acceso de ${handle} en "${workspaceName}". Vuelve a conectar tu cuenta para reanudar las automatizaciones cuando estén activas.`
        : `We could not renew access for ${handle} in "${workspaceName}". Reconnect your Instagram account so automations can resume cleanly when active.`;
      ctaLabel = isEs ? "Reconectar Instagram" : "Reconnect Instagram";
      break;

    case "channel_disconnected":
      subject = isEs
        ? `[Biolio] Canal desconectado: ${handle}`
        : `[Biolio] Instagram channel disconnected: ${handle}`;
      headline = isEs ? "Canal desconectado" : "Channel disconnected";
      summary = isEs
        ? `El canal ${handle} en "${workspaceName}" fue desconectado y sus credenciales cifradas fueron eliminadas. Las acciones pendientes no enviadas se cancelaron de forma segura.`
        : `Channel ${handle} in "${workspaceName}" was disconnected and its encrypted credentials were revoked. Unsent queued automation work was safely canceled.`;
      ctaLabel = isEs ? "Administrar canales" : "Manage channels";
      break;

    case "critical_delivery_failure":
      subject = isEs
        ? `[Biolio] Alerta operativa de envío en "${workspaceName}"`
        : `[Biolio] Operational delivery alert in "${workspaceName}"`;
      headline = isEs ? "Alerta crítica de automatización" : "Critical delivery attention needed";
      summary = isEs
        ? `Una automatización vinculada a ${handle} en "${workspaceName}" requiere revisión en el registro de actividad antes de continuar.`
        : `An automation delivery linked to ${handle} in "${workspaceName}" requires review in the Activity log before retrying.`;
      ctaLabel = isEs ? "Revisar actividad" : "Inspect activity log";
      break;

    case "weekly_digest":
      subject = isEs
        ? `[Biolio] Resumen operativo de "${workspaceName}"`
        : `[Biolio] Weekly operational digest for "${workspaceName}"`;
      headline = isEs ? "Resumen semanal del espacio" : "Workspace operational digest";
      summary = isEs
        ? `Resumen semanal del estado de canales, automatizaciones y enlaces rastreados en "${workspaceName}".`
        : `Weekly summary covering channel health, automation throughput, and tracked link engagement in "${workspaceName}".`;
      ctaLabel = isEs ? "Ver analíticas" : "View analytics";
      break;
  }

  const reasonLineText = safeReason
    ? isEs
      ? `\nDetalle técnico: ${safeReason}`
      : `\nReference detail: ${safeReason}`
    : "";

  const settingsHintText = isEs
    ? "Puedes ajustar estas preferencias en Espacio -> Configuración -> Notificaciones operativas."
    : "You can update these alert preferences in Dashboard -> Automation -> Settings.";

  const text = `${headline}\n\n${summary}${reasonLineText}\n\n${ctaLabel}: ${actionUrl}\n\n${settingsHintText}`;

  const escHeadline = escapeHtmlText(headline);
  const escSummary = escapeHtmlText(summary);
  const escReason = safeReason ? escapeHtmlText(safeReason) : null;
  const escActionUrl = escapeHtmlText(actionUrl);
  const escCta = escapeHtmlText(ctaLabel);
  const escHint = escapeHtmlText(settingsHintText);
  const reasonLabel = isEs ? "Detalle:" : "Detail:";

  const html = [
    `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; color: #211b29;">`,
    `<h2 style="font-size: 20px; margin-bottom: 12px;">${escHeadline}</h2>`,
    `<p style="font-size: 14px; line-height: 1.6; color: #4b4351;">${escSummary}</p>`,
    escReason
      ? `<p style="font-size: 12px; color: #615767; background: #f7f3ec; padding: 10px 12px; border-radius: 8px;"><strong>${escapeHtmlText(reasonLabel)}</strong> ${escReason}</p>`
      : "",
    `<p style="margin: 20px 0;"><a href="${escActionUrl}" style="display: inline-block; background: #211b29; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 18px; border-radius: 10px; font-size: 14px;">${escCta}</a></p>`,
    `<p style="font-size: 12px; color: #615767;">${escHint}</p>`,
    `</div>`,
  ]
    .filter(Boolean)
    .join("");

  return { subject, text, html };
}
