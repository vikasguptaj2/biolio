/**
 * Pure tracked-link transformation & validation helpers shared between
 * Next.js services and `node --test` unit suites without Node/DB coupling.
 */

import type { LinkButtonDto, TrackedLinkDto } from "../../../instadm/automation-schemas";

export interface DesiredTrackedLinkSpec {
  position: number;
  slug: string;
  label: string;
  destination_url: string;
}

const SLUG_RE = /^[A-Za-z0-9]{6,24}$/;

const BOT_OR_SCANNER_UA_RE =
  /(facebookexternalhit|meta-externalfetcher|facebot|slackbot|discordbot|twitterbot|linkedinbot|whatsapp|telegrambot|applebot|googlebot|bingbot|baiduspider|yandexbot|duckduckbot|semrushbot|ahrefsbot|mj12bot|headlesschrome|phantomjs|puppeteer|playwright|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch|undici|http-client|urlpreview|linkpreview)/i;

export interface LinkRequestBotSignals {
  method?: string | null;
  userAgent?: string | null;
  purpose?: string | null;
  secPurpose?: string | null;
  xMoz?: string | null;
}

/**
 * Classifies automated preview bots, link scanners, and prefetch probes without
 * blocking legitimate HTTP redirects for human recipients.
 */
export function detectBotOrPreviewRequest(signals: LinkRequestBotSignals): boolean {
  const method = (signals.method || "GET").trim().toUpperCase();
  if (method === "HEAD") {
    return true;
  }

  const purposeValues = [signals.purpose, signals.secPurpose, signals.xMoz]
    .map((v) => (typeof v === "string" ? v.trim().toLowerCase() : ""))
    .filter(Boolean);
  if (
    purposeValues.some(
      (v) => v.includes("prefetch") || v.includes("preview") || v.includes("prerender")
    )
  ) {
    return true;
  }

  const ua = typeof signals.userAgent === "string" ? signals.userAgent.trim() : "";
  if (!ua) {
    return true;
  }

  return BOT_OR_SCANNER_UA_RE.test(ua);
}

export function validateTrackedDestinationUrl(
  rawUrl: string | null | undefined
): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2000 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function buildDesiredTrackedLinkSpecs(
  buttons: readonly LinkButtonDto[],
  generateSlug: () => string
): DesiredTrackedLinkSpec[] {
  const specs: DesiredTrackedLinkSpec[] = [];
  for (let position = 0; position < buttons.length && position < 3; position += 1) {
    const btn = buttons[position];
    const slug = generateSlug();
    if (!SLUG_RE.test(slug)) {
      throw new Error("GENERATED_TRACKED_LINK_SLUG_INVALID");
    }
    const cleanUrl = validateTrackedDestinationUrl(btn.url);
    if (!cleanUrl) {
      throw new Error(`INVALID_BUTTON_DESTINATION_URL_${position}`);
    }
    specs.push({
      position,
      slug,
      label: btn.label.trim().slice(0, 40),
      destination_url: cleanUrl,
    });
  }
  return specs;
}

export function mapTrackedLinkRowToDto(row: {
  id: string;
  position: number;
  slug: string;
  label: string;
  destination_url: string;
  click_count?: number;
}): TrackedLinkDto {
  return {
    id: row.id,
    position: Number(row.position),
    slug: row.slug,
    label: row.label,
    destinationUrl: row.destination_url,
    shortPath: `/l/${row.slug}`,
    ...(typeof row.click_count === "number" ? { clickCount: row.click_count } : {}),
  };
}

export function buildSlugMapFromTrackedLinks(
  links: ReadonlyArray<{ position: number; slug: string }>
): Map<number, string> {
  const map = new Map<number, string>();
  for (const item of links) {
    if (Number.isInteger(item.position) && item.position >= 0 && SLUG_RE.test(item.slug)) {
      map.set(item.position, item.slug);
    }
  }
  return map;
}

/**
 * Overlays active immutable rule-version slugs onto rule-level tracked links so
 * the automation builder preview always reflects the active current version's
 * `/l/<slug>` after edits while preserving historical v1 link slugs immutably.
 */
export function applyActiveVersionSlugsToTrackedLinks(
  trackedLinks: readonly TrackedLinkDto[],
  versionLinks: ReadonlyArray<{
    tracked_link_id?: string | null;
    position: number;
    slug: string;
  }>
): TrackedLinkDto[] {
  if (versionLinks.length === 0) {
    return [...trackedLinks];
  }

  const byTrackedId = new Map<string, string>();
  const byPosition = new Map<number, string>();
  for (const vl of versionLinks) {
    if (!SLUG_RE.test(vl.slug)) continue;
    if (typeof vl.tracked_link_id === "string" && vl.tracked_link_id) {
      byTrackedId.set(vl.tracked_link_id, vl.slug);
    }
    if (Number.isInteger(vl.position) && vl.position >= 0) {
      byPosition.set(vl.position, vl.slug);
    }
  }

  return trackedLinks.map((link) => {
    const activeSlug = byTrackedId.get(link.id) ?? byPosition.get(link.position);
    if (!activeSlug || activeSlug === link.slug) {
      return link;
    }
    return {
      ...link,
      slug: activeSlug,
      shortPath: `/l/${activeSlug}`,
    };
  });
}
