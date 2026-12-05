import "server-only";
import { cache } from "react";
import {
  resolveCreatorSessionContext,
  type CreatorSessionContext,
  type SessionMembershipRow,
  type SessionProfileRow,
  type SessionWorkspaceRow,
} from "@/lib/server/http/guard";
import { createClient, type TypedSupabaseClient } from "@/lib/supabase/server-client";

export { createClient };
export type {
  TypedSupabaseClient,
  CreatorSessionContext,
  SessionMembershipRow,
  SessionProfileRow,
  SessionWorkspaceRow,
};

/**
 * Request-memoized authoritative creator session context for Server Components
 * and Route Handlers.
 */
export const getSessionContext = cache(async function getSessionContext() {
  return resolveCreatorSessionContext();
});
