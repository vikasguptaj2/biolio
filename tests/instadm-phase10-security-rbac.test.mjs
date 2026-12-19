import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateDisabledModeBypass } from "../lib/instadm/policy-core.ts";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function baseBypassInput(overrides = {}) {
  return {
    allowInDisabledMode: true,
    killswitchActive: false,
    denialCode: "INSTADM_DISABLED",
    denialStatus: 403,
    denialReason: "Disabled",
    emailConfirmed: true,
    mfaRequired: false,
    accountStatus: "active",
    invalidWorkspaceSelection: false,
    workspaceSelectionRequired: false,
    workspace: {
      status: "active",
      instadmPaused: false,
      role: "owner",
    },
    requiredPermission: "members.invite",
    ...overrides,
  };
}

test("Phase 10.3 disabled-mode bypass allows strictly authorized owner/admin on active workspace", () => {
  for (const modeCode of ["INSTADM_DISABLED", "SANDBOX_DISABLED", "LIVE_MODE_LOCKED"]) {
    assert.deepEqual(
      evaluateDisabledModeBypass(baseBypassInput({ denialCode: modeCode })),
      { allowed: true }
    );
  }
  assert.deepEqual(
    evaluateDisabledModeBypass(
      baseBypassInput({
        workspace: { status: "past_due", instadmPaused: false, role: "admin" },
        requiredPermission: "members.invite",
      })
    ),
    { allowed: true }
  );
  assert.deepEqual(
    evaluateDisabledModeBypass(
      baseBypassInput({
        workspace: { status: "active", instadmPaused: false, role: "editor" },
        requiredPermission: "workspace.read",
      })
    ),
    { allowed: true }
  );
});

test("Phase 10.3 disabled-mode bypass NEVER bypasses RBAC, workspace status, pause, MFA, killswitch, or bad config", () => {
  // Editor attempting elevated team/workspace permissions in DISABLED mode -> 403 FORBIDDEN
  for (const perm of [
    "members.invite",
    "members.revoke_invite",
    "members.manage_roles",
    "workspace.update",
    "workspace.delete",
    "workspace.transfer_ownership",
    "audit.read",
  ]) {
    const res = evaluateDisabledModeBypass(
      baseBypassInput({
        workspace: { status: "active", instadmPaused: false, role: "editor" },
        requiredPermission: perm,
      })
    );
    assert.equal(res.allowed, false, `editor must not bypass ${perm}`);
    if (!res.allowed) {
      assert.equal(res.status, 403);
      assert.equal(res.code, "FORBIDDEN");
    }
  }

  // Admin cannot delete workspace or transfer ownership in DISABLED mode
  for (const perm of ["workspace.delete", "workspace.transfer_ownership"]) {
    const res = evaluateDisabledModeBypass(
      baseBypassInput({
        workspace: { status: "active", instadmPaused: false, role: "admin" },
        requiredPermission: perm,
      })
    );
    assert.equal(res.allowed, false);
    if (!res.allowed) assert.equal(res.code, "FORBIDDEN");
  }

  // Suspended / closed workspace -> 403 WORKSPACE_SUSPENDED
  for (const status of ["suspended", "closed_anonymized"]) {
    const res = evaluateDisabledModeBypass(
      baseBypassInput({
        workspace: { status, instadmPaused: false, role: "owner" },
      })
    );
    assert.equal(res.allowed, false);
    if (!res.allowed) assert.equal(res.code, "WORKSPACE_SUSPENDED");
  }

  // Workspace InstaDM pause -> 403 WORKSPACE_INSTADM_PAUSED
  const paused = evaluateDisabledModeBypass(
    baseBypassInput({
      workspace: { status: "active", instadmPaused: true, role: "owner" },
    })
  );
  assert.equal(paused.allowed, false);
  if (!paused.allowed) assert.equal(paused.code, "WORKSPACE_INSTADM_PAUSED");

  // Killswitch, bad config, prod sandbox block, MFA, unverified email, invalid selection
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ killswitchActive: true })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ denialCode: "CONFIGURATION_UNAVAILABLE" })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ denialCode: "SANDBOX_FORBIDDEN_IN_PRODUCTION" })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ denialCode: "ADMIN_IDENTITY_CANNOT_BE_CREATOR" })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ mfaRequired: true })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ emailConfirmed: false })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ accountStatus: "suspended" })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ invalidWorkspaceSelection: true })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ workspaceSelectionRequired: true })).allowed,
    false
  );
  assert.equal(
    evaluateDisabledModeBypass(baseBypassInput({ allowInDisabledMode: false })).allowed,
    false
  );

  // Guard checks that access.ts delegates strictly to evaluateDisabledModeBypass
  const accessSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/access.ts"),
    "utf8"
  );
  assert.match(accessSrc, /evaluateDisabledModeBypass\(/);
  assert.equal(accessSrc.includes("const canBypassDisabledMode"), false);
});
