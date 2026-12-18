import "server-only";
import type { AutomationDto } from "@/lib/instadm/automation-schemas";
import {
  loadChannelSessionByConnectionId,
  markConnectionNeedsReauth,
} from "@/lib/server/instadm/accounts/service";
import {
  parseAutomationRowToDto,
  type AutomationRuleRowLike,
} from "@/lib/server/instadm/automations/core";
import {
  filterPendingNextPostAutomations,
  findFirstMediaPublishedAfterArm,
  isMediaPublishedAfterArm,
} from "@/lib/server/instadm/engine/scope-resolver-core";
import { ProviderError } from "@/lib/server/instadm/providers/errors";
import { resolveInstagramProviderForConnectionMode } from "@/lib/server/instadm/providers/registry";
import type {
  ChannelProvider,
  ChannelSession,
  InstadmProviderMode,
} from "@/lib/server/instadm/providers/types";
import { createAdminClient } from "@/lib/supabase/admin";

export async function bindAutomationScope(params: {
  ruleId: string;
  workspaceId: string;
  mediaId: string;
  actorUserId?: string | null;
}): Promise<{ bound: boolean; scopeResolvedAt: string | null }> {
  const cleanMedia = typeof params.mediaId === "string" ? params.mediaId.trim() : "";
  if (!cleanMedia) {
    return { bound: false, scopeResolvedAt: null };
  }

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_resolve_automation_scope", {
    p_rule_id: params.ruleId,
    p_workspace_id: params.workspaceId,
    p_media_id: cleanMedia,
    p_actor_user_id: params.actorUserId ?? undefined,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(
      `SCOPE_BIND_FAILED: ${error?.message || "Unexpected scope bind result."}`
    );
  }

  const obj = data as Record<string, unknown>;
  return {
    bound: obj.bound === true,
    scopeResolvedAt:
      typeof obj.scope_resolved_at === "string" ? obj.scope_resolved_at : null,
  };
}

/**
 * When a comment arrives on `mediaId`, resolves any unresolved `NEXT_POST`
 * automations for that channel if `media.publishedAt >= automation.armedAt`.
 * Updates matching `AutomationDto` entries in place so immediate rule selection
 * treats them as bound on this same comment.
 */
export async function resolveScopesForComment(params: {
  workspaceId: string;
  connectionId: string;
  automations: AutomationDto[];
  mediaId: string;
  session?: ChannelSession;
  providerOverride?: ChannelProvider;
}): Promise<number> {
  const pending = filterPendingNextPostAutomations(params.automations);
  if (pending.length === 0 || !params.mediaId.trim()) {
    return 0;
  }

  const loaded = params.session
    ? { session: params.session, providerMode: params.session.providerMode }
    : await loadChannelSessionByConnectionId(params.connectionId, {
        expectedWorkspaceId: params.workspaceId,
        requireConnected: true,
      });

  const provider =
    params.providerOverride ??
    resolveInstagramProviderForConnectionMode(loaded.providerMode);

  let media;
  try {
    media = await provider.getMedia(loaded.session, params.mediaId.trim());
  } catch (err) {
    if (err instanceof ProviderError && err.kind === "auth") {
      await markConnectionNeedsReauth({
        workspaceId: params.workspaceId,
        connectionId: params.connectionId,
        errorCode: err.code,
        errorMessage: err.message,
      });
    }
    return 0;
  }

  if (!media) return 0;

  let boundCount = 0;
  for (const automation of pending) {
    if (!isMediaPublishedAfterArm(media, automation.armedAt)) continue;
    const res = await bindAutomationScope({
      ruleId: automation.id,
      workspaceId: params.workspaceId,
      mediaId: media.id,
    });
    if (res.bound) {
      automation.mediaIds = [media.id];
      automation.targetMediaIds = [media.id];
      automation.scopeResolvedAt = res.scopeResolvedAt ?? new Date().toISOString();
      boundCount += 1;
    }
  }
  return boundCount;
}

/**
 * Periodic sweeper binding active unresolved `NEXT_POST` automations for channels
 * matching the permitted provider mode(s) without violating live pause gates.
 */
export async function resolvePendingNextPostScopes(options?: {
  allowedModes?: InstadmProviderMode[];
  limit?: number;
  providerFactory?: (mode: InstadmProviderMode) => ChannelProvider;
}): Promise<{
  checkedRules: number;
  checkedChannels: number;
  boundCount: number;
  errors: number;
}> {
  const allowedModes = options?.allowedModes ?? ["sandbox"];
  if (allowedModes.length === 0) {
    return { checkedRules: 0, checkedChannels: 0, boundCount: 0, errors: 0 };
  }

  const adminDb = createAdminClient();
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 200);

  const { data: pendingRules, error } = await adminDb
    .from("automation_rules")
    .select("*")
    .eq("status", "ACTIVE")
    .eq("post_scope", "NEXT_POST")
    .is("scope_resolved_at", null)
    .not("armed_at", "is", null)
    .limit(limit);

  if (error) {
    throw new Error(`PENDING_SCOPES_QUERY_FAILED: ${error.message}`);
  }

  const rows = pendingRules || [];
  if (rows.length === 0) {
    return { checkedRules: 0, checkedChannels: 0, boundCount: 0, errors: 0 };
  }

  const byConnection = new Map<string, AutomationDto[]>();
  for (const row of rows) {
    const dto = parseAutomationRowToDto(row as AutomationRuleRowLike);
    const list = byConnection.get(row.instagram_connection_id) ?? [];
    list.push(dto);
    byConnection.set(row.instagram_connection_id, list);
  }

  let checkedChannels = 0;
  let boundCount = 0;
  let errors = 0;

  for (const [connectionId, rules] of byConnection.entries()) {
    try {
      const loaded = await loadChannelSessionByConnectionId(connectionId, {
        expectedWorkspaceId: rules[0].workspaceId,
        requireConnected: true,
        requireUnpaused: true,
      });

      if (!allowedModes.includes(loaded.providerMode)) {
        continue;
      }

      checkedChannels += 1;
      const provider = options?.providerFactory
        ? options.providerFactory(loaded.providerMode)
        : resolveInstagramProviderForConnectionMode(loaded.providerMode);

      const mediaItems = await provider.listMedia(loaded.session, 10);
      for (const rule of rules) {
        const matchedMedia = findFirstMediaPublishedAfterArm(
          mediaItems,
          rule.armedAt
        );
        if (!matchedMedia) continue;
        const bindRes = await bindAutomationScope({
          ruleId: rule.id,
          workspaceId: rule.workspaceId,
          mediaId: matchedMedia.id,
        });
        if (bindRes.bound) {
          boundCount += 1;
        }
      }
    } catch (err) {
      errors += 1;
      if (err instanceof ProviderError && err.kind === "auth") {
        await markConnectionNeedsReauth({
          workspaceId: rules[0].workspaceId,
          connectionId,
          errorCode: err.code,
          errorMessage: err.message,
        });
      }
    }
  }

  return {
    checkedRules: rows.length,
    checkedChannels,
    boundCount,
    errors,
  };
}
