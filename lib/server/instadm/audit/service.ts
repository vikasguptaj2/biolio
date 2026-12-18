import "server-only";
import { RouteAccessError } from "@/lib/server/http/guard";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import {
  buildAuditCursorFilter,
  clampAuditLimit,
  decodeAuditCursor,
  encodeAuditCursor,
  normalizeAuditActionFilter,
  resolveAuditSummaryKey,
  sanitizeAuditMetadata,
  type AuditLogItemDto,
  type AuditLogPageDto,
} from "@/lib/server/instadm/audit/core";
import { createAdminClient } from "@/lib/supabase/admin";

function escapeLikePrefix(prefix: string): string {
  return prefix.replace(/[%_\\]/g, "\\$&");
}

export async function listWorkspaceAuditLogs(
  ctx: InstadmAuthorizedContext,
  options?: {
    action?: string | null;
    cursor?: string | null;
    limit?: string | number | null;
  }
): Promise<AuditLogPageDto> {
  const limit = clampAuditLimit(options?.limit, 25);

  const actionCheck = normalizeAuditActionFilter(options?.action);
  if (!actionCheck.ok) {
    throw new RouteAccessError(400, "VALIDATION_FAILED", actionCheck.message);
  }

  let cursorPos: { sortAt: string; id: string } | null = null;
  if (typeof options?.cursor === "string" && options.cursor.trim() !== "") {
    cursorPos = decodeAuditCursor(options.cursor);
    if (!cursorPos) {
      throw new RouteAccessError(
        400,
        "INVALID_CURSOR",
        "Invalid audit log pagination cursor."
      );
    }
  }

  const adminDb = createAdminClient();
  let query = adminDb
    .from("instadm_audit_logs")
    .select(
      "id, workspace_id, actor_user_id, action, target_type, target_id, metadata, created_at"
    )
    .eq("workspace_id", ctx.workspaceId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);

  if (actionCheck.prefix) {
    query = query.ilike("action", `${escapeLikePrefix(actionCheck.prefix)}%`);
  }

  if (cursorPos) {
    query = query.or(buildAuditCursorFilter(cursorPos));
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new RouteAccessError(
      500,
      "AUDIT_QUERY_FAILED",
      "Could not load workspace audit log."
    );
  }

  const list = rows || [];
  const hasMore = list.length > limit;
  const pageRows = list.slice(0, limit);

  const actorIds = [
    ...new Set(
      pageRows
        .map((r) => r.actor_user_id)
        .filter((v): v is string => typeof v === "string" && v.length > 0)
    ),
  ];

  const actorMap = new Map<
    string,
    { fullName: string | null; email: string | null }
  >();
  if (actorIds.length > 0) {
    const { data: profiles } = await adminDb
      .from("user_profiles")
      .select("id, full_name, email")
      .in("id", actorIds);
    for (const p of profiles || []) {
      actorMap.set(p.id, {
        fullName: p.full_name ?? null,
        email: p.email ?? null,
      });
    }
  }

  const items: AuditLogItemDto[] = pageRows.map((row) => {
    const actor = row.actor_user_id ? actorMap.get(row.actor_user_id) : null;
    return {
      id: row.id,
      action: row.action,
      targetType: row.target_type ?? null,
      targetId: row.target_id ?? null,
      summaryKey: resolveAuditSummaryKey(row.action),
      actor: {
        id: row.actor_user_id ?? null,
        fullName: actor?.fullName ?? null,
        email: actor?.email ?? null,
      },
      metadata: sanitizeAuditMetadata(row.metadata),
      createdAt: row.created_at,
    };
  });

  const lastRow = pageRows.at(-1);
  return {
    items,
    nextCursor:
      hasMore && lastRow ? encodeAuditCursor(lastRow.created_at, lastRow.id) : null,
    hasMore,
  };
}
