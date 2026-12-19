/**
 * Pure DPDP export pagination, completeness detection, and redaction helpers.
 * Zero `server-only`, zero Node builtins, zero runtime `@/` imports.
 */

export const POSTGREST_EXPORT_PAGE_SIZE = 500;

export const EXPORT_LIMITS = {
  workspace_members: 10,
  bio_links: 500,
  bio_gallery_items: 500,
  bio_collaborations: 500,
  bio_blog_posts: 500,
  bio_published_versions: 200,
  media_assets: 500,
  bio_contact_submissions: 500,
  automation_rules: 200,
  instadm_tracked_links: 500,
  instadm_rule_version_links: 1000,
  instadm_contacts: 500,
  instadm_deliveries: 500,
  instagram_connections: 50,
  instadm_rule_versions: 500,
  instadm_delivery_actions: 1000,
  instadm_link_clicks: 1000,
  instadm_inbound_events: 500,
  instadm_sandbox_messages: 500,
  instadm_manual_message_sends: 500,
  instadm_audit_logs: 500,
  subscriptions: 100,
  payments: 200,
  checkout_sessions: 200,
  data_requests: 50,
  instadm_notification_preferences: 10,
} as const;

export type ExportTableName = keyof typeof EXPORT_LIMITS;

export interface ExportPageResult<T> {
  data: T[] | null;
  error: { code?: string; message?: string } | null;
  count?: number | null;
}

export interface BoundedExportResult<T> {
  data: T[];
  error: { code?: string; message?: string } | null;
  truncated: boolean;
  totalCount: number | null;
  pagesFetched: number;
}

/**
 * Fetches up to `cap` rows using pages strictly <= `POSTGREST_EXPORT_PAGE_SIZE`
 * (below Supabase API `max_rows = 1000`) and detects truncation authoritatively
 * via exact count (or an explicit 1-row overflow probe if count is unavailable).
 */
export async function fetchBoundedExportPages<T>(params: {
  cap: number;
  pageSize?: number;
  fetchPage: (
    from: number,
    to: number,
    wantCount: boolean
  ) => PromiseLike<ExportPageResult<T>>;
}): Promise<BoundedExportResult<T>> {
  const cap = Math.max(1, Math.trunc(params.cap));
  const maxPage = Math.max(
    1,
    Math.min(
      Math.trunc(params.pageSize ?? POSTGREST_EXPORT_PAGE_SIZE),
      POSTGREST_EXPORT_PAGE_SIZE,
      cap
    )
  );

  const collected: T[] = [];
  let totalCount: number | null = null;
  let pagesFetched = 0;

  while (collected.length < cap) {
    const remaining = cap - collected.length;
    const reqSize = Math.min(maxPage, remaining);
    const from = collected.length;
    const to = from + reqSize - 1;
    const wantCount = pagesFetched === 0;

    const res = await params.fetchPage(from, to, wantCount);
    pagesFetched += 1;
    if (res.error) {
      return {
        data: [],
        error: res.error,
        truncated: false,
        totalCount,
        pagesFetched,
      };
    }

    if (wantCount && typeof res.count === "number" && Number.isFinite(res.count)) {
      totalCount = res.count;
    }

    const rows = Array.isArray(res.data) ? res.data : [];
    if (rows.length === 0) {
      break;
    }

    collected.push(...rows);

    if (totalCount !== null && collected.length >= totalCount) {
      break;
    }

    if (rows.length < reqSize) {
      break;
    }
  }

  let data = collected;
  let truncated = false;

  if (data.length > cap) {
    data = data.slice(0, cap);
    truncated = true;
  } else if (totalCount !== null) {
    if (totalCount > data.length) {
      truncated = true;
    }
  } else if (data.length === cap) {
    // Count header unavailable: probe one row beyond cap; fail closed on error.
    const probe = await params.fetchPage(cap, cap, false);
    pagesFetched += 1;
    if (probe.error) {
      return {
        data: [],
        error: probe.error,
        truncated: false,
        totalCount: null,
        pagesFetched,
      };
    }
    const probeRows = Array.isArray(probe.data) ? probe.data : [];
    if (probeRows.length > 0) {
      truncated = true;
    }
  }

  return {
    data,
    error: null,
    truncated,
    totalCount,
    pagesFetched,
  };
}

export interface RedactedManualMessageSendExportRow {
  id: string;
  connection_id: string;
  actor_user_id: string | null;
  provider_mode: string;
  conversation_id: string;
  message_text: string;
  status: string;
  attempt_count: number;
  provider_message_id: string | null;
  http_status: number | null;
  error_code: string | null;
  definitively_unsent: boolean | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

export function redactManualMessageSendExportRow(
  raw: Record<string, unknown>
): RedactedManualMessageSendExportRow | null {
  if (typeof raw.id !== "string" || typeof raw.connection_id !== "string") {
    return null;
  }
  return {
    id: raw.id,
    connection_id: raw.connection_id,
    actor_user_id: typeof raw.actor_user_id === "string" ? raw.actor_user_id : null,
    provider_mode: typeof raw.provider_mode === "string" ? raw.provider_mode : "",
    conversation_id: typeof raw.conversation_id === "string" ? raw.conversation_id : "",
    message_text: typeof raw.message_text === "string" ? raw.message_text : "",
    status: typeof raw.status === "string" ? raw.status : "",
    attempt_count:
      typeof raw.attempt_count === "number" && Number.isFinite(raw.attempt_count)
        ? raw.attempt_count
        : 0,
    provider_message_id:
      typeof raw.provider_message_id === "string" ? raw.provider_message_id : null,
    http_status:
      typeof raw.http_status === "number" && Number.isFinite(raw.http_status)
        ? raw.http_status
        : null,
    error_code: typeof raw.error_code === "string" ? raw.error_code : null,
    definitively_unsent:
      typeof raw.definitively_unsent === "boolean" ? raw.definitively_unsent : null,
    sent_at: typeof raw.sent_at === "string" ? raw.sent_at : null,
    created_at: typeof raw.created_at === "string" ? raw.created_at : "",
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : "",
  };
}
