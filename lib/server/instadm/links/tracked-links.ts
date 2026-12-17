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
  buildDesiredTrackedLinkSpecs,
  buildSlugMapFromTrackedLinks,
  mapTrackedLinkRowToDto,
  validateTrackedDestinationUrl,
} from "@/lib/server/instadm/links/tracked-links-core";
import { createAdminClient } from "@/lib/supabase/admin";

export interface TrackedClickRegistrationResult {
  linkId: string;
  workspaceId: string;
  ruleId: string;
  destinationUrl: string;
  attributedDeliveryId: string | null;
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
  const { data, error } = await adminDb
    .from("instadm_tracked_links")
    .select("id, position, slug, label, destination_url")
    .eq("workspace_id", workspaceId)
    .eq("rule_id", ruleId)
    .order("position", { ascending: true });

  if (error) {
    throw new Error(`TRACKED_LINKS_QUERY_FAILED: ${error.message}`);
  }

  return (data || []).map((row) => mapTrackedLinkRowToDto(row));
}

export async function listSlugsForAutomation(
  workspaceId: string,
  ruleId: string
): Promise<Map<number, string>> {
  const links = await listTrackedLinksForAutomation(workspaceId, ruleId);
  return buildSlugMapFromTrackedLinks(links);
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

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_register_tracked_link_click", {
    p_slug: cleanSlug,
    p_delivery_id: verifiedDeliveryId ?? undefined,
    p_visitor_hash: visitorHash,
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
    workspaceId: String(obj.workspace_id || ""),
    ruleId: String(obj.rule_id || ""),
    destinationUrl: safeDestination,
    attributedDeliveryId:
      typeof obj.attributed_delivery_id === "string"
        ? obj.attributed_delivery_id
        : null,
  };
}
