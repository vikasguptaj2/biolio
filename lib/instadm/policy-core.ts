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
  liveAutomationEnabled?: boolean;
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

export type InstadmProviderModeStrict = "sandbox" | "live";

export function parseStrictProviderMode(
  rawMode: unknown
): InstadmProviderModeStrict | null {
  if (rawMode === "sandbox") return "sandbox";
  if (rawMode === "live") return "live";
  return null;
}

export function operatingModeToProviderModeStrict(
  mode: InstadmOperatingMode
): InstadmProviderModeStrict {
  if (mode === "SANDBOX") return "sandbox";
  if (mode === "LIVE") return "live";
  throw new Error(
    `InstaDM operating mode "${String(mode)}" does not map to an active provider mode.`
  );
}

export function parseConfiguredEnvMode(
  rawMode: string | undefined,
  nodeEnv: string | undefined
): { valid: boolean; configured: boolean; mode: InstadmOperatingMode } {
  const normalized = (rawMode || "").trim().toLowerCase();
  if (!normalized) {
    // Production fails closed to DISABLED unless explicitly configured;
    // local dev/test permits sandbox candidate when DB flags allow it.
    return {
      valid: true,
      configured: false,
      mode: nodeEnv === "production" ? "DISABLED" : "SANDBOX",
    };
  }
  if (normalized === "disabled") return { valid: true, configured: true, mode: "DISABLED" };
  if (normalized === "sandbox") return { valid: true, configured: true, mode: "SANDBOX" };
  if (normalized === "live") return { valid: true, configured: true, mode: "LIVE" };
  return { valid: false, configured: true, mode: "DISABLED" };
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
      input.liveAutomationEnabled !== true ||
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

  if (effectiveMode === "SANDBOX") {
    if (input.nodeEnv === "production") {
      return deny(
        "SANDBOX_FORBIDDEN_IN_PRODUCTION",
        403,
        "Sandbox Instagram provider mode cannot run in production."
      );
    }
    if (!input.flags.instadmSandboxEnabled) {
      return deny(
        "SANDBOX_DISABLED",
        403,
        "InstaDM sandbox mode is currently disabled by platform configuration."
      );
    }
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

export interface DisabledModeBypassInput {
  allowInDisabledMode: boolean;
  killswitchActive: boolean;
  denialCode: string | null;
  denialStatus: number | null;
  denialReason: string | null;
  emailConfirmed: boolean;
  mfaRequired: boolean;
  accountStatus: string | null;
  invalidWorkspaceSelection: boolean;
  workspaceSelectionRequired: boolean;
  workspace: {
    status: string;
    instadmPaused: boolean;
    role: WorkspaceMemberRole;
  } | null;
  requiredPermission?: InstadmPermission;
}

export type DisabledModeBypassDecision =
  | { allowed: true }
  | { allowed: false; status: number; code: string; reason: string };

/**
 * Enforces non-mode identity, workspace-status, pause, and RBAC checks whenever
 * a route opts into `allowInDisabledMode`. Operating-mode locks must NEVER
 * bypass authorization or workspace lifecycle boundaries.
 */
export function evaluateDisabledModeBypass(
  input: DisabledModeBypassInput
): DisabledModeBypassDecision {
  const fallback: DisabledModeBypassDecision = {
    allowed: false,
    status: input.denialStatus ?? 403,
    code: input.denialCode ?? "FORBIDDEN",
    reason: input.denialReason ?? "InstaDM access denied.",
  };

  if (!input.allowInDisabledMode || input.killswitchActive) {
    return fallback;
  }

  const isModeLockOnly =
    input.denialCode === "INSTADM_DISABLED" ||
    input.denialCode === "SANDBOX_DISABLED" ||
    input.denialCode === "LIVE_MODE_LOCKED";
  if (!isModeLockOnly) {
    return fallback;
  }

  if (!input.emailConfirmed) {
    return {
      allowed: false,
      status: 403,
      code: "EMAIL_UNVERIFIED",
      reason: "Confirm your account email before accessing InstaDM.",
    };
  }
  if (input.accountStatus !== "active") {
    return {
      allowed: false,
      status: 403,
      code: "ACCOUNT_SUSPENDED",
      reason: "Your creator account is suspended or closed.",
    };
  }
  if (input.mfaRequired) {
    return {
      allowed: false,
      status: 403,
      code: "MFA_REQUIRED",
      reason: "Complete two-factor authenticator verification before continuing.",
    };
  }
  if (input.invalidWorkspaceSelection) {
    return {
      allowed: false,
      status: 403,
      code: "WORKSPACE_ACCESS_DENIED",
      reason: "Your selected workspace is no longer accessible. Select an authorized workspace.",
    };
  }
  if (input.workspaceSelectionRequired || !input.workspace) {
    return {
      allowed: false,
      status: 409,
      code: "WORKSPACE_SELECTION_REQUIRED",
      reason: "Select an active workspace before performing this operation.",
    };
  }
  if (!["active", "past_due"].includes(input.workspace.status)) {
    return {
      allowed: false,
      status: 403,
      code: "WORKSPACE_SUSPENDED",
      reason: "This workspace is currently suspended or closed.",
    };
  }
  if (input.workspace.instadmPaused) {
    return {
      allowed: false,
      status: 403,
      code: "WORKSPACE_INSTADM_PAUSED",
      reason: "InstaDM operations are paused for this workspace.",
    };
  }
  if (
    input.requiredPermission &&
    !hasInstadmPermission(input.workspace.role, input.requiredPermission)
  ) {
    return {
      allowed: false,
      status: 403,
      code: "FORBIDDEN",
      reason: `Missing workspace permission: ${input.requiredPermission}.`,
    };
  }

  return { allowed: true };
}

export interface WebhookIngestionFlagsSnapshot extends InstadmFlagsSnapshot {
  instagramWebhookIngestionEnabled: boolean;
}

export interface WebhookIngressPolicyInput {
  flagsLoaded: boolean;
  flags: WebhookIngestionFlagsSnapshot;
  nodeEnv: string;
  automationPaused: boolean;
  instadmModeRaw: string;
  liveAutomationEnabled: boolean;
}

export type WebhookIngressPolicyDecision =
  | {
      allowed: true;
      mode: "live";
      status: "enabled";
      reason: null;
    }
  | {
      allowed: false;
      status: "paused_by_killswitch" | "paused_live_ingestion" | "flags_unavailable";
      reason: string;
    };

export type OutboundDispatchPolicyDecision =
  | {
      allowed: true;
      mode: "sandbox" | "live";
      reason: null;
    }
  | {
      allowed: false;
      code:
        | "FEATURE_PAUSED"
        | "KILLSWITCH_ACTIVE"
        | "AUTOMATION_DISABLED"
        | "LIVE_MODE_LOCKED";
      reason: string;
    };

/**
 * Evaluates Control 2 (Live Meta Webhook Ingestion via POST /api/webhooks/instagram)
 * cleanly apart from Control 1 (Meta GET verification) and Control 5 (live outbound
 * reply dispatch). Returns fail-closed pause statuses while keeping webhook HTTP
 * responses fast (HTTP 200 acknowledgement when verified and intentionally paused).
 */
export function evaluateLiveWebhookIngestionPolicy(
  input: WebhookIngressPolicyInput
): WebhookIngressPolicyDecision {
  if (!input.flagsLoaded) {
    return {
      allowed: false,
      status: "flags_unavailable",
      reason: "Feature flags could not be loaded safely; webhook ingestion paused fail-closed.",
    };
  }

  if (
    input.flags.instadmGlobalKillswitch ||
    input.flags.instagramWebhooksKillswitch
  ) {
    return {
      allowed: false,
      status: "paused_by_killswitch",
      reason: "Instagram webhook ingestion is paused by platform killswitch.",
    };
  }

  const parsedMode = parseConfiguredEnvMode(input.instadmModeRaw, input.nodeEnv);
  if (!parsedMode.valid) {
    return {
      allowed: false,
      status: "paused_live_ingestion",
      reason: "Invalid InstaDM operating mode configuration; live ingestion blocked fail-closed.",
    };
  }

  if (parsedMode.mode !== "LIVE") {
    return {
      allowed: false,
      status: "paused_live_ingestion",
      reason:
        parsedMode.mode === "SANDBOX"
          ? "Sandbox operating mode blocks live webhook ingestion."
          : "Biolio InstaDM operating mode is disabled.",
    };
  }

  if (input.automationPaused || !input.flags.instagramWebhookIngestionEnabled) {
    return {
      allowed: false,
      status: "paused_live_ingestion",
      reason:
        "Live webhook ingestion is currently paused while Biolio Bio V1.0 pilot guardrails remain active.",
    };
  }

  return {
    allowed: true,
    mode: "live",
    status: "enabled",
    reason: null,
  };
}

/**
 * Evaluates Control 3 (Sandbox Simulated Ingestion via creator workspace API).
 */
export function evaluateSandboxWebhookIngestionPolicy(input: {
  flagsLoaded: boolean;
  flags: InstadmFlagsSnapshot;
  nodeEnv?: string;
  instadmModeRaw?: string;
}): { allowed: boolean; code: string | null; reason: string | null } {
  if (!input.flagsLoaded) {
    return {
      allowed: false,
      code: "AUTHORIZATION_UNAVAILABLE",
      reason: "Feature flags could not be loaded safely.",
    };
  }
  if (input.flags.instadmGlobalKillswitch) {
    return {
      allowed: false,
      code: "KILLSWITCH_ACTIVE",
      reason: "Biolio InstaDM is paused globally by administrator killswitch.",
    };
  }
  if (input.nodeEnv === "production") {
    return {
      allowed: false,
      code: "SANDBOX_FORBIDDEN_IN_PRODUCTION",
      reason: "Sandbox ingestion cannot run in production.",
    };
  }
  if (input.instadmModeRaw !== undefined) {
    const parsedMode = parseConfiguredEnvMode(input.instadmModeRaw, input.nodeEnv);
    if (!parsedMode.valid || parsedMode.mode !== "SANDBOX") {
      return {
        allowed: false,
        code: "MODE_MISMATCH",
        reason: "Sandbox ingestion requires explicit sandbox operating mode.",
      };
    }
  }
  if (!input.flags.instadmSandboxEnabled) {
    return {
      allowed: false,
      code: "SANDBOX_DISABLED",
      reason: "Sandbox mode is currently disabled by platform configuration.",
    };
  }
  return { allowed: true, code: null, reason: null };
}

/**
 * Evaluates Control 5 (Live/Sandbox Outbound Automation Dispatch).
 * Live dispatch stays unconditionally locked while `automationPaused`,
 * `!liveAutomationEnabled`, `!feature.instagram_automation_enabled`, invalid mode,
 * or killswitch holds.
 */
export function evaluateOutboundDispatchPolicy(
  input: Omit<WebhookIngressPolicyInput, "flags"> & {
    flags: InstadmFlagsSnapshot;
    targetMode: "live" | "sandbox";
  }
): OutboundDispatchPolicyDecision {
  if (
    !input.flagsLoaded ||
    input.flags.instadmGlobalKillswitch ||
    input.flags.automationDispatchKillswitch
  ) {
    return {
      allowed: false,
      code: "KILLSWITCH_ACTIVE",
      reason: "Outbound automation dispatch is paused by platform killswitch.",
    };
  }

  const parsedMode = parseConfiguredEnvMode(input.instadmModeRaw, input.nodeEnv);
  if (!parsedMode.valid) {
    return {
      allowed: false,
      code: input.targetMode === "live" ? "LIVE_MODE_LOCKED" : "AUTOMATION_DISABLED",
      reason: "Invalid InstaDM operating mode configuration; outbound dispatch blocked fail-closed.",
    };
  }

  if (input.targetMode === "live") {
    if (input.automationPaused) {
      return {
        allowed: false,
        code: "FEATURE_PAUSED",
        reason: "Live Instagram automation remains paused in Biolio Bio V1.0.",
      };
    }
    if (
      parsedMode.mode !== "LIVE" ||
      !input.liveAutomationEnabled ||
      !input.flags.instagramAutomationEnabled ||
      input.flags.instagramWebhooksKillswitch
    ) {
      return {
        allowed: false,
        code: "LIVE_MODE_LOCKED",
        reason: "Live outbound Instagram automation is disabled until launch authorization.",
      };
    }
    return { allowed: true, mode: "live", reason: null };
  }

  if (input.nodeEnv === "production") {
    return {
      allowed: false,
      code: "AUTOMATION_DISABLED",
      reason: "Sandbox outbound dispatch cannot run in production.",
    };
  }

  if (parsedMode.mode !== "SANDBOX") {
    return {
      allowed: false,
      code: "AUTOMATION_DISABLED",
      reason: "Sandbox outbound dispatch requires sandbox operating mode.",
    };
  }

  if (!input.flags.instadmSandboxEnabled) {
    return {
      allowed: false,
      code: "AUTOMATION_DISABLED",
      reason: "Sandbox automation is disabled by platform configuration.",
    };
  }
  return { allowed: true, mode: "sandbox", reason: null };
}
