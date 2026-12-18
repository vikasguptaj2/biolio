import "server-only";
import type { AutomationDto } from "@/lib/instadm/automation-schemas";
import {
  parseAutomationRowToDto,
  type AutomationRuleRowLike,
} from "@/lib/server/instadm/automations/core";
import { resolveScopesForComment } from "@/lib/server/instadm/engine/scope-resolver";
import {
  buildSelectorEventInput,
  toSelectableAutomationCandidate,
} from "@/lib/server/instadm/engine/selector-core";
import type {
  ChannelProvider,
  ChannelSession,
} from "@/lib/server/instadm/providers/types";
import type {
  NormalizedCommentEvent,
  NormalizedMessageEvent,
  NormalizedStoryReplyEvent,
} from "@/lib/server/instadm/webhooks/types";
import { selectConversaAutomation } from "@/lib/server/instagram/conversa-core";
import { createAdminClient } from "@/lib/supabase/admin";

export interface SelectedAutomationMatch {
  automation: AutomationDto;
  matchedKeyword: string | null;
}

/**
 * Loads ACTIVE automations for `(workspaceId, connectionId, triggerType)`, resolves
 * any pending `NEXT_POST` scopes against comment media if applicable, and selects
 * at most one matching automation using Conversa's specificity + tie-break rules.
 */
export async function selectMatchingAutomationForEvent(params: {
  workspaceId: string;
  connectionId: string;
  event:
    | NormalizedCommentEvent
    | NormalizedMessageEvent
    | NormalizedStoryReplyEvent;
  session?: ChannelSession;
  providerOverride?: ChannelProvider;
}): Promise<SelectedAutomationMatch | null> {
  const input = buildSelectorEventInput(params.event);
  const adminDb = createAdminClient();

  const { data: rows, error } = await adminDb
    .from("automation_rules")
    .select("*")
    .eq("workspace_id", params.workspaceId)
    .eq("instagram_connection_id", params.connectionId)
    .eq("status", "ACTIVE")
    .eq("trigger_type", input.triggerType)
    .order("created_at", { ascending: false })
    .limit(250);

  if (error) {
    throw new Error(`AUTOMATION_SELECTION_QUERY_FAILED: ${error.message}`);
  }

  const automations = (rows || []).map((row) =>
    parseAutomationRowToDto(row as AutomationRuleRowLike)
  );
  if (automations.length === 0) {
    return null;
  }

  if (input.triggerType === "COMMENT" && input.preferredScopeMediaId) {
    await resolveScopesForComment({
      workspaceId: params.workspaceId,
      connectionId: params.connectionId,
      automations,
      mediaId: input.preferredScopeMediaId,
      session: params.session,
      providerOverride: params.providerOverride,
    });
  }

  const candidates = automations.map((a) => toSelectableAutomationCandidate(a));
  const picked = selectConversaAutomation(candidates, {
    text: input.text,
    ...(input.mediaIds ? { mediaIds: input.mediaIds } : {}),
  });

  if (!picked) {
    return null;
  }

  return {
    automation: picked.automation.automation,
    matchedKeyword: picked.matchedKeyword,
  };
}
