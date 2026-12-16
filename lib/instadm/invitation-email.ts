export interface TransactionalMailInput {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface TransactionalMailResult {
  delivered: boolean;
  provider: "resend" | "none";
  reason: string;
  providerMessageId: string | null;
}

export interface MailTransportDeps {
  fetchImpl?: typeof fetch;
  resendApiKey?: string;
  mailFrom?: string;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

export function buildWorkspaceInvitationEmail(params: {
  inviterName: string;
  workspaceName: string;
  roleLabel: "Admin" | "Member";
  acceptUrl: string;
}): { subject: string; text: string; html: string } {
  const { inviterName, workspaceName, roleLabel, acceptUrl } = params;
  const subject = `Invitation to join ${workspaceName} on Biolio`;
  const lines = [
    `${inviterName} invited you to join the "${workspaceName}" workspace on Biolio InstaDM as a workspace ${roleLabel}.`,
    `Accept invitation: ${acceptUrl}`,
    "This invitation expires in 7 days. Sign in or create a Biolio account with this invited email address to accept.",
  ];
  const html = `<!doctype html><html><body style="font-family:system-ui,-apple-system,sans-serif;color:#211b29;max-width:520px;margin:32px auto;padding:0 16px;">
  <p style="margin:0 0 16px;"><strong>${escapeHtml(inviterName)}</strong> invited you to join <strong>${escapeHtml(workspaceName)}</strong> on Biolio InstaDM as <strong>${escapeHtml(roleLabel)}</strong>.</p>
  <p style="margin:24px 0;"><a href="${escapeHtml(acceptUrl)}" style="background:#211b29;color:#ffffff;padding:12px 18px;border-radius:10px;text-decoration:none;display:inline-block;font-weight:700;">Accept invitation</a></p>
  <p style="margin:0 0 8px;font-size:13px;color:#655d68;word-break:break-all;">${escapeHtml(acceptUrl)}</p>
  <p style="margin:24px 0 0;font-size:13px;color:#655d68;">This invitation expires in 7 days. Sign in or create a Biolio account with your invited email address before accepting.</p>
</body></html>`;
  return { subject, text: lines.join("\n\n"), html };
}

/**
 * Sends a transactional email strictly when a configured outbound email provider
 * confirms delivery (HTTP 2xx). Never reports `delivered: true` optimistically.
 */
export async function sendTransactionalMail(
  input: TransactionalMailInput,
  deps?: MailTransportDeps
): Promise<TransactionalMailResult> {
  const apiKey = (deps?.resendApiKey ?? process.env.RESEND_API_KEY ?? "").trim();
  const from = (deps?.mailFrom ?? process.env.EMAIL_FROM ?? process.env.MAIL_FROM ?? "").trim();

  if (!apiKey || !from) {
    return {
      delivered: false,
      provider: "none",
      reason: "mail_provider_not_configured",
      providerMessageId: null,
    };
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });

    if (!response.ok) {
      return {
        delivered: false,
        provider: "resend",
        reason: `provider_http_${response.status}`,
        providerMessageId: null,
      };
    }

    const payload: unknown = await response.json().catch(() => null);
    const id =
      payload && typeof payload === "object" && "id" in payload && typeof payload.id === "string"
        ? payload.id
        : null;
    if (!id) {
      return {
        delivered: false,
        provider: "resend",
        reason: "provider_missing_message_id",
        providerMessageId: null,
      };
    }

    return {
      delivered: true,
      provider: "resend",
      reason: "sent",
      providerMessageId: id,
    };
  } catch {
    return {
      delivered: false,
      provider: "resend",
      reason: "provider_request_failed",
      providerMessageId: null,
    };
  }
}
