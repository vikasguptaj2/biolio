import "server-only";
import { cache } from "react";
import { CREATOR_PILOT } from "@/lib/creator-pilot";
import type { WorkspaceMemberRole } from "@/lib/creator-auth-state";
import {
  evaluateDisabledModeBypass,
  evaluateInstadmAccess,
  type EvaluatedInstadmAccess,
  type InstadmFlagsSnapshot,
  type InstadmOperatingMode,
  type InstadmWorkspacePolicySubject,
} from "@/lib/instadm/access-policy";
import {
  getInstadmRoleDisplayName,
  listInstadmPermissions,
  type InstadmPermission,
} from "@/lib/instadm/rbac";
import {
  getCachedCreatorSessionContext,
  RouteAccessError,
  type AuthorizedWorkspaceEntry,
  type CreatorMfaState,
  type CreatorSessionContext,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

const INSTADM_FLAG_KEYS = [
  "killswitch.instadm_global",
  "killswitch.automation_dispatch",
  "killswitch.instagram_webhooks",
  "feature.instadm_sandbox_enabled",
  "feature.instagram_automation_enabled",
] as const;

export interface InstadmWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  workspaceKind: string;
  status: string;
  role: WorkspaceMemberRole;
  displayRole: "Owner" | "Admin" | "Member";
  permissions: InstadmPermission[];
  intendedModules: string[];
  hasBioProfile: boolean;
  bioHandle: string | null;
  instadmPaused: boolean;
  instadmPausedReason: string | null;
  igState: string;
  isPrimaryBio: boolean;
}

export interface InstadmAccessSnapshot {
  authenticated: boolean;
  emailConfirmed: boolean;
  userId: string | null;
  userEmail: string | null;
  userName: string | null;
  accountStatus: string | null;
  mfaState: CreatorMfaState;
  mfaRequired: boolean;
  hasPasswordLogin: boolean;
  hasGoogleLogin: boolean;
  mode: InstadmOperatingMode;
  configuredMode: InstadmOperatingMode;
  allowed: boolean;
  denialCode: string | null;
  denialStatus: number | null;
  denialReason: string | null;
  killswitchActive: boolean;
  sandboxEnabled: boolean;
  liveEnabled: boolean;
  bioProduct: {
    hasBioWorkspace: boolean;
    workspaceId: string | null;
    handle: string | null;
    bioEnabled: boolean;
  };
  activeWorkspace: InstadmWorkspaceSummary | null;
  workspaces: InstadmWorkspaceSummary[];
  invalidWorkspaceSelection: boolean;
  workspaceSelectionRequired: boolean;
  sessionId: string | null;
  sessionBindingHash: string | null;
}

export interface InstadmAuthorizedContext {
  userId: string;
  userEmail: string;
  userName: string | null;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
  workspaceKind: string;
  role: WorkspaceMemberRole;
  displayRole: "Owner" | "Admin" | "Member";
  mode: InstadmOperatingMode;
  permissions: InstadmPermission[];
  mfaState: CreatorMfaState;
  sessionId?: string | null;
  sessionBindingHash?: string | null;
}

export function throwInstadmRpcError(
  rpcData: unknown,
  fallbackMessage: string
): never {
  if (rpcData && typeof rpcData === "object" && !Array.isArray(rpcData)) {
    const raw = rpcData as Record<string, unknown>;
    const status = typeof raw.status === "number" ? raw.status : 400;
    const code = typeof raw.code === "string" ? raw.code : "OPERATION_REJECTED";
    const message =
      typeof raw.message === "string" ? raw.message : fallbackMessage;
    throw new RouteAccessError(status, code, message);
  }
  throw new RouteAccessError(500, "INTERNAL_ERROR", fallbackMessage);
}

function toWorkspaceSummary(
  entry: AuthorizedWorkspaceEntry,
  primaryBioWsId: string | null | undefined
): InstadmWorkspaceSummary {
  const igState = entry.entitlements.igState || "locked";
  return {
    id: entry.workspace.id,
    name: entry.workspace.name,
    slug: entry.workspace.slug,
    workspaceKind: entry.workspace.workspace_kind || "personal",
    status: entry.workspace.status,
    role: entry.membership.role,
    displayRole: getInstadmRoleDisplayName(entry.membership.role),
    permissions: listInstadmPermissions(entry.membership.role),
    intendedModules: entry.workspace.intended_modules || ["bio"],
    hasBioProfile: entry.hasBioProfile,
    bioHandle: entry.bioHandle,
    instadmPaused: Boolean(entry.workspace.instadm_paused),
    instadmPausedReason: entry.workspace.instadm_paused_reason ?? null,
    igState,
    isPrimaryBio: Boolean(
      primaryBioWsId && entry.workspace.id === primaryBioWsId
    ),
  };
}

async function loadInstadmFlagsUncached(): Promise<{
  loaded: boolean;
  flags: InstadmFlagsSnapshot;
}> {
  const emptyFlags: InstadmFlagsSnapshot = {
    instadmGlobalKillswitch: false,
    automationDispatchKillswitch: false,
    instagramWebhooksKillswitch: false,
    instadmSandboxEnabled: false,
    instagramAutomationEnabled: false,
  };

  try {
    const adminDb = createAdminClient();
    const { data, error } = await adminDb
      .from("feature_flags")
      .select("key, is_enabled")
      .in("key", [...INSTADM_FLAG_KEYS]);
    if (error || !Array.isArray(data)) {
      return { loaded: false, flags: emptyFlags };
    }

    const byKey = new Map<string, boolean>();
    for (const row of data) {
      byKey.set(row.key, Boolean(row.is_enabled));
    }
    if (INSTADM_FLAG_KEYS.some((key) => !byKey.has(key))) {
      return { loaded: false, flags: emptyFlags };
    }

    return {
      loaded: true,
      flags: {
        instadmGlobalKillswitch: byKey.get("killswitch.instadm_global") === true,
        automationDispatchKillswitch:
          byKey.get("killswitch.automation_dispatch") === true,
        instagramWebhooksKillswitch:
          byKey.get("killswitch.instagram_webhooks") === true,
        instadmSandboxEnabled:
          byKey.get("feature.instadm_sandbox_enabled") === true,
        instagramAutomationEnabled:
          byKey.get("feature.instagram_automation_enabled") === true,
      },
    };
  } catch {
    return { loaded: false, flags: emptyFlags };
  }
}

const getCachedInstadmFlags = cache(loadInstadmFlagsUncached);

async function resolveInstadmAccessSnapshotUncached(options?: {
  workspaceId?: string;
  requiredPermission?: InstadmPermission;
  sessionContext?: CreatorSessionContext;
}): Promise<InstadmAccessSnapshot> {
  const ctx = options?.sessionContext ?? (await getCachedCreatorSessionContext());
  const { loaded: flagsLoaded, flags } = await getCachedInstadmFlags();

  if (ctx.authState === "service_unavailable") {
    throw new RouteAccessError(
      503,
      "AUTHORIZATION_UNAVAILABLE",
      "Creator session or database configuration could not be verified."
    );
  }
  if (ctx.authState === "anonymous" || !ctx.user) {
    throw new RouteAccessError(
      401,
      "UNAUTHENTICATED",
      "Creator session required. Please sign in."
    );
  }

  const primaryBioId = ctx.profile?.primary_bio_workspace_id ?? ctx.bioWorkspace?.id ?? null;
  const workspaces = ctx.authorizedWorkspaces.map((entry) =>
    toWorkspaceSummary(entry, primaryBioId)
  );
  const bioSummary = ctx.bioWorkspace
    ? workspaces.find((w) => w.id === ctx.bioWorkspace!.id) ?? null
    : null;

  let targetEntry: AuthorizedWorkspaceEntry | null = null;
  let explicitNotMember = false;
  let selectionRequired = false;
  let invalidSelection = false;

  if (options?.workspaceId) {
    targetEntry =
      ctx.authorizedWorkspaces.find(
        (entry) => entry.workspace.id === options.workspaceId
      ) ?? null;
    if (!targetEntry) {
      explicitNotMember = true;
    }
  } else {
    invalidSelection = ctx.invalidWorkspaceSelection;
    selectionRequired = ctx.workspaceSelectionRequired;
    if (!invalidSelection && ctx.instadmWorkspace) {
      targetEntry =
        ctx.authorizedWorkspaces.find(
          (entry) => entry.workspace.id === ctx.instadmWorkspace!.id
        ) ?? null;
    }
  }

  const targetSubject: InstadmWorkspacePolicySubject | null = targetEntry
    ? {
        id: targetEntry.workspace.id,
        status: targetEntry.workspace.status,
        workspaceKind: targetEntry.workspace.workspace_kind || "personal",
        intendedModules: targetEntry.workspace.intended_modules || ["bio"],
        instadmPaused: Boolean(targetEntry.workspace.instadm_paused),
        instadmPausedReason: targetEntry.workspace.instadm_paused_reason ?? null,
        igState: targetEntry.entitlements.igState || "locked",
        role: targetEntry.membership.role,
        hasBioProfile: targetEntry.hasBioProfile,
      }
    : null;

  const isAdminIdentity =
    ctx.authState === "inconsistent_state" &&
    ctx.inconsistentReason === "ADMIN_IDENTITY_CANNOT_BE_CREATOR";
  const userActive =
    ctx.profile?.account_status === "active" &&
    ctx.authState !== "suspended" &&
    ctx.authState !== "inconsistent_state";

  const evaluated: EvaluatedInstadmAccess = explicitNotMember
    ? {
        allowed: false,
        mode: "DISABLED",
        configuredMode: "DISABLED",
        killswitchActive: flags.instadmGlobalKillswitch || flags.automationDispatchKillswitch,
        sandboxEnabled: false,
        liveEnabled: false,
        denialCode: "WORKSPACE_NOT_FOUND",
        denialStatus: 404,
        denialReason: "Workspace not found or access denied.",
        permissions: [],
      }
    : evaluateInstadmAccess({
        nodeEnv: process.env.NODE_ENV,
        configuredEnvMode: process.env.INSTADM_MODE,
        automationPaused: CREATOR_PILOT.automationPaused,
        liveAutomationEnabled:
          (process.env.LIVE_AUTOMATION_ENABLED || "").trim().toLowerCase() === "true",
        emailConfirmed: Boolean(ctx.user.email_confirmed_at),
        userActive,
        isAdminIdentity,
        mfaRequired: ctx.mfaRequired,
        flagsLoaded,
        flags,
        workspace: targetSubject,
        invalidWorkspaceSelection: invalidSelection,
        workspaceSelectionRequired: selectionRequired,
        requiredPermission: options?.requiredPermission,
      });

  const providers = (ctx.user.identities || []).map((id) => id.provider);
  const activeSummary = targetEntry
    ? toWorkspaceSummary(targetEntry, primaryBioId)
    : null;

  return {
    authenticated: true,
    emailConfirmed: Boolean(ctx.user.email_confirmed_at),
    userId: ctx.user.id,
    userEmail: ctx.user.email || ctx.profile?.email || null,
    userName: ctx.profile?.full_name || null,
    accountStatus: ctx.profile?.account_status ?? null,
    mfaState: ctx.mfaState,
    mfaRequired: ctx.mfaRequired,
    hasPasswordLogin: providers.includes("email"),
    hasGoogleLogin: providers.includes("google"),
    mode: evaluated.mode,
    configuredMode: evaluated.configuredMode,
    allowed: evaluated.allowed,
    denialCode: evaluated.denialCode,
    denialStatus: evaluated.denialStatus,
    denialReason: evaluated.denialReason,
    killswitchActive: evaluated.killswitchActive,
    sandboxEnabled: evaluated.sandboxEnabled,
    liveEnabled: evaluated.liveEnabled,
    bioProduct: {
      hasBioWorkspace: Boolean(bioSummary),
      workspaceId: bioSummary?.id ?? null,
      handle: bioSummary?.bioHandle ?? null,
      bioEnabled: Boolean(
        bioSummary &&
          ["active", "past_due"].includes(bioSummary.status) &&
          userActive &&
          !ctx.mfaRequired
      ),
    },
    activeWorkspace: activeSummary,
    workspaces,
    invalidWorkspaceSelection: invalidSelection,
    workspaceSelectionRequired: selectionRequired,
    sessionId: ctx.sessionId,
    sessionBindingHash: ctx.sessionBindingHash,
  };
}

const getCachedDefaultInstadmAccessSnapshot = cache(async () =>
  resolveInstadmAccessSnapshotUncached()
);

export async function resolveInstadmAccessSnapshot(options?: {
  workspaceId?: string;
  requiredPermission?: InstadmPermission;
  sessionContext?: CreatorSessionContext;
}): Promise<InstadmAccessSnapshot> {
  if (
    !options ||
    (options.workspaceId === undefined &&
      options.requiredPermission === undefined &&
      options.sessionContext === undefined)
  ) {
    return getCachedDefaultInstadmAccessSnapshot();
  }
  return resolveInstadmAccessSnapshotUncached(options);
}

/**
 * Enforces full 9-factor InstaDM authorization (session, email verification,
 * MFA AAL, active user, active membership, permission matrix, workspace status,
 * operating mode, global kill switch, and workspace operational pause).
 */
export async function requireInstadmWorkspaceAccess(options?: {
  workspaceId?: string;
  permission?: InstadmPermission;
  allowInDisabledMode?: boolean;
}): Promise<InstadmAuthorizedContext> {
  const snapshot = await resolveInstadmAccessSnapshot({
    workspaceId: options?.workspaceId,
    requiredPermission: options?.permission,
  });

  if (!snapshot.allowed) {
    // Global/platform killswitch, invalid config, lifecycle status, and RBAC must NEVER be bypassed.
    const bypassDecision = evaluateDisabledModeBypass({
      allowInDisabledMode: Boolean(options?.allowInDisabledMode),
      killswitchActive: snapshot.killswitchActive,
      denialCode: snapshot.denialCode,
      denialStatus: snapshot.denialStatus,
      denialReason: snapshot.denialReason,
      emailConfirmed: snapshot.emailConfirmed,
      mfaRequired: snapshot.mfaRequired,
      accountStatus: snapshot.accountStatus,
      invalidWorkspaceSelection: snapshot.invalidWorkspaceSelection,
      workspaceSelectionRequired: snapshot.workspaceSelectionRequired,
      workspace: snapshot.activeWorkspace
        ? {
            status: snapshot.activeWorkspace.status,
            instadmPaused: snapshot.activeWorkspace.instadmPaused,
            role: snapshot.activeWorkspace.role,
          }
        : null,
      requiredPermission: options?.permission,
    });

    if (!bypassDecision.allowed) {
      throw new RouteAccessError(
        bypassDecision.status,
        bypassDecision.code,
        bypassDecision.reason
      );
    }
  }

  if (!snapshot.activeWorkspace || !snapshot.userId) {
    throw new RouteAccessError(
      409,
      "WORKSPACE_SELECTION_REQUIRED",
      "Select an active workspace before performing this operation."
    );
  }

  return {
    userId: snapshot.userId,
    userEmail: snapshot.userEmail || "",
    userName: snapshot.userName,
    workspaceId: snapshot.activeWorkspace.id,
    workspaceName: snapshot.activeWorkspace.name,
    workspaceSlug: snapshot.activeWorkspace.slug,
    workspaceKind: snapshot.activeWorkspace.workspaceKind,
    role: snapshot.activeWorkspace.role,
    displayRole: snapshot.activeWorkspace.displayRole,
    mode: snapshot.mode,
    permissions: snapshot.activeWorkspace.permissions,
    mfaState: snapshot.mfaState,
    sessionId: snapshot.sessionId,
    sessionBindingHash: snapshot.sessionBindingHash,
  };
}
