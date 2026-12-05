export interface SupabasePublicConfig {
  url: string;
  anonKey: string;
}

/**
 * Resolves public Supabase URL and client API key cleanly while supporting both
 * modern publishable keys (`sb_publishable_*`) and legacy `anon` keys.
 * Static `process.env.NEXT_PUBLIC_*` reads are required for Next.js client inlining.
 */
export function getSupabasePublicConfig(): SupabasePublicConfig {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const anonKey = (
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ""
  ).trim();

  if (!url || !anonKey) {
    throw new Error(
      "Missing Supabase environment variables: NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY"
    );
  }

  return { url, anonKey };
}
