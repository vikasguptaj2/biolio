import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  resolveWebhookConnectionCore,
  WebhookResolutionError,
  type ResolvedWebhookConnection,
  type WebhookConnectionResolverDataSource,
} from "./account-resolver-core";
import type { WebhookProviderMode } from "./types";

type AdminDbClient = ReturnType<typeof createAdminClient>;

export { WebhookResolutionError, type ResolvedWebhookConnection };

export function createSupabaseWebhookResolverDataSource(
  adminDb: AdminDbClient
): WebhookConnectionResolverDataSource {
  return {
    async findConnections(params) {
      let query = adminDb
        .from("instagram_connections")
        .select(
          "id, workspace_id, channel_type, provider_mode, ig_user_id, ig_username, status, is_paused, disconnected_at"
        )
        .eq("channel_type", "instagram")
        .eq("provider_mode", params.providerMode)
        .eq("ig_user_id", params.externalAccountId)
        .is("disconnected_at", null)
        .neq("status", "not_connected")
        .limit(2);

      if (params.expectedWorkspaceId) {
        query = query.eq("workspace_id", params.expectedWorkspaceId);
      }
      if (params.expectedConnectionId) {
        query = query.eq("id", params.expectedConnectionId);
      }

      const { data, error } = await query;
      return {
        data: data ?? null,
        error: error ? { message: error.message, code: error.code } : null,
      };
    },
    async findWorkspace(workspaceId) {
      const { data, error } = await adminDb
        .from("workspaces")
        .select("id, status, instadm_paused, workspace_entitlements(ig_state)")
        .eq("id", workspaceId)
        .maybeSingle();

      return {
        data: data ?? null,
        error: error ? { message: error.message, code: error.code } : null,
      };
    },
  };
}

/**
 * Resolves the authoritative `(workspaceId, connectionId)` from Biolio's database
 * connection records (`instagram_connections`). Never trusts client or webhook
 * body `workspaceId` values, never creates synthetic accounts, strictly
 * separates `live` and `sandbox` records, and throws retryable
 * `WebhookResolutionError` on temporary database lookup failures.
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
  return resolveWebhookConnectionCore(
    params,
    createSupabaseWebhookResolverDataSource(adminDb)
  );
}
