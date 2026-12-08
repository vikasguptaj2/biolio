/**
 * Normalizes a user-supplied search query for safe use inside PostgREST `ilike` filters
 * while preserving letters, numbers, spaces, `_`, `@`, `.`, `-`, and `+`.
 */
export function normalizeDatabaseSearchTerm(raw: string | null | undefined, maxLength = 100): string {
  return (raw || "")
    .trim()
    .slice(0, maxLength)
    .replace(/[\\*%(),\"']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
