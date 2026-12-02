import { normalizePublicHttpsUrl } from "@/lib/video-links";

/** Verified Biolio attachments and legacy HTTPS images are the only image sources. */
export function normalizePortfolioImageUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (/^\/api\/media\/assets\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value)) return value;
  return normalizePublicHttpsUrl(value);
}
