import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { connection } from "next/server";
import { cookies } from "next/headers";
import { getSupabasePublicConfig } from "@/lib/supabase/keys";
import type { Database } from "@/src/types/database.types";

export type TypedSupabaseClient = SupabaseClient<Database>;

export async function createClient(): Promise<TypedSupabaseClient> {
  await connection();
  const cookieStore = await cookies();
  const { url: supabaseUrl, anonKey: supabaseAnonKey } = getSupabasePublicConfig();

  /* @supabase/ssr@0.5.2 bridges 3-arg vs @supabase/supabase-js@2.118.0 5-arg SupabaseClient generic */
  return createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(
        cookiesToSet: Array<{
          name: string;
          value: string;
          options?: Parameters<typeof cookieStore.set>[2];
        }>
      ) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        } catch {
          // The `setAll` method was called from a Server Component.
        }
      },
    },
  }) as unknown as TypedSupabaseClient;
}
