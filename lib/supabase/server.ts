import "server-only";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cache } from "react";
import { connection } from "next/server";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import { cookies } from "next/headers";
import type { Database } from "@/src/types/database.types";

export type TypedSupabaseClient = SupabaseClient<Database>;

export async function createClient(): Promise<TypedSupabaseClient> {
  await connection();
  const cookieStore = await cookies();

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Missing Supabase environment variables: NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY"
    );
  }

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

export interface SessionWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  creator_role?: string | null;
  status: string;
  owner_id?: string;
  intended_modules?: string[] | null;
  workspace_entitlements?: Record<string, unknown> | Array<Record<string, unknown>> | null;
}

export interface SessionMembershipRow {
  workspace_id: string;
  role: "owner" | "admin" | "editor";
  status: string;
}

/**
 * Returns current authenticated user, verified account status, and authoritative workspace context.
 * Resolves active membership first, then falls back to owned workspace, ensuring single source of truth (Closes F-12, B-19).
 */
export const getSessionContext = cache(async function getSessionContext() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      user: null,
      profile: null,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended: false,
      isAccessUnavailable: authTemporarilyUnavailable(authError),
    };
  }

  // Fetch user profile
  const { data: profile, error: profileError } = await supabase
    .from("user_profiles")
    .select("*")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) {
    return {
      user,
      profile: null,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended: false,
      isAccessUnavailable: true,
    };
  }

  if (!profile) {
    return {
      user,
      profile: null,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended: false,
      isAccessUnavailable: true,
    };
  }

  const isSuspended = Boolean(profile && profile.account_status !== "active");

  // 1. Fetch user's active workspace membership
  const { data: memberships, error: membershipError } = await supabase
    .from("workspace_members")
    .select("workspace_id, role, status")
    .eq("user_id", user.id)
    .eq("status", "active")
    .order("created_at", { ascending: true })
    .limit(1);

  if (membershipError) {
    return {
      user,
      profile,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended,
      isAccessUnavailable: true,
    };
  }

  let membership: SessionMembershipRow | null =
    (memberships?.[0] as unknown as SessionMembershipRow) || null;

  let workspaceId = membership?.workspace_id;

  // 2. Fallback: check if user owns a workspace directly
  if (!workspaceId) {
    const { data: owned, error: ownershipError } = await supabase
      .from("workspaces")
      .select("id")
      .eq("owner_id", user.id)
      .order("created_at", { ascending: true })
      .limit(1);

    if (ownershipError) {
      return {
        user,
        profile,
        workspace: null,
        membership: null,
        entitlements: null,
        isSuspended,
        isAccessUnavailable: true,
      };
    }

    if (owned?.[0]?.id) {
      workspaceId = owned[0].id;
      membership = {
        workspace_id: workspaceId,
        role: "owner",
        status: "active",
      };
    }
  }

  if (!workspaceId) {
    return {
      user,
      profile,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended,
      isAccessUnavailable: false,
    };
  }

  // 3. Fetch full workspace with entitlements projection
  const { data: workspace, error: workspaceError } = await supabase
    .from("workspaces")
    .select("id, name, slug, creator_role, status, owner_id, intended_modules, workspace_entitlements(*)")
    .eq("id", workspaceId)
    .maybeSingle();

  if (workspaceError || !workspace) {
    return {
      user,
      profile,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended,
      isAccessUnavailable: true,
    };
  }

  const wsTyped = workspace as unknown as SessionWorkspaceRow | null;
  if (
    !membership ||
    !["owner", "admin", "editor"].includes(membership.role) ||
    !["active", "past_due"].includes(wsTyped?.status || "")
  ) {
    return {
      user,
      profile,
      workspace: null,
      membership: null,
      entitlements: null,
      isSuspended: isSuspended || !["active", "past_due"].includes(wsTyped?.status || ""),
      isAccessUnavailable: false,
    };
  }
  const rawEnt = Array.isArray(wsTyped?.workspace_entitlements)
    ? wsTyped.workspace_entitlements[0]
    : wsTyped?.workspace_entitlements;

  const { evaluateWorkspaceEntitlements } = await import("@/lib/entitlements");
  const entitlements = evaluateWorkspaceEntitlements(
    rawEnt as Record<string, unknown> | undefined,
    wsTyped?.intended_modules
  );

  return {
    user,
    profile,
    workspace: wsTyped,
    membership,
    entitlements,
    isSuspended,
    isAccessUnavailable: false,
  };
});
