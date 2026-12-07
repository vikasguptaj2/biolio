/**
 * Serializes JSON-LD data safely for HTML `<script type="application/ld+json">` tags.
 * Escapes `<`, `>`, and `&` so creator-controlled strings cannot close the script tag.
 */
export function safeJsonLd(data: Record<string, unknown>): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}
