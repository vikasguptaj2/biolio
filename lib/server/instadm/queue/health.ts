import "server-only";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import { createAdminClient } from "@/lib/supabase/admin";
import { getChannelWebhookTelemetry } from "../webhooks/repository";
import {
  fetchGlobalAdminQueueHealthRpc,
  fetchOutboundDiagnosticsRpc,
  fetchWorkspaceQueueSummaryRpc,
} from "./repository";
import type { WorkspaceQueueSummaryDto } from "./types";

export async function getWorkspaceQueueStatus(
  ctx: InstadmAuthorizedContext
): Promise<WorkspaceQueueSummaryDto & { outboundDiagnostics?: Record<string, unknown> }> {
  const providerMode = operatingModeToProviderModeStrict(ctx.mode);
  const [summary, outboundDiagnostics] = await Promise.all([
    fetchWorkspaceQueueSummaryRpc({
      workspaceId: ctx.workspaceId,
      providerMode,
    }),
    fetchOutboundDiagnosticsRpc({
      workspaceId: ctx.workspaceId,
      providerMode,
    }).catch(() => undefined),
  ]);
  return {
    ...summary,
    ...(outboundDiagnostics ? { outboundDiagnostics } : {}),
  };
}

export async function getGlobalAdminQueueHealth(actor: {
  userId: string;
  roleId: string;
}) {
  const adminDb = createAdminClient();
  const [queueHealth, webhookTelemetry, outboundDiagnostics] = await Promise.all([
    fetchGlobalAdminQueueHealthRpc(actor, adminDb),
    getChannelWebhookTelemetry("instagram", adminDb),
    fetchOutboundDiagnosticsRpc({}, adminDb).catch(() => ({})),
  ]);

  return {
    queueHealth,
    webhookTelemetry,
    outboundDiagnostics,
  };
}
