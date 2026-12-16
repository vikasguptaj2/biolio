export type CreatorAuthState =
  | "anonymous"
  | "service_unavailable"
  | "unverified"
  | "inconsistent_state"
  | "suspended"
  | "active_no_workspace"
  | "workspace_unavailable"
  | "active_with_workspace";

export type WorkspaceMemberRole = "owner" | "admin" | "editor";

export interface ClassifiedProfileRow {
  id: string;
  account_status: string;
  suspended_reason?: string | null;
}

export interface ClassifiedMembershipRow {
  workspace_id: string;
  role: string;
  status: string;
}

export interface ClassifiedWorkspaceRow {
  id: string;
  name: string;
  slug: string;
  status: string;
  suspended_reason?: string | null;
}

export interface ClassifyCreatorAuthInput {
  authUnavailable?: boolean;
  hasUser: boolean;
  emailConfirmed: boolean;
  isAdminIdentity?: boolean;
  profileError?: boolean;
  profile?: ClassifiedProfileRow | null;
  membershipError?: boolean;
  activeMemberships?: ClassifiedMembershipRow[] | null;
  ownershipError?: boolean;
  ownedWorkspaces?: Array<{ id: string }> | null;
  nonActiveMembershipForOwnedWorkspace?: boolean;
  workspaceError?: boolean;
  workspace?: ClassifiedWorkspaceRow | null;
  selectedWorkspaceId?: string | null;
  primaryBioWorkspaceId?: string | null;
}

export interface ClassifiedCreatorAuthResult {
  authState: CreatorAuthState;
  isSuspended: boolean;
  isAccessUnavailable: boolean;
  inconsistentReason: string | null;
  membership: {
    workspace_id: string;
    role: WorkspaceMemberRole;
    status: "active";
  } | null;
  workspaceId: string | null;
}

const VALID_ROLES = new Set<string>(["owner", "admin", "editor"]);

/**
 * Authoritative 8-state decision function shared by SSR session loading, API
 * route authorization guards, /auth/continue, /onboarding, and /api/account/delete.
 */
export function classifyCreatorAuthState(
  input: ClassifyCreatorAuthInput
): ClassifiedCreatorAuthResult {
  if (input.authUnavailable) {
    return {
      authState: "service_unavailable",
      isSuspended: false,
      isAccessUnavailable: true,
      inconsistentReason: null,
      membership: null,
      workspaceId: null,
    };
  }

  if (!input.hasUser) {
    return {
      authState: "anonymous",
      isSuspended: false,
      isAccessUnavailable: false,
      inconsistentReason: null,
      membership: null,
      workspaceId: null,
    };
  }

  if (!input.emailConfirmed) {
    return {
      authState: "unverified",
      isSuspended: false,
      isAccessUnavailable: false,
      inconsistentReason: null,
      membership: null,
      workspaceId: null,
    };
  }

  if (input.profileError || input.membershipError || input.ownershipError) {
    return {
      authState: "service_unavailable",
      isSuspended: false,
      isAccessUnavailable: true,
      inconsistentReason: null,
      membership: null,
      workspaceId: null,
    };
  }

  if (!input.profile) {
    return {
      authState: "inconsistent_state",
      isSuspended: false,
      isAccessUnavailable: false,
      inconsistentReason: "PROFILE_MISSING",
      membership: null,
      workspaceId: null,
    };
  }

  if (input.isAdminIdentity) {
    return {
      authState: "inconsistent_state",
      isSuspended: false,
      isAccessUnavailable: false,
      inconsistentReason: "ADMIN_IDENTITY_CANNOT_BE_CREATOR",
      membership: null,
      workspaceId: null,
    };
  }

  const profileSuspended = input.profile.account_status !== "active";

  const activeMemberships = input.activeMemberships || [];
  let chosenRawMembership: ClassifiedMembershipRow | null = null;
  if (activeMemberships.length > 1) {
    const selectedMatch = input.selectedWorkspaceId
      ? activeMemberships.find((m) => m.workspace_id === input.selectedWorkspaceId) ?? null
      : null;
    const primaryMatch =
      !selectedMatch && !input.selectedWorkspaceId && input.primaryBioWorkspaceId
        ? activeMemberships.find((m) => m.workspace_id === input.primaryBioWorkspaceId) ?? null
        : null;
    chosenRawMembership = selectedMatch || primaryMatch;
    if (!chosenRawMembership) {
      return {
        authState: "inconsistent_state",
        isSuspended: profileSuspended,
        isAccessUnavailable: false,
        inconsistentReason: "WORKSPACE_AMBIGUOUS",
        membership: null,
        workspaceId: null,
      };
    }
  } else if (activeMemberships.length === 1) {
    chosenRawMembership = activeMemberships[0];
  }

  let resolvedMembership: ClassifiedCreatorAuthResult["membership"] = null;
  if (chosenRawMembership) {
    const raw = chosenRawMembership;
    if (!VALID_ROLES.has(raw.role)) {
      return {
        authState: "inconsistent_state",
        isSuspended: profileSuspended,
        isAccessUnavailable: false,
        inconsistentReason: "INVALID_ROLE",
        membership: null,
        workspaceId: raw.workspace_id,
      };
    }
    resolvedMembership = {
      workspace_id: raw.workspace_id,
      role: raw.role as WorkspaceMemberRole,
      status: "active",
    };
  } else {
    const owned = input.ownedWorkspaces || [];
    if (owned.length > 1) {
      return {
        authState: "inconsistent_state",
        isSuspended: profileSuspended,
        isAccessUnavailable: false,
        inconsistentReason: "WORKSPACE_AMBIGUOUS",
        membership: null,
        workspaceId: null,
      };
    }
    if (owned.length === 1) {
      if (input.nonActiveMembershipForOwnedWorkspace) {
        return {
          authState: "inconsistent_state",
          isSuspended: profileSuspended,
          isAccessUnavailable: false,
          inconsistentReason: "MEMBERSHIP_INACTIVE",
          membership: null,
          workspaceId: owned[0].id,
        };
      }
      resolvedMembership = {
        workspace_id: owned[0].id,
        role: "owner",
        status: "active",
      };
    }
  }

  if (!resolvedMembership) {
    if (profileSuspended) {
      return {
        authState: "suspended",
        isSuspended: true,
        isAccessUnavailable: false,
        inconsistentReason: null,
        membership: null,
        workspaceId: null,
      };
    }
    return {
      authState: "active_no_workspace",
      isSuspended: false,
      isAccessUnavailable: false,
      inconsistentReason: null,
      membership: null,
      workspaceId: null,
    };
  }

  if (input.workspaceError) {
    return {
      authState: "service_unavailable",
      isSuspended: profileSuspended,
      isAccessUnavailable: true,
      inconsistentReason: null,
      membership: resolvedMembership,
      workspaceId: resolvedMembership.workspace_id,
    };
  }

  if (!input.workspace) {
    return {
      authState: "inconsistent_state",
      isSuspended: profileSuspended,
      isAccessUnavailable: false,
      inconsistentReason: "WORKSPACE_MISSING",
      membership: resolvedMembership,
      workspaceId: resolvedMembership.workspace_id,
    };
  }

  if (profileSuspended) {
    return {
      authState: "suspended",
      isSuspended: true,
      isAccessUnavailable: false,
      inconsistentReason: null,
      membership: resolvedMembership,
      workspaceId: input.workspace.id,
    };
  }

  if (!["active", "past_due"].includes(input.workspace.status)) {
    return {
      authState: "workspace_unavailable",
      isSuspended: true,
      isAccessUnavailable: false,
      inconsistentReason: null,
      membership: resolvedMembership,
      workspaceId: input.workspace.id,
    };
  }

  return {
    authState: "active_with_workspace",
    isSuspended: false,
    isAccessUnavailable: false,
    inconsistentReason: null,
    membership: resolvedMembership,
    workspaceId: input.workspace.id,
  };
}
