import type { WorkspaceMemberRole } from "../creator-auth-state";

export const INSTADM_PERMISSIONS = [
  "workspace.read",
  "workspace.update",
  "workspace.delete",
  "workspace.transfer_ownership",
  "members.read",
  "members.invite",
  "members.revoke_invite",
  "members.manage_roles",
  "members.manage_owners",
  "channels.read",
  "channels.manage",
  "automations.read",
  "automations.write",
  "inbox.read",
  "inbox.reply",
  "contacts.read",
  "analytics.read",
  "activity.read",
  "audit.read",
  "buffer.manage",
  "billing.read",
] as const;

export type InstadmPermission = (typeof INSTADM_PERMISSIONS)[number];

/**
 * Authoritative workspace role permission matrix reconciling Conversa's
 * Owner / Admin / Member hierarchy with Biolio's database roles (`owner`,
 * `admin`, `editor`). Existing `editor` accounts intentionally map to Member
 * capability without silently gaining admin or billing rights.
 */
export const INSTADM_PERMISSION_MATRIX: Record<
  WorkspaceMemberRole,
  ReadonlySet<InstadmPermission>
> = {
  owner: new Set<InstadmPermission>(INSTADM_PERMISSIONS),
  admin: new Set<InstadmPermission>([
    "workspace.read",
    "workspace.update",
    "members.read",
    "members.invite",
    "members.revoke_invite",
    "members.manage_roles",
    "channels.read",
    "channels.manage",
    "automations.read",
    "automations.write",
    "inbox.read",
    "inbox.reply",
    "contacts.read",
    "analytics.read",
    "activity.read",
    "audit.read",
    "buffer.manage",
    "billing.read",
  ]),
  editor: new Set<InstadmPermission>([
    "workspace.read",
    "members.read",
    "channels.read",
    "automations.read",
    "inbox.read",
    "inbox.reply",
    "contacts.read",
    "analytics.read",
    "activity.read",
  ]),
};

export function normalizeInstadmRoleInput(
  rawRole: unknown
): WorkspaceMemberRole | null {
  if (typeof rawRole !== "string") return null;
  const cleaned = rawRole.trim().toLowerCase();
  if (cleaned === "owner") return "owner";
  if (cleaned === "admin") return "admin";
  if (cleaned === "member" || cleaned === "editor") return "editor";
  return null;
}

export function normalizeInvitableRoleInput(
  rawRole: unknown
): "admin" | "editor" | null {
  const normalized = normalizeInstadmRoleInput(rawRole);
  if (normalized === "admin" || normalized === "editor") {
    return normalized;
  }
  return null;
}

export function getInstadmRoleDisplayName(
  role: WorkspaceMemberRole
): "Owner" | "Admin" | "Member" {
  if (role === "owner") return "Owner";
  if (role === "admin") return "Admin";
  return "Member";
}

export function listInstadmPermissions(
  role: WorkspaceMemberRole
): InstadmPermission[] {
  return [...(INSTADM_PERMISSION_MATRIX[role] ?? [])];
}

export function hasInstadmPermission(
  role: WorkspaceMemberRole | null | undefined,
  permission: InstadmPermission
): boolean {
  if (
    !role ||
    !Object.prototype.hasOwnProperty.call(INSTADM_PERMISSION_MATRIX, role)
  ) {
    return false;
  }
  return INSTADM_PERMISSION_MATRIX[role].has(permission);
}

export function canManageMemberAssignment(params: {
  actorRole: WorkspaceMemberRole;
  targetCurrentRole: WorkspaceMemberRole;
  targetNextRole?: WorkspaceMemberRole;
  isSelf?: boolean;
}): { allowed: boolean; code?: string; reason?: string } {
  const { actorRole, targetCurrentRole, targetNextRole, isSelf } = params;

  if (isSelf && targetNextRole === undefined) {
    return { allowed: true };
  }

  if (actorRole === "editor") {
    return {
      allowed: false,
      code: "FORBIDDEN",
      reason: "Members cannot manage team roles or membership.",
    };
  }

  if (
    actorRole === "admin" &&
    (targetCurrentRole === "owner" || targetNextRole === "owner")
  ) {
    return {
      allowed: false,
      code: "FORBIDDEN",
      reason: "Only workspace owners can manage owner assignments.",
    };
  }

  return { allowed: true };
}

export type InstadmOperatingMode = "DISABLED" | "SANDBOX" | "LIVE";

export interface InstadmFlagsSnapshot {
  instadmGlobalKillswitch: boolean;
  automationDispatchKillswitch: boolean;
  instagramWebhooksKillswitch: boolean;
  instadmSandboxEnabled: boolean;
  instagramAutomationEnabled: boolean;
}

export interface InstadmWorkspacePolicySubject {
  id: string;
  status: string;
  workspaceKind: string;
  intendedModules: string[];
  instadmPaused: boolean;
  instadmPausedReason?: string | null;
  igState: string;
  role: WorkspaceMemberRole;
  hasBioProfile: boolean;
}

export interface EvaluateInstadmAccessInput {
  nodeEnv?: string;
  configuredEnvMode?: string;
  automationPaused: boolean;
  emailConfirmed: boolean;
  userActive: boolean;
  isAdminIdentity: boolean;
  mfaRequired: boolean;
  flagsLoaded: boolean;
  flags: InstadmFlagsSnapshot;
  workspace: InstadmWorkspacePolicySubject | null;
  invalidWorkspaceSelection?: boolean;
  workspaceSelectionRequired?: boolean;
  requiredPermission?: InstadmPermission;
}

export interface EvaluatedInstadmAccess {
  allowed: boolean;
  mode: InstadmOperatingMode;
  configuredMode: InstadmOperatingMode;
  killswitchActive: boolean;
  sandboxEnabled: boolean;
  liveEnabled: boolean;
  denialCode: string | null;
  denialStatus: number | null;
  denialReason: string | null;
  permissions: InstadmPermission[];
}

function parseConfiguredEnvMode(
  rawMode: string | undefined,
  nodeEnv: string | undefined
): { valid: boolean; mode: InstadmOperatingMode } {
  const normalized = (rawMode || "").trim().toLowerCase();
  if (!normalized) {
    // Production fails closed to DISABLED unless explicitly configured;
    // local dev/test permits sandbox candidate when DB flags allow it.
    return {
      valid: true,
      mode: nodeEnv === "production" ? "DISABLED" : "SANDBOX",
    };
  }
  if (normalized === "disabled") return { valid: true, mode: "DISABLED" };
  if (normalized === "sandbox") return { valid: true, mode: "SANDBOX" };
  if (normalized === "live") return { valid: true, mode: "LIVE" };
  return { valid: false, mode: "DISABLED" };
}

export function evaluateInstadmAccess(
  input: EvaluateInstadmAccessInput
): EvaluatedInstadmAccess {
  const envParsed = parseConfiguredEnvMode(input.configuredEnvMode, input.nodeEnv);
  const killswitchActive = Boolean(
    input.flagsLoaded &&
      (input.flags.instadmGlobalKillswitch || input.flags.automationDispatchKillswitch)
  );

  const deny = (
    code: string,
    status: number,
    reason: string,
    mode: InstadmOperatingMode = "DISABLED"
  ): EvaluatedInstadmAccess => ({
    allowed: false,
    mode,
    configuredMode: envParsed.mode,
    killswitchActive,
    sandboxEnabled: false,
    liveEnabled: false,
    denialCode: code,
    denialStatus: status,
    denialReason: reason,
    permissions: [],
  });

  if (!input.emailConfirmed) {
    return deny(
      "EMAIL_UNVERIFIED",
      403,
      "Confirm your account email before accessing InstaDM."
    );
  }
  if (input.isAdminIdentity) {
    return deny(
      "ADMIN_IDENTITY_CANNOT_BE_CREATOR",
      403,
      "Platform administrator accounts cannot access creator workspaces."
    );
  }
  if (!input.userActive) {
    return deny(
      "ACCOUNT_SUSPENDED",
      403,
      "Your creator account is suspended or closed."
    );
  }
  if (input.mfaRequired) {
    return deny(
      "MFA_REQUIRED",
      403,
      "Complete two-factor authenticator verification before continuing."
    );
  }
  if (!input.flagsLoaded || !envParsed.valid) {
    return deny(
      "CONFIGURATION_UNAVAILABLE",
      503,
      "InstaDM operating mode configuration could not be verified."
    );
  }
  if (killswitchActive) {
    return deny(
      "KILLSWITCH_ACTIVE",
      503,
      "InstaDM operations are temporarily disabled by a platform safety kill switch."
    );
  }
  if (envParsed.mode === "DISABLED") {
    return deny(
      "INSTADM_DISABLED",
      403,
      "Biolio InstaDM is disabled in this environment."
    );
  }

  const effectiveMode: InstadmOperatingMode = envParsed.mode;

  if (effectiveMode === "LIVE") {
    if (
      input.automationPaused ||
      !input.flags.instagramAutomationEnabled ||
      input.flags.instagramWebhooksKillswitch
    ) {
      return deny(
        "LIVE_MODE_LOCKED",
        403,
        "Live Instagram provider mode remains disabled until official Meta readiness and launch unlock."
      );
    }
  }

  if (effectiveMode === "SANDBOX" && !input.flags.instadmSandboxEnabled) {
    return deny(
      "SANDBOX_DISABLED",
      403,
      "InstaDM sandbox mode is currently disabled by platform configuration."
    );
  }

  if (input.invalidWorkspaceSelection) {
    return deny(
      "WORKSPACE_ACCESS_DENIED",
      403,
      "Your selected workspace is no longer accessible. Select an authorized workspace.",
      effectiveMode
    );
  }
  if (input.workspaceSelectionRequired || !input.workspace) {
    return deny(
      "WORKSPACE_SELECTION_REQUIRED",
      409,
      "Select an active workspace to open Biolio InstaDM.",
      effectiveMode
    );
  }

  if (!["active", "past_due"].includes(input.workspace.status)) {
    return deny(
      "WORKSPACE_SUSPENDED",
      403,
      "This workspace is currently suspended or closed.",
      effectiveMode
    );
  }

  if (input.workspace.instadmPaused) {
    return deny(
      "WORKSPACE_INSTADM_PAUSED",
      403,
      input.workspace.instadmPausedReason ||
        "InstaDM operations are paused for this workspace."
    );
  }

  if (effectiveMode === "LIVE" && input.workspace.igState === "locked") {
    return deny(
      "MODULE_LOCKED",
      403,
      "Live Instagram automation is locked for this workspace."
    );
  }

  if (
    input.requiredPermission &&
    !hasInstadmPermission(input.workspace.role, input.requiredPermission)
  ) {
    return deny(
      "FORBIDDEN",
      403,
      `Missing workspace permission: ${input.requiredPermission}.`,
      effectiveMode
    );
  }

  const allPermissions = INSTADM_PERMISSIONS.filter((perm) =>
    hasInstadmPermission(input.workspace!.role, perm)
  );

  return {
    allowed: true,
    mode: effectiveMode,
    configuredMode: envParsed.mode,
    killswitchActive: false,
    sandboxEnabled: effectiveMode === "SANDBOX",
    liveEnabled: effectiveMode === "LIVE",
    denialCode: null,
    denialStatus: null,
    denialReason: null,
    permissions: allPermissions,
  };
}
