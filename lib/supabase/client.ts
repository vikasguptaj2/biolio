import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/supabase/keys";
import type { Database } from "@/src/types/database.types";

export type TypedSupabaseClient = SupabaseClient<Database>;

export function createClient(): TypedSupabaseClient {
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabasePublicConfig();

  /* @supabase/ssr@0.5.2 bridges 3-arg vs @supabase/supabase-js@2.118.0 5-arg SupabaseClient generic */
  return createBrowserClient(supabaseUrl, supabaseAnonKey) as unknown as TypedSupabaseClient;
}
