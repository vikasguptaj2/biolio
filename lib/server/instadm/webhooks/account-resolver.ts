import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import type { WebhookProviderMode } from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export type ResolvedWebhookConnection =
  | {
      found: true;
      eligible: true;
      connectionId: string;
      workspaceId: string;
      providerMode: WebhookProviderMode;
      externalAccountId: string;
      username: string;
    }
  | {
      found: true;
      eligible: false;
      reason: "connection_inactive" | "workspace_inactive" | "mode_mismatch";
      connectionId: string;
      workspaceId: string;
      providerMode: WebhookProviderMode;
      externalAccountId: string;
      username: string;
    }
  | {
      found: false;
      eligible: false;
      reason: "unknown_account" | "ambiguous_connection";
      connectionId: null;
      workspaceId: null;
      providerMode: WebhookProviderMode;
      externalAccountId: string;
    };

/**
 * Resolves the authoritative `(workspaceId, connectionId)` from Biolio's database
 * connection records (`instagram_connections`). Never trusts client or webhook
 * body `workspaceId` values, never creates synthetic accounts, and strictly
 * separates `live` and `sandbox` records.
 */
export async function resolveWebhookConnection(
  params: {
    externalAccountId: string;
    providerMode: WebhookProviderMode;
    expectedWorkspaceId?: string;
    expectedConnectionId?: string;
  },
  adminDb: AdminDbClient = createAdminClient()
): Promise<ResolvedWebhookConnection> {
  const cleanAccountId = params.externalAccountId.trim();
  if (!cleanAccountId) {
    return {
      found: false,
      eligible: false,
      reason: "unknown_account",
      connectionId: null,
      workspaceId: null,
      providerMode: params.providerMode,
      externalAccountId: "",
    };
  }

  let query = adminDb
    .from("instagram_connections")
    .select(
      "id, workspace_id, channel_type, provider_mode, ig_user_id, ig_username, status, is_paused, disconnected_at"
    )
    .eq("channel_type", "instagram")
    .eq("provider_mode", params.providerMode)
    .eq("ig_user_id", cleanAccountId)
    .is("disconnected_at", null)
    .neq("status", "not_connected")
    .limit(2);

  if (params.expectedWorkspaceId) {
    query = query.eq("workspace_id", params.expectedWorkspaceId);
  }
  if (params.expectedConnectionId) {
    query = query.eq("id", params.expectedConnectionId);
  }

  const { data: rows, error } = await query;
  if (error || !rows || rows.length === 0) {
    return {
      found: false,
      eligible: false,
      reason: "unknown_account",
      connectionId: null,
      workspaceId: null,
      providerMode: params.providerMode,
      externalAccountId: cleanAccountId,
    };
  }

  if (rows.length > 1) {
    return {
      found: false,
      eligible: false,
      reason: "ambiguous_connection",
      connectionId: null,
      workspaceId: null,
      providerMode: params.providerMode,
      externalAccountId: cleanAccountId,
    };
  }

  const conn = rows[0];
  if (conn.provider_mode !== params.providerMode) {
    return {
      found: true,
      eligible: false,
      reason: "mode_mismatch",
      connectionId: conn.id,
      workspaceId: conn.workspace_id,
      providerMode: params.providerMode,
      externalAccountId: conn.ig_user_id,
      username: conn.ig_username,
    };
  }

  if (
    conn.disconnected_at !== null ||
    conn.status !== "connected" ||
    conn.is_paused === true
  ) {
    return {
      found: true,
      eligible: false,
      reason: "connection_inactive",
      connectionId: conn.id,
      workspaceId: conn.workspace_id,
      providerMode: params.providerMode,
      externalAccountId: conn.ig_user_id,
      username: conn.ig_username,
    };
  }

  const { data: wsRow, error: wsErr } = await adminDb
    .from("workspaces")
    .select("id, status, instadm_paused, workspace_entitlements(ig_state)")
    .eq("id", conn.workspace_id)
    .maybeSingle();

  if (
    wsErr ||
    !wsRow ||
    !["active", "past_due"].includes(wsRow.status) ||
    wsRow.instadm_paused === true
  ) {
    return {
      found: true,
      eligible: false,
      reason: "workspace_inactive",
      connectionId: conn.id,
      workspaceId: conn.workspace_id,
      providerMode: params.providerMode,
      externalAccountId: conn.ig_user_id,
      username: conn.ig_username,
    };
  }

  const rawEnt = Array.isArray(wsRow.workspace_entitlements)
    ? wsRow.workspace_entitlements[0]
    : wsRow.workspace_entitlements;
  const igState =
    rawEnt && typeof rawEnt === "object" && "ig_state" in rawEnt
      ? String((rawEnt as { ig_state?: unknown }).ig_state || "locked")
      : "locked";

  if (params.providerMode === "live" && igState === "locked") {
    return {
      found: true,
      eligible: false,
      reason: "workspace_inactive",
      connectionId: conn.id,
      workspaceId: conn.workspace_id,
      providerMode: params.providerMode,
      externalAccountId: conn.ig_user_id,
      username: conn.ig_username,
    };
  }

  return {
    found: true,
    eligible: true,
    connectionId: conn.id,
    workspaceId: conn.workspace_id,
    providerMode: params.providerMode,
    externalAccountId: conn.ig_user_id,
    username: conn.ig_username,
  };
}
