/**
 * Extracts the Instagram shortcode from `/p/<code>`, `/reel/<code>`,
 * `/reels/<code>`, or `/tv/<code>` URLs, or returns null when absent.
 */
export function instagramShortcode(url: string | null | undefined): string | null {
  if (!url || typeof url !== "string") return null;
  const match =
    /instagram\.com\/(?:[\w.]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i.exec(
      url.trim()
    );
  return match?.[1] ?? null;
}
