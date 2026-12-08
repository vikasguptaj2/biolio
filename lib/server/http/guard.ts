import "server-only";
import { cache } from "react";
import { NextRequest, NextResponse } from "next/server";
import type { User } from "@supabase/supabase-js";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import {
  classifyCreatorAuthState,
  type CreatorAuthState,
  type WorkspaceMemberRole,
} from "@/lib/creator-auth-state";
import { createClient } from "@/lib/supabase/server-client";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  getVerifiedAdminSession,
  ADMIN_STEP_UP_TTL_MS,
  constantTimeCompare,
  type AdminSession,
} from "@/lib/admin-auth";
import {
  requireEntitlement,
  EntitlementError,
} from "@/lib/server/entitlements/guard";
import { getServerEnv } from "@/lib/server/config/env";
import {
  evaluateWorkspaceEntitlements,
  type EvaluatedWorkspaceEntitlements,
} from "@/lib/entitlements";

/**
 * UNIFIED BACKEND ROUTE AUTHENTICATION & ACCESS CONTROL MATRIX (`lib/server/http/guard.ts`)
 *
 * Single authoritative creator session & workspace resolver shared across SSR,
 * /auth/continue, /onboarding, creator APIs, and DPDP account lifecycle handlers:
 * 1. `resolveCreatorSessionContext()`: Resolves the 8 explicit creator auth states.
 * 2. `requireAuthenticatedCreator()`: Verifies confirmed active creator session.
 * 3. `requireWorkspaceAccess({ minRole, module })`: Enforces unambiguous workspace role + module entitlements.
 * 4. `requireSuperAdmin({ requireStepUp })`: Isolated single-admin session verification.
 * 5. `requireCronWorker(request)`: Fail-closed constant-time CRON_SECRET verification.
 * 6. `verifySameOrigin(request)`: Cookie-authenticated CSRF protection.
 */

export class RouteAccessError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SessionProfileRow {
  id: string;
  email: string;
  full_name: string | null;
  avatar_url: string | null;
  account_status: string;
  suspended_reason?: string | null;
  created_at?: string;
}

export interface SessionWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  creator_role?: string | null;
  status: string;
  suspended_reason?: string | null;
  owner_id?: string;
  intended_modules?: string[] | null;
  workspace_entitlements?:
    | Record<string, unknown>
    | Array<Record<string, unknown>>
    | null;
}

export interface SessionMembershipRow {
  workspace_id: string;
  role: WorkspaceMemberRole;
  status: string;
}

export interface CreatorSessionContext {
  authState: CreatorAuthState;
  inconsistentReason: string | null;
  user: User | null;
  profile: SessionProfileRow | null;
  workspace: SessionWorkspaceRow | null;
  resolvedWorkspace: SessionWorkspaceRow | null;
  membership: SessionMembershipRow | null;
  resolvedMembership: SessionMembershipRow | null;
  entitlements: EvaluatedWorkspaceEntitlements | null;
  isSuspended: boolean;
  isAccessUnavailable: boolean;
}

export interface AuthenticatedCreatorContext {
  user: User;
  profile: SessionProfileRow;
  authState: Extract<CreatorAuthState, "active_no_workspace" | "active_with_workspace">;
  workspace: SessionWorkspaceRow | null;
}

export interface WorkspaceAccessContext {
  userId: string;
  userEmail: string;
  workspaceId: string;
  workspaceSlug: string;
  workspaceName: string;
  role: WorkspaceMemberRole;
  entitlements: EvaluatedWorkspaceEntitlements;
}

export function verifySameOrigin(request: NextRequest): void {
  const method = request.method.toUpperCase();
  if (["GET", "HEAD", "OPTIONS"].includes(method)) return;

  const origin = request.headers.get("origin");
  const secFetchSite = request.headers.get("sec-fetch-site");
  const referer = request.headers.get("referer");

  if (secFetchSite && secFetchSite !== "same-origin") {
    throw new RouteAccessError(
      403,
      "CSRF_REJECTED",
      "Cross-site mutation request rejected."
    );
  }

  if (origin) {
    try {
      if (new URL(origin).origin !== request.nextUrl.origin) {
        throw new Error("Origin mismatch");
      }
      return;
    } catch {
      throw new RouteAccessError(
        403,
        "CSRF_REJECTED",
        "Request origin could not be verified."
      );
    }
  }

  if (secFetchSite === "same-origin") return;

  if (referer) {
    try {
      if (new URL(referer).origin === request.nextUrl.origin) return;
    } catch {
      // Fall through to fail-closed rejection below
    }
  }

  throw new RouteAccessError(
    403,
    "CSRF_REJECTED",
    "Same-origin headers are required for mutations."
  );
}

async function fetchCreatorAuthUser(supabase: Awaited<ReturnType<typeof createClient>>) {
  const firstAttempt = await supabase.auth.getUser();
  if (!firstAttempt.error || !authTemporarilyUnavailable(firstAttempt.error)) {
    return firstAttempt;
  }
  await new Promise((resolve) => setTimeout(resolve, 150));
  return supabase.auth.getUser();
}

/**
 * Resolves the verified Supabase Auth identity, `user_profiles`, admin-separation
 * check, `workspace_members` (with explicit non-active check & multi-workspace
 * ambiguity detection), and workspace record into an 8-state contract.
 */
async function resolveCreatorSessionContextUncached(): Promise<CreatorSessionContext> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await fetchCreatorAuthUser(supabase);

  const authUnavailable = authTemporarilyUnavailable(authError);
  if (authUnavailable || authError || !user) {
    const empty = classifyCreatorAuthState({
      authUnavailable,
      hasUser: false,
      emailConfirmed: false,
    });
    return {
      ...empty,
      user: null,
      profile: null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
    };
  }

  if (!user.email_confirmed_at) {
    const unverified = classifyCreatorAuthState({
      hasUser: true,
      emailConfirmed: false,
    });
    return {
      ...unverified,
      user,
      profile: null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
    };
  }

  const adminDb = createAdminClient();
  const [
    { data: profile, error: profileError },
    { data: adminRoles, error: adminRoleError },
    { data: memberships, error: membershipError },
  ] = await Promise.all([
    adminDb
      .from("user_profiles")
      .select("id, email, full_name, avatar_url, account_status, suspended_reason, created_at")
      .eq("id", user.id)
      .maybeSingle(),
    adminDb
      .from("admin_user_roles")
      .select("role_id")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .is("revoked_at", null)
      .limit(1),
    adminDb
      .from("workspace_members")
      .select("workspace_id, role, status")
      .eq("user_id", user.id)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .limit(2),
  ]);

  if (profileError) {
    const failed = classifyCreatorAuthState({
      hasUser: true,
      emailConfirmed: true,
      profileError: true,
    });
    return {
      ...failed,
      user,
      profile: null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
    };
  }

  if (adminRoleError) {
    const failed = classifyCreatorAuthState({
      hasUser: true,
      emailConfirmed: true,
      profileError: true,
    });
    return {
      ...failed,
      user,
      profile: profile || null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
    };
  }

  if (membershipError) {
    const failed = classifyCreatorAuthState({
      hasUser: true,
      emailConfirmed: true,
      profile,
      isAdminIdentity: (adminRoles?.length || 0) > 0,
      membershipError: true,
    });
    return {
      ...failed,
      user,
      profile: profile || null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
    };
  }

  let ownedWorkspaces: Array<{ id: string }> | null = null;
  let hasOwnershipError = false;
  let nonActiveMembershipForOwnedWorkspace = false;
  let extraMembershipError = false;

  if (!memberships?.length) {
    const { data: ownedRows, error: ownershipError } = await adminDb
      .from("workspaces")
      .select("id")
      .eq("owner_id", user.id)
      .order("created_at", { ascending: true })
      .limit(2);

    if (ownershipError) {
      hasOwnershipError = true;
    } else {
      ownedWorkspaces = ownedRows || [];
      if (ownedWorkspaces.length === 1) {
        const { data: inactiveRows, error: inactiveError } = await adminDb
          .from("workspace_members")
          .select("status")
          .eq("workspace_id", ownedWorkspaces[0].id)
          .eq("user_id", user.id)
          .neq("status", "active")
          .limit(1);
        if (inactiveError) {
          extraMembershipError = true;
        } else if ((inactiveRows?.length || 0) > 0) {
          nonActiveMembershipForOwnedWorkspace = true;
        }
      }
    }
  }

  const candidateWorkspaceId =
    memberships?.length === 1
      ? memberships[0].workspace_id
      : !memberships?.length &&
          ownedWorkspaces?.length === 1 &&
          !nonActiveMembershipForOwnedWorkspace
        ? ownedWorkspaces[0].id
        : null;

  let resolvedWorkspaceRow: SessionWorkspaceRow | null = null;
  let hasWorkspaceError = false;

  if (candidateWorkspaceId && profile && (adminRoles?.length || 0) === 0 && !hasOwnershipError && !extraMembershipError) {
    const { data: wsData, error: workspaceError } = await adminDb
      .from("workspaces")
      .select("id, name, slug, creator_role, status, suspended_reason, owner_id, intended_modules, workspace_entitlements(*)")
      .eq("id", candidateWorkspaceId)
      .maybeSingle();

    if (workspaceError) {
      hasWorkspaceError = true;
    } else {
      resolvedWorkspaceRow = (wsData as unknown as SessionWorkspaceRow | null) ?? null;
    }
  }

  const classified = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    isAdminIdentity: (adminRoles?.length || 0) > 0,
    profileError: false,
    profile,
    membershipError: extraMembershipError,
    activeMemberships: memberships || [],
    ownershipError: hasOwnershipError,
    ownedWorkspaces,
    nonActiveMembershipForOwnedWorkspace,
    workspaceError: hasWorkspaceError,
    workspace: resolvedWorkspaceRow,
  });

  const activeWorkspace =
    classified.authState === "active_with_workspace" ? resolvedWorkspaceRow : null;
  const activeMembership =
    classified.authState === "active_with_workspace" ? classified.membership : null;

  let entitlements: EvaluatedWorkspaceEntitlements | null = null;
  if (activeWorkspace) {
    const rawEnt = Array.isArray(activeWorkspace.workspace_entitlements)
      ? activeWorkspace.workspace_entitlements[0]
      : activeWorkspace.workspace_entitlements;
    entitlements = evaluateWorkspaceEntitlements(
      rawEnt as Record<string, unknown> | undefined,
      activeWorkspace.intended_modules
    );
  }

  return {
    authState: classified.authState,
    inconsistentReason: classified.inconsistentReason,
    user,
    profile: profile || null,
    workspace: activeWorkspace,
    resolvedWorkspace: resolvedWorkspaceRow,
    membership: activeMembership,
    resolvedMembership: classified.membership,
    entitlements,
    isSuspended: classified.isSuspended,
    isAccessUnavailable: classified.isAccessUnavailable,
  };
}

export const getCachedCreatorSessionContext = cache(resolveCreatorSessionContextUncached);

export async function resolveCreatorSessionContext(): Promise<CreatorSessionContext> {
  return resolveCreatorSessionContextUncached();
}

function throwInconsistentAccessError(reason: string | null): never {
  if (reason === "WORKSPACE_AMBIGUOUS") {
    throw new RouteAccessError(
      409,
      "WORKSPACE_AMBIGUOUS",
      "Multiple active workspace memberships exist for this account. Contact support to resolve workspace selection."
    );
  }
  if (reason === "ADMIN_IDENTITY_CANNOT_BE_CREATOR") {
    throw new RouteAccessError(
      403,
      "ADMIN_IDENTITY_CANNOT_BE_CREATOR",
      "Administrator identities cannot access creator workspaces."
    );
  }
  if (reason === "INVALID_ROLE") {
    throw new RouteAccessError(
      403,
      "FORBIDDEN",
      "Workspace role assignment is invalid."
    );
  }
  throw new RouteAccessError(
    409,
    "ACCOUNT_STATE_INCONSISTENT",
    "Your creator account configuration needs attention before continuing. Contact support if this persists."
  );
}

/**
 * Verifies an active, email-confirmed creator session (both pre-onboarding and
 * workspace-provisioned) for account security routes like password change and session revocation.
 */
export async function requireAuthenticatedCreator(): Promise<AuthenticatedCreatorContext> {
  const ctx = await getCachedCreatorSessionContext();

  if (ctx.authState === "service_unavailable") {
    throw new RouteAccessError(
      503,
      "AUTHORIZATION_UNAVAILABLE",
      "Sign-in could not be verified. Please try again."
    );
  }
  if (ctx.authState === "anonymous" || !ctx.user) {
    throw new RouteAccessError(
      401,
      "UNAUTHENTICATED",
      "Creator session required. Please sign in."
    );
  }
  if (ctx.authState === "unverified") {
    throw new RouteAccessError(
      403,
      "EMAIL_UNVERIFIED",
      "Confirm your account email to continue."
    );
  }
  if (ctx.authState === "inconsistent_state") {
    throwInconsistentAccessError(ctx.inconsistentReason);
  }
  if (ctx.authState === "suspended" || ctx.authState === "workspace_unavailable" || !ctx.profile) {
    throw new RouteAccessError(
      403,
      "ACCOUNT_SUSPENDED",
      "Your creator account is not active."
    );
  }

  return {
    user: ctx.user,
    profile: ctx.profile,
    authState: ctx.authState,
    workspace: ctx.workspace,
  };
}

export async function requireWorkspaceAccess(options?: {
  minRole?: WorkspaceMemberRole;
  module?: "bio" | "instagram_automation" | "none";
}): Promise<WorkspaceAccessContext> {
  const ctx = await getCachedCreatorSessionContext();

  if (ctx.authState === "service_unavailable") {
    throw new RouteAccessError(
      503,
      "AUTHORIZATION_UNAVAILABLE",
      "Creator access could not be verified. Please retry shortly."
    );
  }
  if (ctx.authState === "anonymous" || !ctx.user) {
    throw new RouteAccessError(
      401,
      "UNAUTHENTICATED",
      "Creator session required. Please sign in."
    );
  }
  if (ctx.authState === "unverified") {
    throw new RouteAccessError(
      403,
      "EMAIL_UNVERIFIED",
      "Confirm your account email to access this workspace."
    );
  }
  if (ctx.authState === "inconsistent_state") {
    throwInconsistentAccessError(ctx.inconsistentReason);
  }
  if (ctx.authState === "suspended" || ctx.authState === "workspace_unavailable") {
    throw new RouteAccessError(
      403,
      "ACCOUNT_SUSPENDED",
      ctx.authState === "workspace_unavailable"
        ? "This workspace is currently suspended or closed."
        : "Your creator account is not active."
    );
  }
  if (ctx.authState === "active_no_workspace" || !ctx.workspace || !ctx.membership) {
    throw new RouteAccessError(
      403,
      "WORKSPACE_REQUIRED",
      "No active workspace found. Complete onboarding at /onboarding first."
    );
  }

  const role = ctx.membership.role;
  const minRole = options?.minRole || "editor";
  const roleRank: Record<WorkspaceMemberRole, number> = {
    editor: 1,
    admin: 2,
    owner: 3,
  };

  if (
    !Object.prototype.hasOwnProperty.call(roleRank, role) ||
    roleRank[role] < roleRank[minRole]
  ) {
    throw new RouteAccessError(
      403,
      "FORBIDDEN",
      `This action requires '${minRole}' workspace permissions.`
    );
  }

  const targetModule = options?.module || "bio";
  let entitlements: EvaluatedWorkspaceEntitlements;
  try {
    entitlements = await requireEntitlement(ctx.workspace.id, targetModule);
  } catch (err) {
    if (err instanceof EntitlementError) {
      throw new RouteAccessError(err.status, err.code, err.message);
    }
    throw err;
  }

  return {
    userId: ctx.user.id,
    userEmail: ctx.user.email || "",
    workspaceId: ctx.workspace.id,
    workspaceSlug: ctx.workspace.slug,
    workspaceName: ctx.workspace.name,
    role,
    entitlements,
  };
}

export async function requireSuperAdmin(options?: {
  requireStepUp?: boolean;
}): Promise<AdminSession> {
  const session = await getVerifiedAdminSession();
  if (!session) {
    throw new RouteAccessError(
      401,
      "UNAUTHENTICATED",
      "Valid Super Admin operator session required."
    );
  }

  if (
    options?.requireStepUp &&
    Date.now() - session.stepUpAt > ADMIN_STEP_UP_TTL_MS
  ) {
    throw new RouteAccessError(
      403,
      "STEP_UP_REQUIRED",
      "Step-up re-authentication required for high-risk administrative commands."
    );
  }

  return session;
}

export function requireCronWorker(request: NextRequest): void {
  const env = getServerEnv();
  const provided = request.headers.get("x-cron-secret") || "";
  if (
    !env.CRON_SECRET ||
    !provided ||
    !constantTimeCompare(provided, env.CRON_SECRET)
  ) {
    throw new RouteAccessError(
      401,
      "UNAUTHENTICATED",
      "Valid x-cron-secret header required."
    );
  }
}

export function handleRouteError(err: unknown): NextResponse {
  if (err instanceof RouteAccessError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (err instanceof EntitlementError) {
    return NextResponse.json(
      { error: { code: err.code, message: err.message } },
      { status: err.status, headers: { "Cache-Control": "no-store" } }
    );
  }
  const message =
    "The server could not complete this request. Please try again.";
  return NextResponse.json(
    { error: { code: "INTERNAL_ERROR", message } },
    { status: 500, headers: { "Cache-Control": "no-store" } }
  );
}
