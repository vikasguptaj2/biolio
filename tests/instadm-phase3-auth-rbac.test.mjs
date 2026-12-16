import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canManageMemberAssignment,
  evaluateInstadmAccess,
  getInstadmRoleDisplayName,
  hasInstadmPermission,
  INSTADM_PERMISSION_MATRIX,
  listInstadmPermissions,
  normalizeInstadmRoleInput,
  normalizeInvitableRoleInput,
} from "../lib/instadm/policy-core.ts";
import { classifyCreatorAuthState } from "../lib/creator-auth-state.ts";
import {
  creatorDestinationCore as creatorDestination,
  sanitizeNextPath,
} from "../lib/creator-next-path.ts";
import {
  generateCreatorRecoveryCodesWithSecret,
  hashCreatorRecoveryCodeWithSecret,
  normalizeRecoveryCode,
} from "../lib/instadm/recovery-codes.ts";
import {
  buildWorkspaceInvitationEmail,
  sendTransactionalMail,
} from "../lib/instadm/invitation-email.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readRel = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("Phase 3 RBAC: role normalization, invitable roles, and strict permission boundaries", () => {
  assert.equal(normalizeInstadmRoleInput("Owner"), "owner");
  assert.equal(normalizeInstadmRoleInput("admin"), "admin");
  assert.equal(normalizeInstadmRoleInput("member"), "editor");
  assert.equal(normalizeInstadmRoleInput("editor"), "editor");
  assert.equal(normalizeInstadmRoleInput("super_admin"), null);

  assert.equal(normalizeInvitableRoleInput("owner"), null);
  assert.equal(normalizeInvitableRoleInput("admin"), "admin");
  assert.equal(normalizeInvitableRoleInput("member"), "editor");
  assert.equal(normalizeInvitableRoleInput("editor"), "editor");

  assert.equal(getInstadmRoleDisplayName("owner"), "Owner");
  assert.equal(getInstadmRoleDisplayName("admin"), "Admin");
  assert.equal(getInstadmRoleDisplayName("editor"), "Member");

  // Owner > Admin > Member monotonicity and strict restrictions on Member (editor)
  assert.equal(hasInstadmPermission("owner", "workspace.delete"), true);
  assert.equal(hasInstadmPermission("owner", "workspace.transfer_ownership"), true);
  assert.equal(hasInstadmPermission("admin", "workspace.delete"), false);
  assert.equal(hasInstadmPermission("admin", "workspace.transfer_ownership"), false);
  assert.equal(hasInstadmPermission("admin", "members.invite"), true);

  for (const deniedForMember of [
    "workspace.update",
    "workspace.delete",
    "workspace.transfer_ownership",
    "members.invite",
    "members.revoke_invite",
    "members.manage_roles",
    "members.manage_owners",
    "channels.manage",
    "automations.write",
    "audit.read",
    "buffer.manage",
    "billing.read",
  ]) {
    assert.equal(
      hasInstadmPermission("editor", deniedForMember),
      false,
      `Member (editor) must NOT hold ${deniedForMember}`
    );
  }
  assert.equal(hasInstadmPermission("editor", "workspace.read"), true);
  assert.equal(hasInstadmPermission("editor", "members.read"), true);
  assert.equal(hasInstadmPermission("editor", "automations.read"), true);
  assert.equal(listInstadmPermissions("owner").length >= INSTADM_PERMISSION_MATRIX.admin.size, true);

  assert.equal(
    canManageMemberAssignment({ actorRole: "owner", targetCurrentRole: "admin", targetNextRole: "owner" }).allowed,
    true
  );
  assert.equal(
    canManageMemberAssignment({ actorRole: "admin", targetCurrentRole: "owner", targetNextRole: "admin" }).allowed,
    false
  );
  assert.equal(
    canManageMemberAssignment({ actorRole: "editor", targetCurrentRole: "editor", targetNextRole: "admin" }).allowed,
    false
  );
});

test("Phase 3 Access Policy: 9-factor gate, operating modes, and killswitch precedence", () => {
  const baseWorkspace = {
    id: "ws-1",
    status: "active",
    workspaceKind: "team",
    intendedModules: ["instagram_automation"],
    instadmPaused: false,
    igState: "locked",
    role: "owner",
    hasBioProfile: false,
  };
  const sandboxFlags = {
    instadmGlobalKillswitch: false,
    automationDispatchKillswitch: false,
    instagramWebhooksKillswitch: false,
    instadmSandboxEnabled: true,
    instagramAutomationEnabled: false,
  };
  const baseInput = {
    nodeEnv: "test",
    configuredEnvMode: "sandbox",
    automationPaused: true,
    emailConfirmed: true,
    userActive: true,
    isAdminIdentity: false,
    mfaRequired: false,
    flagsLoaded: true,
    flags: sandboxFlags,
    workspace: baseWorkspace,
  };

  // Sandbox mode allowed when sandbox feature flag enabled
  const okSandbox = evaluateInstadmAccess({
    ...baseInput,
    requiredPermission: "automations.write",
  });
  assert.equal(okSandbox.allowed, true);
  assert.equal(okSandbox.mode, "SANDBOX");

  // Unconfigured INSTADM_MODE in production fails closed to DISABLED
  const prodDefaultDisabled = evaluateInstadmAccess({
    ...baseInput,
    configuredEnvMode: undefined,
    nodeEnv: "production",
  });
  assert.equal(prodDefaultDisabled.allowed, false);
  assert.equal(prodDefaultDisabled.mode, "DISABLED");
  assert.equal(prodDefaultDisabled.denialCode, "INSTADM_DISABLED");

  // MFA challenge required blocks access with 403 MFA_REQUIRED
  const mfaBlocked = evaluateInstadmAccess({
    ...baseInput,
    mfaRequired: true,
  });
  assert.equal(mfaBlocked.allowed, false);
  assert.equal(mfaBlocked.denialCode, "MFA_REQUIRED");
  assert.equal(mfaBlocked.denialStatus, 403);

  // Global kill switch overrides SANDBOX and blocks operations cleanly
  const killed = evaluateInstadmAccess({
    ...baseInput,
    flags: { ...sandboxFlags, instadmGlobalKillswitch: true },
  });
  assert.equal(killed.allowed, false);
  assert.equal(killed.mode, "DISABLED");
  assert.equal(killed.denialCode, "KILLSWITCH_ACTIVE");

  // LIVE mode remains locked while CREATOR_PILOT.automationPaused = true
  const liveLocked = evaluateInstadmAccess({
    ...baseInput,
    flags: { ...sandboxFlags, instagramAutomationEnabled: true },
    configuredEnvMode: "live",
    nodeEnv: "production",
  });
  assert.equal(liveLocked.allowed, false);
  assert.equal(liveLocked.mode, "DISABLED");
  assert.equal(liveLocked.denialCode, "LIVE_MODE_LOCKED");

  // Workspace per-tenant InstaDM pause isolates workspace even in sandbox
  const paused = evaluateInstadmAccess({
    ...baseInput,
    workspace: { ...baseWorkspace, instadmPaused: true },
  });
  assert.equal(paused.allowed, false);
  assert.equal(paused.denialCode, "WORKSPACE_INSTADM_PAUSED");

  // Member denied admin/owner permissions even in active SANDBOX
  const memberDenied = evaluateInstadmAccess({
    ...baseInput,
    workspace: { ...baseWorkspace, role: "editor" },
    requiredPermission: "members.invite",
  });
  assert.equal(memberDenied.allowed, false);
  assert.equal(memberDenied.denialStatus, 403);
  assert.equal(memberDenied.denialCode, "FORBIDDEN");
});

test("Phase 3 Auth state: multi-workspace disambiguation without breaking WORKSPACE_AMBIGUOUS legacy check", () => {
  const legacyAmbiguous = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [
      { workspace_id: "w-1", role: "owner", status: "active" },
      { workspace_id: "w-2", role: "editor", status: "active" },
    ],
  });
  assert.equal(legacyAmbiguous.authState, "inconsistent_state");
  assert.equal(legacyAmbiguous.inconsistentReason, "WORKSPACE_AMBIGUOUS");

  const disambiguated = classifyCreatorAuthState({
    hasUser: true,
    emailConfirmed: true,
    profile: { id: "u-1", account_status: "active" },
    activeMemberships: [
      { workspace_id: "w-bio", role: "owner", status: "active" },
      { workspace_id: "w-team", role: "editor", status: "active" },
    ],
    primaryBioWorkspaceId: "w-bio",
    selectedWorkspaceId: "w-team",
    workspace: { id: "w-team", status: "active" },
  });
  assert.equal(disambiguated.authState, "active_with_workspace");
  assert.equal(disambiguated.workspaceId, "w-team");
  assert.equal(disambiguated.membership?.workspace_id, "w-team");

  assert.equal(sanitizeNextPath("//evil.com/phish"), "/dashboard");
  assert.equal(sanitizeNextPath("/invite/abc_1234567890123456"), "/invite/abc_1234567890123456");
  assert.equal(creatorDestination("/invite/abc_1234567890123456", false), "/invite/abc_1234567890123456");
  assert.equal(creatorDestination("/auth/mfa?next=/dashboard", false), "/auth/mfa?next=/dashboard");
  assert.equal(creatorDestination("/dashboard", false), "/onboarding");
});

test("Phase 3 MFA recovery codes and honest transactional mailer semantics", async () => {
  assert.equal(normalizeRecoveryCode(" AbCd-12345 "), "abcd12345");
  const { codes, hashes } = generateCreatorRecoveryCodesWithSecret(
    "user-uuid-1",
    "test-hmac-secret-at-least-32-characters-long"
  );
  assert.equal(codes.length, 8);
  assert.equal(hashes.length, 8);
  assert.equal(new Set(codes).size, 8);
  assert.equal(new Set(hashes).size, 8);
  assert.equal(hashes[0].length, 64);

  const sameHash = hashCreatorRecoveryCodeWithSecret(
    "user-uuid-1",
    codes[0].toUpperCase(),
    "test-hmac-secret-at-least-32-characters-long"
  );
  assert.equal(sameHash, hashes[0]);

  const otherUserHash = hashCreatorRecoveryCodeWithSecret(
    "user-uuid-2",
    codes[0],
    "test-hmac-secret-at-least-32-characters-long"
  );
  assert.notEqual(otherUserHash, hashes[0]);

  const emailPayload = buildWorkspaceInvitationEmail({
    inviterName: "Alice",
    workspaceName: "Studio North",
    roleLabel: "Admin",
    acceptUrl: "http://localhost:3000/invite/sampletoken1234567890",
  });
  assert.match(emailPayload.subject, /Studio North/);
  assert.match(emailPayload.text, /Admin/);

  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.EMAIL_FROM;
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  try {
    const mailResult = await sendTransactionalMail({
      to: "invitee@example.com",
      ...emailPayload,
    });
    assert.equal(mailResult.delivered, false);
    assert.equal(mailResult.reason, "mail_provider_not_configured");
  } finally {
    if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
    if (prevFrom !== undefined) process.env.EMAIL_FROM = prevFrom;
  }
});

test("Phase 3 source security invariants: multi-workspace deletion, MFA dashboard enforcement, admin separation", () => {
  const deleteSrc = readRel("app/api/account/delete/route.ts");
  assert.match(deleteSrc, /mfaRequired/);
  assert.match(deleteSrc, /checkAccountClosureSafety/);
  assert.match(deleteSrc, /cleanupSecondaryWorkspaces/);
  assert.match(deleteSrc, /findInstagramConnectionIds/);

  const dashLayoutSrc = readRel("app/dashboard/layout.tsx");
  assert.match(dashLayoutSrc, /if\s*\(\s*mfaRequired\s*\)\s*redirect\(["']\/auth\/mfa["']\)/);

  const sidebarSrc = readRel("components/dashboard/creator-sidebar.tsx");
  assert.doesNotMatch(sidebarSrc, /\/admin/);
});
