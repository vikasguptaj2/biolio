import "server-only";
import { operatingModeToProviderModeStrict } from "@/lib/instadm/access-policy";
import type { InstadmAuthorizedContext } from "@/lib/server/instadm/access";
import { createAdminClient } from "@/lib/supabase/admin";
import { getChannelWebhookTelemetry } from "../webhooks/repository";
import {
  fetchGlobalAdminQueueHealthRpc,
  fetchWorkspaceQueueSummaryRpc,
} from "./repository";
import type { WorkspaceQueueSummaryDto } from "./types";

export async function getWorkspaceQueueStatus(
  ctx: InstadmAuthorizedContext
): Promise<WorkspaceQueueSummaryDto> {
  return fetchWorkspaceQueueSummaryRpc({
    workspaceId: ctx.workspaceId,
    providerMode: operatingModeToProviderModeStrict(ctx.mode),
  });
}

export async function getGlobalAdminQueueHealth(actor: {
  userId: string;
  roleId: string;
}) {
  const adminDb = createAdminClient();
  const [queueHealth, webhookTelemetry] = await Promise.all([
    fetchGlobalAdminQueueHealthRpc(actor, adminDb),
    getChannelWebhookTelemetry("instagram", adminDb),
  ]);

  return {
    queueHealth,
    webhookTelemetry,
  };
}
