import "server-only";
import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/supabase/keys";
import type { Database } from "@/src/types/database.types";

/**
 * COOKIE-FREE PUBLIC SUPABASE CLIENT (`publicClient()`)
 *
 * Used strictly on cacheable public surfaces (`/[handle]`, `/[handle]/blog/[slug]`,
 * `/r/[token]`, `sitemap.xml`) so Next.js 16 never binds request cookies or
 * calls `supabase.auth.getUser()` on public traffic (Closes Audit B-20).
 */
export function createPublicClient() {
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabasePublicConfig();

  return createSupabaseClient<Database>(supabaseUrl, supabaseAnonKey, {
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}

