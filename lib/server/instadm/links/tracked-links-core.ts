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

const SLUG_RE = /^[A-Za-z0-9]{6,16}$/;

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
