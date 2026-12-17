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
  sha256Hex,
  type AdminSession,
} from "@/lib/admin-auth";
import {
  extractJwtAmrEntries,
  extractJwtSessionId,
  extractJwtSubject,
  type JwtAmrEntry,
} from "@/lib/recovery-marker";
import {
  requireEntitlement,
  EntitlementError,
} from "@/lib/server/entitlements/guard";
import { getServerEnv } from "@/lib/server/config/env";
import {
  evaluateWorkspaceEntitlements,
  type EvaluatedWorkspaceEntitlements,
} from "@/lib/entitlements";
import { readSelectedInstadmWorkspaceCookie } from "@/lib/server/instadm/workspace-cookie";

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
  primary_bio_workspace_id?: string | null;
  locale?: string;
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
  workspace_kind?: string | null;
  instadm_paused?: boolean;
  instadm_paused_reason?: string | null;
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

export interface AuthorizedWorkspaceEntry {
  workspace: SessionWorkspaceRow;
  membership: SessionMembershipRow;
  hasBioProfile: boolean;
  bioHandle: string | null;
  entitlements: EvaluatedWorkspaceEntitlements;
}

export type CreatorMfaState = "not_enrolled" | "challenge_required" | "verified";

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
  mfaState: CreatorMfaState;
  mfaRequired: boolean;
  aalCurrentLevel: string | null;
  aalNextLevel: string | null;
  authorizedWorkspaces: AuthorizedWorkspaceEntry[];
  bioWorkspace: SessionWorkspaceRow | null;
  bioMembership: SessionMembershipRow | null;
  instadmWorkspace: SessionWorkspaceRow | null;
  instadmMembership: SessionMembershipRow | null;
  invalidWorkspaceSelection: boolean;
  workspaceSelectionRequired: boolean;
  sessionId: string | null;
  sessionBindingHash: string | null;
  sessionAmr: JwtAmrEntry[];
}

export interface AuthenticatedCreatorContext {
  user: User;
  profile: SessionProfileRow;
  authState: Extract<CreatorAuthState, "active_no_workspace" | "active_with_workspace">;
  workspace: SessionWorkspaceRow | null;
  mfaState: CreatorMfaState;
  mfaRequired: boolean;
  sessionId: string | null;
  sessionBindingHash: string | null;
  sessionAmr: JwtAmrEntry[];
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

function extractEvaluatedEntitlements(ws: SessionWorkspaceRow): EvaluatedWorkspaceEntitlements {
  const rawEnt = Array.isArray(ws.workspace_entitlements)
    ? ws.workspace_entitlements[0]
    : ws.workspace_entitlements;
  return evaluateWorkspaceEntitlements(
    rawEnt as Record<string, unknown> | undefined,
    ws.intended_modules
  );
}

const VALID_CREATOR_ROLES = new Set<string>(["owner", "admin", "editor"]);

function emptyMultiWorkspaceFields(): Pick<
  CreatorSessionContext,
  | "mfaState"
  | "mfaRequired"
  | "aalCurrentLevel"
  | "aalNextLevel"
  | "authorizedWorkspaces"
  | "bioWorkspace"
  | "bioMembership"
  | "instadmWorkspace"
  | "instadmMembership"
  | "invalidWorkspaceSelection"
  | "workspaceSelectionRequired"
  | "sessionId"
  | "sessionBindingHash"
  | "sessionAmr"
> {
  return {
    mfaState: "not_enrolled",
    mfaRequired: false,
    aalCurrentLevel: null,
    aalNextLevel: null,
    authorizedWorkspaces: [],
    bioWorkspace: null,
    bioMembership: null,
    instadmWorkspace: null,
    instadmMembership: null,
    invalidWorkspaceSelection: false,
    workspaceSelectionRequired: false,
    sessionId: null,
    sessionBindingHash: null,
    sessionAmr: [],
  };
}

/**
 * Resolves the verified Supabase Auth identity, authenticator assurance level,
 * `user_profiles`, admin-separation check, active `workspace_members`, and
 * explicit validated BioLink + InstaDM workspace selections into an authoritative
 * session context.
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
      ...emptyMultiWorkspaceFields(),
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
      ...emptyMultiWorkspaceFields(),
    };
  }

  const adminDb = createAdminClient();
  const [
    { data: profile, error: profileError },
    { data: adminRoles, error: adminRoleError },
    { data: memberships, error: membershipError },
    aalResult,
    sessionResult,
    selectedCookie,
  ] = await Promise.all([
    adminDb
      .from("user_profiles")
      .select(
        "id, email, full_name, avatar_url, account_status, suspended_reason, created_at, primary_bio_workspace_id, locale"
      )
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
      .limit(50),
    supabase.auth.mfa.getAuthenticatorAssuranceLevel().catch(() => ({
      data: null,
      error: { name: "AuthRetryableFetchError", status: 503 },
    })),
    supabase.auth.getSession().catch(() => ({
      data: { session: null },
      error: null,
    })),
    readSelectedInstadmWorkspaceCookie(),
  ]);

  const sessionAccessToken = sessionResult?.data?.session?.access_token;
  const jwtSubject = extractJwtSubject(sessionAccessToken);
  let sessionId =
    sessionAccessToken && (!jwtSubject || jwtSubject === user.id)
      ? extractJwtSessionId(sessionAccessToken)
      : null;
  let sessionAmr: JwtAmrEntry[] =
    sessionAccessToken && (!jwtSubject || jwtSubject === user.id)
      ? extractJwtAmrEntries(sessionAccessToken)
      : [];

  if (!sessionId) {
    const claimsRes = await supabase.auth.getClaims().catch(() => null);
    const claims = claimsRes?.data?.claims as
      | (Record<string, unknown> & {
          sub?: unknown;
          session_id?: unknown;
          amr?: unknown;
        })
      | undefined;
    if (
      claims &&
      typeof claims.sub === "string" &&
      claims.sub === user.id &&
      typeof claims.session_id === "string" &&
      claims.session_id.trim()
    ) {
      sessionId = claims.session_id.trim();
      if (Array.isArray(claims.amr)) {
        sessionAmr = claims.amr
          .map((entry) =>
            entry &&
            typeof entry === "object" &&
            typeof (entry as { method?: unknown }).method === "string" &&
            typeof (entry as { timestamp?: unknown }).timestamp === "number" &&
            Number.isFinite((entry as { timestamp: number }).timestamp) &&
            (entry as { timestamp: number }).timestamp > 0
              ? {
                  method: (entry as { method: string }).method
                    .trim()
                    .toLowerCase(),
                  timestamp: (entry as { timestamp: number }).timestamp,
                }
              : null
          )
          .filter((entry): entry is JwtAmrEntry => Boolean(entry && entry.method));
      }
    }
  }

  const sessionBindingHash = sessionId
    ? sha256Hex(`biolio:instadm:session:v1:${user.id}:${sessionId}`)
    : null;
  void jwtSubject;
  void sessionAccessToken;

  if (authTemporarilyUnavailable(aalResult.error as { name?: string; status?: number } | null)) {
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
      ...emptyMultiWorkspaceFields(),
    };
  }

  const aalCurrentLevel = aalResult.data?.currentLevel ?? null;
  const aalNextLevel = aalResult.data?.nextLevel ?? null;
  const hasVerifiedFactor =
    Array.isArray(user.factors) && user.factors.some((f) => f.status === "verified");
  const mfaRequired = Boolean(
    (hasVerifiedFactor || aalNextLevel === "aal2") && aalCurrentLevel !== "aal2"
  );
  const mfaState: CreatorMfaState = mfaRequired
    ? "challenge_required"
    : hasVerifiedFactor || aalCurrentLevel === "aal2"
      ? "verified"
      : "not_enrolled";

  const buildServiceUnavailableResult = () => {
    const failed = classifyCreatorAuthState({
      hasUser: true,
      emailConfirmed: true,
      profileError: true,
    });
    return {
      ...failed,
      user,
      profile: profile ? (profile as unknown as SessionProfileRow) : null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
      ...emptyMultiWorkspaceFields(),
      mfaState,
      mfaRequired,
      aalCurrentLevel,
      aalNextLevel,
    };
  };

  if (profileError) {
    return buildServiceUnavailableResult();
  }
  if (adminRoleError) {
    return buildServiceUnavailableResult();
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
      profile: (profile as unknown as SessionProfileRow) || null,
      workspace: null,
      resolvedWorkspace: null,
      membership: null,
      resolvedMembership: null,
      entitlements: null,
      ...emptyMultiWorkspaceFields(),
      mfaState,
      mfaRequired,
      aalCurrentLevel,
      aalNextLevel,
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

  const authorizedWorkspaces: AuthorizedWorkspaceEntry[] = [];
  let hasWorkspaceError = false;

  if (
    profile &&
    (adminRoles?.length || 0) === 0 &&
    !hasOwnershipError &&
    !extraMembershipError
  ) {
    const memberWsIds = (memberships || []).map((m) => m.workspace_id);
    const candidateIds = memberWsIds.length
      ? memberWsIds
      : ownedWorkspaces?.length === 1 && !nonActiveMembershipForOwnedWorkspace
        ? [ownedWorkspaces[0].id]
        : [];

    if (candidateIds.length > 0) {
      const [wsRowsRes, bioRowsRes] = await Promise.all([
        adminDb
          .from("workspaces")
          .select(
            "id, name, slug, creator_role, status, suspended_reason, owner_id, intended_modules, workspace_kind, instadm_paused, instadm_paused_reason, workspace_entitlements(*)"
          )
          .in("id", candidateIds),
        adminDb
          .from("bio_profiles")
          .select("workspace_id, handle")
          .in("workspace_id", candidateIds),
      ]);

      if (wsRowsRes.error) {
        const workspaceError = wsRowsRes.error;
        if (workspaceError) {
          hasWorkspaceError = true;
        }
      } else if (bioRowsRes.error) {
        hasWorkspaceError = true;
      } else {
        const wsMap = new Map(
          (wsRowsRes.data || []).map((row) => [
            row.id,
            row as unknown as SessionWorkspaceRow,
          ])
        );
        const bioMap = new Map(
          (bioRowsRes.data || []).map((b) => [b.workspace_id, String(b.handle)])
        );

        const membershipList = (memberships && memberships.length > 0
          ? memberships
          : candidateIds.map((id) => ({
              workspace_id: id,
              role: "owner" as WorkspaceMemberRole,
              status: "active",
            }))) as Array<{ workspace_id: string; role: string; status: string }>;

        for (const m of membershipList) {
          if (!VALID_CREATOR_ROLES.has(m.role)) continue;
          const wsRow = wsMap.get(m.workspace_id);
          if (!wsRow) continue;
          const bioHandle = bioMap.get(wsRow.id) ?? null;
          authorizedWorkspaces.push({
            workspace: wsRow,
            membership: {
              workspace_id: m.workspace_id,
              role: m.role as WorkspaceMemberRole,
              status: "active",
            },
            hasBioProfile: Boolean(bioHandle),
            bioHandle,
            entitlements: extractEvaluatedEntitlements(wsRow),
          });
        }
      }
    }
  }

  const activeMembershipsCount = (memberships || []).length;
  const typedProfile = (profile as unknown as SessionProfileRow) || null;
  const primaryBioWsId = typedProfile?.primary_bio_workspace_id ?? null;

  // Deterministic BioLink workspace resolution (preserves personal BioLink across team workspaces)
  const activeAuthorized = authorizedWorkspaces.filter((entry) =>
    ["active", "past_due"].includes(entry.workspace.status)
  );
  const bioCandidates = authorizedWorkspaces.filter(
    (entry) =>
      entry.hasBioProfile ||
      entry.workspace.workspace_kind === "personal" ||
      (entry.workspace.intended_modules || []).includes("bio")
  );
  const bioEntry =
    (primaryBioWsId
      ? authorizedWorkspaces.find((entry) => entry.workspace.id === primaryBioWsId) ?? null
      : null) ||
    (bioCandidates.length === 1 ? bioCandidates[0] : null);

  // Explicit InstaDM workspace resolution from validated HttpOnly cookie or unambiguous single workspace
  let instadmEntry: AuthorizedWorkspaceEntry | null = null;
  let invalidWorkspaceSelection = false;
  let workspaceSelectionRequired = false;

  if (selectedCookie.present) {
    const matched = selectedCookie.workspaceId
      ? authorizedWorkspaces.find(
          (entry) => entry.workspace.id === selectedCookie.workspaceId
        ) ?? null
      : null;
    if (!matched) {
      invalidWorkspaceSelection = true;
    } else {
      instadmEntry = matched;
    }
  } else if (activeAuthorized.length === 1) {
    instadmEntry = activeAuthorized[0];
  } else if (authorizedWorkspaces.length === 1) {
    instadmEntry = authorizedWorkspaces[0];
  } else if (activeAuthorized.length > 1 || authorizedWorkspaces.length > 1) {
    workspaceSelectionRequired = true;
  }

  // Determine the single classified workspace for existing state checks
  const preferredPrimaryOrCookieId =
    (!invalidWorkspaceSelection && instadmEntry?.workspace.id) ||
    bioEntry?.workspace.id ||
    null;

  const classified = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    isAdminIdentity: (adminRoles?.length || 0) > 0,
    profileError: false,
    profile: typedProfile,
    membershipError: extraMembershipError,
    activeMemberships: memberships || [],
    ownershipError: hasOwnershipError,
    ownedWorkspaces,
    nonActiveMembershipForOwnedWorkspace,
    workspaceError: hasWorkspaceError,
    workspace:
      (preferredPrimaryOrCookieId
        ? authorizedWorkspaces.find((e) => e.workspace.id === preferredPrimaryOrCookieId)
            ?.workspace ?? null
        : authorizedWorkspaces[0]?.workspace ?? null) || null,
    selectedWorkspaceId:
      !invalidWorkspaceSelection && instadmEntry ? instadmEntry.workspace.id : null,
    primaryBioWorkspaceId: bioEntry?.workspace.id ?? primaryBioWsId,
  });

  // Legitimate multi-workspace InstaDM-only user who has not yet chosen an active workspace
  // is still authenticated & active (must prompt explicit selection instead of failing with WORKSPACE_AMBIGUOUS).
  const isLegitimateMultiWorkspacePendingSelection =
    classified.authState === "inconsistent_state" &&
    classified.inconsistentReason === "WORKSPACE_AMBIGUOUS" &&
    activeMembershipsCount > 1 &&
    authorizedWorkspaces.length > 1 &&
    activeAuthorized.length >= 1;

  const normalizedAuthState: CreatorAuthState = isLegitimateMultiWorkspacePendingSelection
    ? typedProfile && typedProfile.account_status !== "active"
      ? "suspended"
      : "active_with_workspace"
    : classified.authState;

  const normalizedInconsistentReason = isLegitimateMultiWorkspacePendingSelection
    ? null
    : classified.inconsistentReason;

  const primaryEntry =
    (preferredPrimaryOrCookieId
      ? authorizedWorkspaces.find((e) => e.workspace.id === preferredPrimaryOrCookieId) ??
        null
      : null) ||
    bioEntry ||
    instadmEntry;

  const resolvedWorkspaceRow = primaryEntry?.workspace ?? null;
  const resolvedMembershipRow = primaryEntry?.membership ?? classified.membership ?? null;

  const activeWorkspace =
    normalizedAuthState === "active_with_workspace" &&
    resolvedWorkspaceRow &&
    ["active", "past_due"].includes(resolvedWorkspaceRow.status)
      ? resolvedWorkspaceRow
      : null;
  const activeMembership = activeWorkspace ? resolvedMembershipRow : null;

  const entitlements = activeWorkspace ? extractEvaluatedEntitlements(activeWorkspace) : null;

  return {
    authState: normalizedAuthState,
    inconsistentReason: normalizedInconsistentReason,
    user,
    profile: typedProfile,
    workspace: activeWorkspace,
    resolvedWorkspace: resolvedWorkspaceRow,
    membership: activeMembership,
    resolvedMembership: resolvedMembershipRow,
    entitlements,
    isSuspended:
      normalizedAuthState === "suspended" ||
      normalizedAuthState === "workspace_unavailable" ||
      classified.isSuspended,
    isAccessUnavailable: classified.isAccessUnavailable,
    mfaState,
    mfaRequired,
    aalCurrentLevel,
    aalNextLevel,
    authorizedWorkspaces,
    bioWorkspace: bioEntry?.workspace ?? null,
    bioMembership: bioEntry?.membership ?? null,
    instadmWorkspace: instadmEntry?.workspace ?? null,
    instadmMembership: instadmEntry?.membership ?? null,
    invalidWorkspaceSelection,
    workspaceSelectionRequired,
    sessionId,
    sessionBindingHash,
    sessionAmr,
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
export async function requireAuthenticatedCreator(options?: {
  allowMfaPending?: boolean;
}): Promise<AuthenticatedCreatorContext> {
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
  if (ctx.mfaRequired && !options?.allowMfaPending) {
    throw new RouteAccessError(
      403,
      "MFA_REQUIRED",
      "Complete authenticator two-factor verification to continue."
    );
  }

  return {
    user: ctx.user,
    profile: ctx.profile,
    authState: ctx.authState,
    workspace: ctx.workspace,
    mfaState: ctx.mfaState,
    mfaRequired: ctx.mfaRequired,
    sessionId: ctx.sessionId,
    sessionBindingHash: ctx.sessionBindingHash,
    sessionAmr: ctx.sessionAmr,
  };
}

export async function requireWorkspaceAccess(options?: {
  minRole?: WorkspaceMemberRole;
  module?: "bio" | "instagram_automation" | "none";
  workspaceId?: string;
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
  if (ctx.mfaRequired) {
    throw new RouteAccessError(
      403,
      "MFA_REQUIRED",
      "Complete two-factor verification before accessing workspace resources."
    );
  }
  if (ctx.authState === "active_no_workspace" || !ctx.authorizedWorkspaces.length) {
    throw new RouteAccessError(
      403,
      "WORKSPACE_REQUIRED",
      "No active workspace found. Complete onboarding at /onboarding first."
    );
  }

  const targetModule = options?.module || "bio";
  let selectedEntry: AuthorizedWorkspaceEntry | null = null;

  if (options?.workspaceId) {
    selectedEntry =
      ctx.authorizedWorkspaces.find((e) => e.workspace.id === options.workspaceId) ??
      null;
    if (!selectedEntry) {
      throw new RouteAccessError(
        404,
        "WORKSPACE_NOT_FOUND",
        "Workspace not found or access revoked."
      );
    }
  } else if (targetModule === "bio") {
    if (ctx.bioWorkspace && ctx.bioMembership) {
      selectedEntry =
        ctx.authorizedWorkspaces.find((e) => e.workspace.id === ctx.bioWorkspace!.id) ??
        null;
    }
    if (!selectedEntry) {
      throw new RouteAccessError(
        403,
        "BIO_WORKSPACE_REQUIRED",
        "Claim your personal BioLink handle at /onboarding before using Bio Studio."
      );
    }
  } else {
    if (ctx.invalidWorkspaceSelection) {
      throw new RouteAccessError(
        403,
        "WORKSPACE_ACCESS_DENIED",
        "Selected workspace is no longer accessible. Choose another workspace."
      );
    }
    if (ctx.instadmWorkspace) {
      selectedEntry =
        ctx.authorizedWorkspaces.find(
          (e) => e.workspace.id === ctx.instadmWorkspace!.id
        ) ?? null;
    } else if (ctx.workspaceSelectionRequired) {
      throw new RouteAccessError(
        409,
        "WORKSPACE_SELECTION_REQUIRED",
        "Select an active workspace before continuing."
      );
    } else if (ctx.bioWorkspace) {
      selectedEntry =
        ctx.authorizedWorkspaces.find((e) => e.workspace.id === ctx.bioWorkspace!.id) ??
        null;
    }
  }

  if (!selectedEntry) {
    throw new RouteAccessError(
      403,
      "WORKSPACE_REQUIRED",
      "No active workspace found. Complete onboarding at /onboarding first."
    );
  }

  if (!["active", "past_due"].includes(selectedEntry.workspace.status)) {
    throw new RouteAccessError(
      403,
      "ACCOUNT_SUSPENDED",
      "This workspace is currently suspended or closed."
    );
  }

  const role = selectedEntry.membership.role;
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

  let entitlements: EvaluatedWorkspaceEntitlements;
  try {
    entitlements = await requireEntitlement(selectedEntry.workspace.id, targetModule);
  } catch (err) {
    if (err instanceof EntitlementError) {
      throw new RouteAccessError(err.status, err.code, err.message);
    }
    throw err;
  }

  return {
    userId: ctx.user.id,
    userEmail: ctx.user.email || "",
    workspaceId: selectedEntry.workspace.id,
    workspaceSlug: selectedEntry.workspace.slug,
    workspaceName: selectedEntry.workspace.name,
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
