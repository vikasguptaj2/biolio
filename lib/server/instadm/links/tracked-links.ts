import "server-only";
import type { Json } from "@/src/types/database.types";
import type { LinkButtonDto, TrackedLinkDto } from "@/lib/instadm/automation-schemas";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import {
  buildTrackedLinkUrl,
  generateTrackedLinkSlug,
  hashTrackedLinkVisitor,
  isValidTrackedLinkSlug,
  readTrackedLinkRef,
} from "@/lib/server/instadm/engine/postback-token";
import {
  applyActiveVersionSlugsToTrackedLinks,
  buildDesiredTrackedLinkSpecs,
  buildSlugMapFromTrackedLinks,
  detectBotOrPreviewRequest,
  mapTrackedLinkRowToDto,
  validateTrackedDestinationUrl,
} from "@/lib/server/instadm/links/tracked-links-core";
import { createAdminClient } from "@/lib/supabase/admin";

export interface TrackedClickRegistrationResult {
  linkId: string;
  versionLinkId: string | null;
  workspaceId: string;
  ruleId: string;
  destinationUrl: string;
  attributedDeliveryId: string | null;
  isBotSuspected: boolean;
  clickAttributionKind: "human_suspected" | "scanner_or_bot";
}

export function buildDesiredTrackedLinksPayload(
  buttons: readonly LinkButtonDto[]
): Json {
  return buildDesiredTrackedLinkSpecs(buttons, generateTrackedLinkSlug) as unknown as Json;
}

export async function listTrackedLinksForAutomation(
  workspaceId: string,
  ruleId: string
): Promise<TrackedLinkDto[]> {
  const adminDb = createAdminClient();
  const [linksRes, ruleRes] = await Promise.all([
    adminDb
      .from("instadm_tracked_links")
      .select("id, position, slug, label, destination_url")
      .eq("workspace_id", workspaceId)
      .eq("rule_id", ruleId)
      .order("position", { ascending: true }),
    adminDb
      .from("automation_rules")
      .select("current_version_id")
      .eq("workspace_id", workspaceId)
      .eq("id", ruleId)
      .maybeSingle(),
  ]);

  if (linksRes.error) {
    throw new Error(`TRACKED_LINKS_QUERY_FAILED: ${linksRes.error.message}`);
  }
  if (ruleRes.error) {
    throw new Error(`RULE_VERSION_LOOKUP_FAILED: ${ruleRes.error.message}`);
  }

  const baseLinks = (linksRes.data || []).map((row) => mapTrackedLinkRowToDto(row));
  const currentVersionId = ruleRes.data?.current_version_id;
  if (!currentVersionId || baseLinks.length === 0) {
    return baseLinks;
  }

  const { data: versionLinks, error: vErr } = await adminDb
    .from("instadm_rule_version_links")
    .select("tracked_link_id, position, slug")
    .eq("workspace_id", workspaceId)
    .eq("rule_version_id", currentVersionId)
    .eq("is_active", true)
    .order("position", { ascending: true });

  if (vErr) {
    throw new Error(`VERSION_TRACKED_LINKS_QUERY_FAILED: ${vErr.message}`);
  }

  return applyActiveVersionSlugsToTrackedLinks(baseLinks, versionLinks || []);
}

export async function listSlugsForAutomation(
  workspaceId: string,
  ruleId: string
): Promise<Map<number, string>> {
  const links = await listTrackedLinksForAutomation(workspaceId, ruleId);
  return buildSlugMapFromTrackedLinks(links);
}

/**
 * Resolves immutable version-level tracked slugs first (`instadm_rule_version_links`),
 * falling back to `instadm_tracked_links` only if a legacy rule version lacks rows.
 */
export async function listImmutableSlugsForRuleVersion(
  workspaceId: string,
  ruleVersionId: string,
  ruleId: string
): Promise<Map<number, string>> {
  const adminDb = createAdminClient();
  const { data, error } = await adminDb
    .from("instadm_rule_version_links")
    .select("position, slug, is_active")
    .eq("workspace_id", workspaceId)
    .eq("rule_version_id", ruleVersionId)
    .eq("is_active", true)
    .order("position", { ascending: true });

  if (error) {
    throw new Error(`VERSION_TRACKED_LINKS_QUERY_FAILED: ${error.message}`);
  }

  if (data && data.length > 0) {
    return buildSlugMapFromTrackedLinks(data);
  }

  return listSlugsForAutomation(workspaceId, ruleId);
}

export function buildPublicTrackedButtonUrl(params: {
  slug: string;
  deliveryId: string;
  requestOrigin?: string;
}): string {
  const origin = publicSiteOrigin(params.requestOrigin);
  return buildTrackedLinkUrl({
    origin,
    slug: params.slug,
    deliveryId: params.deliveryId,
  });
}

/**
 * Validates slug & optional signed delivery ref (`r`), records the privacy-preserving
 * click event via `instadm_register_tracked_link_click`, and returns the stored
 * owner-saved destination URL (preventing open redirects) or null when unknown.
 */
export async function registerTrackedLinkClick(params: {
  slug: string;
  ref?: string | null;
  clientIp?: string | null;
  method?: string | null;
  userAgent?: string | null;
  purpose?: string | null;
  secPurpose?: string | null;
  xMoz?: string | null;
}): Promise<TrackedClickRegistrationResult | null> {
  const cleanSlug = typeof params.slug === "string" ? params.slug.trim() : "";
  if (!isValidTrackedLinkSlug(cleanSlug)) {
    return null;
  }

  const verifiedDeliveryId = readTrackedLinkRef(params.ref);
  const visitorHash = hashTrackedLinkVisitor(
    `slug:${cleanSlug}`,
    params.clientIp ?? "unknown"
  );
  const isBotSuspected = detectBotOrPreviewRequest({
    method: params.method,
    userAgent: params.userAgent,
    purpose: params.purpose,
    secPurpose: params.secPurpose,
    xMoz: params.xMoz,
  });

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_register_tracked_link_click", {
    p_slug: cleanSlug,
    p_delivery_id: verifiedDeliveryId ?? undefined,
    p_visitor_hash: visitorHash,
    p_is_bot_suspected: isBotSuspected,
  });

  if (error || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`TRACKED_LINK_CLICK_RPC_FAILED: ${error?.message || "Invalid response"}`);
  }

  const obj = data as Record<string, unknown>;
  if (obj.found !== true) {
    return null;
  }

  const safeDestination = validateTrackedDestinationUrl(
    typeof obj.destination_url === "string" ? obj.destination_url : null
  );
  if (!safeDestination) {
    return null;
  }

  return {
    linkId: String(obj.link_id || ""),
    versionLinkId:
      typeof obj.version_link_id === "string" ? obj.version_link_id : null,
    workspaceId: String(obj.workspace_id || ""),
    ruleId: String(obj.rule_id || ""),
    destinationUrl: safeDestination,
    attributedDeliveryId:
      typeof obj.attributed_delivery_id === "string"
        ? obj.attributed_delivery_id
        : null,
    isBotSuspected,
    clickAttributionKind: isBotSuspected ? "scanner_or_bot" : "human_suspected",
  };
}
