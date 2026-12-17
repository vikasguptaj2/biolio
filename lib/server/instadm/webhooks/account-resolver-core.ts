import type { WebhookProviderMode } from "./types";

export class WebhookResolutionError extends Error {
  readonly code:
    | "ACCOUNT_LOOKUP_FAILED"
    | "WORKSPACE_LOOKUP_FAILED"
    | "INVALID_PROVIDER_MODE";
  readonly retryable: boolean;

  constructor(
    message: string,
    opts: {
      code:
        | "ACCOUNT_LOOKUP_FAILED"
        | "WORKSPACE_LOOKUP_FAILED"
        | "INVALID_PROVIDER_MODE";
      retryable: boolean;
    }
  ) {
    super(message);
    this.name = "WebhookResolutionError";
    this.code = opts.code;
    this.retryable = opts.retryable;
  }
}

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

export interface WebhookResolverConnectionRow {
  id: string;
  workspace_id: string;
  channel_type: string;
  provider_mode: string;
  ig_user_id: string;
  ig_username: string;
  status: string;
  is_paused: boolean;
  disconnected_at: string | null;
}

export interface WebhookResolverWorkspaceRow {
  id: string;
  status: string;
  instadm_paused: boolean;
  workspace_entitlements?:
    | { ig_state?: unknown }
    | Array<{ ig_state?: unknown }>
    | null;
}

export interface WebhookConnectionResolverDataSource {
  findConnections(params: {
    providerMode: WebhookProviderMode;
    externalAccountId: string;
    expectedWorkspaceId?: string;
    expectedConnectionId?: string;
  }): Promise<{
    data: WebhookResolverConnectionRow[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  findWorkspace(workspaceId: string): Promise<{
    data: WebhookResolverWorkspaceRow | null;
    error: { message?: string; code?: string } | null;
  }>;
}

/**
 * Pure fail-closed connection and workspace eligibility resolver.
 * Distinguishes confirmed missing/inactive entities from transient database
 * lookup errors (`WebhookResolutionError` with `retryable: true`) so neither
 * webhook ingestion nor inbound queue workers misclassify infra failures as
 * `unknown_account` or `workspace_inactive`.
 */
export async function resolveWebhookConnectionCore(
  params: {
    externalAccountId: string;
    providerMode: WebhookProviderMode;
    expectedWorkspaceId?: string;
    expectedConnectionId?: string;
  },
  dataSource: WebhookConnectionResolverDataSource
): Promise<ResolvedWebhookConnection> {
  if (params.providerMode !== "live" && params.providerMode !== "sandbox") {
    throw new WebhookResolutionError(
      `Invalid webhook provider mode "${String(params.providerMode)}".`,
      { code: "INVALID_PROVIDER_MODE", retryable: false }
    );
  }

  const cleanAccountId =
    typeof params.externalAccountId === "string"
      ? params.externalAccountId.trim()
      : "";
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

  const { data: rows, error } = await dataSource.findConnections({
    providerMode: params.providerMode,
    externalAccountId: cleanAccountId,
    expectedWorkspaceId: params.expectedWorkspaceId,
    expectedConnectionId: params.expectedConnectionId,
  });

  if (error) {
    throw new WebhookResolutionError(
      "Temporary database failure while resolving Instagram connection.",
      { code: "ACCOUNT_LOOKUP_FAILED", retryable: true }
    );
  }

  if (!rows || rows.length === 0) {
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

  const { data: wsRow, error: wsErr } = await dataSource.findWorkspace(
    conn.workspace_id
  );

  if (wsErr) {
    throw new WebhookResolutionError(
      "Temporary database failure while verifying workspace eligibility.",
      { code: "WORKSPACE_LOOKUP_FAILED", retryable: true }
    );
  }

  if (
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
