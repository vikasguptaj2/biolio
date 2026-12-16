"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Settings,
  Save,
  CheckCircle2,
  ShieldCheck,
  KeyRound,
  Download,
  LogOut,
  Trash2,
  AlertCircle,
  Loader2,
  Mail,
} from "lucide-react";
import { validatePasswordPolicy } from "@/lib/password-policy";
import { createClient } from "@/lib/supabase/client";
import { PasswordField } from "@/components/auth/password-field";
import { PasswordRequirements } from "@/components/auth/password-requirements";
import { CreatorMfaPanel } from "@/components/creator/mfa-settings-panel";
import { saveWorkspaceSettings } from "./save";

interface WorkspaceSettingsFormProps {
  workspaceId?: string;
  name: string;
  role: string;
  handle: string | null;
  editable: boolean;
  accountEmail?: string;
  memberRole?: string;
  hasPasswordLogin?: boolean;
  hasGoogleLogin?: boolean;
  emailUpdated?: boolean;
  mfaEnabled?: boolean;
  mfaEnabledAt?: string | null;
  mfaRemainingRecoveryCodes?: number;
  mfaJustReset?: boolean;
}

export function WorkspaceSettingsForm({
  workspaceId,
  name,
  role,
  handle,
  editable,
  accountEmail = "",
  memberRole = "owner",
  hasPasswordLogin = true,
  hasGoogleLogin = false,
  emailUpdated = false,
  mfaEnabled = false,
  mfaEnabledAt = null,
  mfaRemainingRecoveryCodes = 0,
  mfaJustReset = false,
}: WorkspaceSettingsFormProps) {
  // Workspace metadata state
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [workspaceName, setWorkspaceName] = useState(name);
  const [creatorRole, setCreatorRole] = useState(role);

  // Authenticated password change state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(true);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);
  const [pwWarning, setPwWarning] = useState<string | null>(null);

  // OAuth-only password setup email state
  const [setupSending, setSetupSending] = useState(false);
  const [setupStatus, setSetupStatus] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Session revocation state
  const [sessionBusy, setSessionBusy] = useState<"others" | "global" | null>(null);
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);
  const [sessionErr, setSessionErr] = useState<string | null>(null);

  // Data export state
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [exportErr, setExportErr] = useState<string | null>(null);

  // Account closure state
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [confirmSlug, setConfirmSlug] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editable || saving) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const result = await saveWorkspaceSettings(workspaceName, creatorRole, workspaceId);
      setFailed(!result.ok);
      setStatusMsg(result.message);
    } catch {
      setFailed(true);
      setStatusMsg("Workspace settings could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pwSaving) return;
    setPwError(null);
    setPwSuccess(null);
    setPwWarning(null);

    if (!currentPassword) {
      setPwError("Enter your current password to verify your identity.");
      return;
    }

    const policy = validatePasswordPolicy(newPassword, {
      email: accountEmail,
      currentPassword,
    });
    if (!policy.valid) {
      setPwError(policy.message || "Choose a stronger password.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError("New passwords do not match.");
      return;
    }

    setPwSaving(true);
    try {
      const res = await fetch("/api/auth/password/change", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
          revokeOtherSessions,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPwError(data?.error?.message || "Password could not be updated.");
      } else {
        setPwSuccess(data?.message || "Password updated.");
        setPwWarning(typeof data?.warning === "string" ? data.warning : null);
        setCurrentPassword("");
        setNewPassword("");
        setConfirmPassword("");
      }
    } catch {
      setPwError("Failed to contact password security service. Please try again.");
    } finally {
      setPwSaving(false);
    }
  };

  const handleSendPasswordSetupEmail = async () => {
    if (!accountEmail || setupSending) return;
    setSetupSending(true);
    setSetupError(null);
    setSetupStatus(null);
    try {
      const supabase = createClient();
      const { error } = await supabase.auth.resetPasswordForEmail(accountEmail, {
        redirectTo: `${window.location.origin}/auth/callback?next=/auth/reset-password`,
      });
      if (error) {
        setSetupError("Unable to send password setup email right now. Try again shortly.");
      } else {
        setSetupStatus(
          `Password setup link sent to ${accountEmail}. Open that link in this browser to add a password.`
        );
      }
    } catch {
      setSetupError("Failed to request password setup email.");
    } finally {
      setSetupSending(false);
    }
  };

  const handleRevokeSessions = async (scope: "others" | "global") => {
    if (sessionBusy) return;
    setSessionBusy(scope);
    setSessionMsg(null);
    setSessionErr(null);
    try {
      const res = await fetch("/api/auth/sessions/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSessionErr(data?.error?.message || "Sessions could not be updated.");
      } else if (scope === "global") {
        window.location.replace("/signin");
        return;
      } else {
        setSessionMsg(data?.message || "All other sessions have been signed out.");
      }
    } catch {
      setSessionErr("Could not reach session management endpoint.");
    } finally {
      setSessionBusy(null);
    }
  };

  const handleExportData = async () => {
    if (!editable || exporting) return;
    setExporting(true);
    setExportMsg(null);
    setExportErr(null);
    try {
      const res = await fetch("/api/account/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(workspaceId ? { workspaceId } : {}),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setExportErr(body?.error?.message || "Data export could not be generated.");
        setExporting(false);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `biolio-data-export-${handle || "workspace"}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setExportMsg("Your portable Biolio archive has been downloaded.");
    } catch {
      setExportErr("Could not download data export right now. Please retry.");
    } finally {
      setExporting(false);
    }
  };

  const handleAccountDeletion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editable || deleting) return;
    setDeleting(true);
    setDeleteErr(null);
    try {
      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmSlug: confirmSlug.trim().toLowerCase(),
          ...(workspaceId ? { workspaceId } : {}),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setDeleteErr(data?.error?.message || "Could not complete account closure.");
        setDeleting(false);
        return;
      }
      window.location.replace("/signin?account=closed");
    } catch {
      setDeleteErr("Network interruption during closure. Submit again to safely resume.");
      setDeleting(false);
    }
  };

  const signInMethodsLabel = [
    hasGoogleLogin ? "Google" : null,
    hasPasswordLogin ? "Email & Password" : null,
  ]
    .filter(Boolean)
    .join(" · ") || "Email & Password";

  return (
    <div className="p-6 lg:p-10 max-w-4xl mx-auto space-y-8">
      <div>
        <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3 py-1 text-xs font-bold text-[#c45a3a] mb-2 shadow-xs">
          <Settings className="h-3.5 w-3.5 text-[#f36b3f]" aria-hidden="true" />
          WORKSPACE &amp; ACCOUNT
        </div>
        <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[#211b29]">
          Settings &amp; Identity
        </h1>
        <p className="text-xs text-[#7c727e]">
          Manage workspace identity, password security, active sessions, and DPDP privacy controls.
        </p>
      </div>

      {emailUpdated && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-[#badbcc] bg-[#e4f1eb] px-4 py-3 text-xs font-medium text-[#277a67]">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Your confirmed account email change has been applied.</span>
        </div>
      )}

      {/* 1. Workspace Configuration */}
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 sm:p-8 shadow-xs">
        <div className="mb-5">
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">Workspace details</h2>
          <p className="text-xs text-[#7c727e]">Display details for your creator workspace and portfolio role.</p>
        </div>

        {statusMsg && (
          <div role="status" className={failed ? "mb-6 rounded-lg bg-red-50 p-3 text-sm text-red-800" : "mb-6 flex items-center gap-2 rounded-lg bg-[#e4f1eb] p-3 text-sm text-[#277a67]"}>
            {!failed && <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
            <span>{statusMsg}</span>
          </div>
        )}

        {!editable && <p className="mb-4 text-sm text-[#6b606e]">Only workspace owners can update workspace profile settings.</p>}
        <form onSubmit={handleSave} className="space-y-5 max-w-lg">
          <div>
            <label htmlFor="workspace-display-name" className="block text-xs font-bold text-[#211b29] mb-1.5">
              Workspace Display Name
            </label>
            <input
              id="workspace-display-name"
              name="workspaceName"
              type="text"
              required disabled={!editable} maxLength={100}
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
              className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
            />
          </div>

          <div>
            <span className="block text-xs font-bold text-[#211b29] mb-1.5">
              Portfolio handle
            </span>
            <div className="flex items-center rounded-lg border border-[#e5dcd1] bg-[#eae2dc] px-3.5 py-2.5 text-xs text-[#7c727e]">
              <span className="font-semibold text-[#a99ca7] mr-1">/</span>
              <span className="font-mono font-bold text-[#211b29]">{handle || "Unavailable"}</span>
            </div>
            <p className="mt-1 text-[11px] text-[#7c727e]">
              Publish your portfolio from the website studio to share this address.
            </p>
          </div>

          <div>
            <label htmlFor="workspace-creator-role" className="block text-xs font-bold text-[#211b29] mb-1.5">
              Creator Persona
            </label>
            <select
              id="workspace-creator-role"
              name="creatorRole"
              disabled={!editable}
              value={creatorRole}
              onChange={(e) => setCreatorRole(e.target.value)}
              className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
            >
              <option value="Creator / Influencer">Creator / Influencer</option>
              <option value="Fashion / Model / Stylist">Fashion / Model / Stylist</option>
              <option value="Photographer / Artist">Photographer / Artist</option>
              <option value="Writer / Journalist">Writer / Journalist</option>
              <option value="Culinary / Hospitality">Culinary / Hospitality</option>
              <option value="Brand / E-commerce">Brand / E-commerce</option>
              <option value="Agency / Management">Agency / Management</option>
            </select>
          </div>

          <div className="pt-4 border-t border-[#eee6dc]">
            <button
              type="submit"
              disabled={saving || !editable}
              className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#ee7048] disabled:opacity-50 transition-all cursor-pointer"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </section>

      {/* 2. Account Identity, Password & Sessions */}
      <section id="password-security" className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 sm:p-8 shadow-xs space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#eee6dc] pb-5">
          <div>
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">Account security &amp; sessions</h2>
            <p className="text-xs text-[#7c727e]">Verified identity, password management, and device sign-out controls.</p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#e4f1eb] px-3 py-1 text-[11px] font-bold text-[#277a67]">
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Verified account
          </span>
        </div>

        <dl className="grid gap-4 sm:grid-cols-3 text-xs">
          <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3.5">
            <dt className="font-semibold text-[#7c727e] mb-1">Account email</dt>
            <dd className="truncate font-bold text-[#211b29]">{accountEmail || "Unavailable"}</dd>
          </div>
          <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3.5">
            <dt className="font-semibold text-[#7c727e] mb-1">Sign-in methods</dt>
            <dd className="font-bold text-[#211b29]">{signInMethodsLabel}</dd>
          </div>
          <div className="rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-3.5">
            <dt className="font-semibold text-[#7c727e] mb-1">Workspace role</dt>
            <dd className="font-bold capitalize text-[#211b29]">{memberRole}</dd>
          </div>
        </dl>

        {/* Password Change or Verified Password Setup */}
        <div className="border-t border-[#eee6dc] pt-6">
          <div className="mb-4 flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#f36b3f]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[#211b29]">
              {hasPasswordLogin ? "Change password" : "Add an email password"}
            </h3>
          </div>

          {hasPasswordLogin ? (
            <form onSubmit={handlePasswordChange} className="space-y-4 max-w-lg">
              {pwError && (
                <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fce8df] p-3 text-xs text-[#842029] flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{pwError}</span>
                </div>
              )}
              {pwSuccess && (
                <div role="status" className="rounded-lg border border-[#badbcc] bg-[#e4f1eb] p-3 text-xs text-[#277a67] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{pwSuccess}</span>
                </div>
              )}
              {pwWarning && (
                <div role="alert" className="rounded-lg border border-[#ffecb5] bg-[#fff3cd] p-3 text-xs text-[#664d03] flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{pwWarning}</span>
                </div>
              )}

              <PasswordField
                id="settings-current-password"
                name="currentPassword"
                label="Current password"
                value={currentPassword}
                onChange={setCurrentPassword}
                autoComplete="current-password"
                disabled={pwSaving}
              />

              <div>
                <PasswordField
                  id="settings-new-password"
                  name="newPassword"
                  label="New password"
                  value={newPassword}
                  onChange={setNewPassword}
                  autoComplete="new-password"
                  minLength={8}
                  describedBy="settings-password-rules"
                  disabled={pwSaving}
                />
                <PasswordRequirements id="settings-password-rules" password={newPassword} email={accountEmail} />
              </div>

              <PasswordField
                id="settings-confirm-password"
                name="confirmPassword"
                label="Confirm new password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
                minLength={8}
                disabled={pwSaving}
              />

              <label htmlFor="settings-revoke-others" className="inline-flex items-center gap-2 text-xs text-[#4b4351] cursor-pointer">
                <input
                  id="settings-revoke-others"
                  type="checkbox"
                  checked={revokeOtherSessions}
                  onChange={(e) => setRevokeOtherSessions(e.target.checked)}
                  className="size-4 accent-[#f36b3f]"
                />
                Sign out all other devices after changing password
              </label>

              <div>
                <button
                  type="submit"
                  disabled={pwSaving}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 transition-all cursor-pointer"
                >
                  {pwSaving ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>Updating password...</span>
                    </>
                  ) : (
                    <span>Update password</span>
                  )}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3 max-w-lg">
              <p className="text-xs text-[#6b606e] leading-relaxed">
                This account currently signs in using Google only. To also allow email &amp; password sign-in, we will send a verification link to <strong className="text-[#211b29]">{accountEmail}</strong> before you choose a password.
              </p>
              {setupError && (
                <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fce8df] p-3 text-xs text-[#842029]">
                  {setupError}
                </div>
              )}
              {setupStatus && (
                <div role="status" className="rounded-lg border border-[#badbcc] bg-[#e4f1eb] p-3 text-xs text-[#277a67]">
                  {setupStatus}
                </div>
              )}
              <button
                type="button"
                onClick={handleSendPasswordSetupEmail}
                disabled={setupSending || !accountEmail}
                className="inline-flex items-center gap-2 rounded-lg border border-[#d8cec2] bg-[#f4efe7] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#eae2dc] disabled:opacity-50 cursor-pointer"
              >
                <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                {setupSending ? "Sending verification link..." : "Send password setup link"}
              </button>
            </div>
          )}
        </div>

        <CreatorMfaPanel
          initialEnabled={mfaEnabled}
          initialEnabledAt={mfaEnabledAt}
          initialRemainingRecoveryCodes={mfaRemainingRecoveryCodes}
          hasPasswordLogin={hasPasswordLogin}
          mfaJustReset={mfaJustReset}
        />

        {/* Active Sessions */}
        <div className="border-t border-[#eee6dc] pt-6 space-y-3">
          <h3 className="text-sm font-bold text-[#211b29]">Active browser sessions</h3>
          <p className="text-xs text-[#6b606e]">
            Sign out other devices while keeping this session open, or end every active session immediately.
          </p>
          {sessionErr && (
            <div role="alert" className="rounded-lg bg-[#fce8df] p-3 text-xs text-[#842029]">
              {sessionErr}
            </div>
          )}
          {sessionMsg && (
            <div role="status" className="rounded-lg bg-[#e4f1eb] p-3 text-xs text-[#277a67]">
              {sessionMsg}
            </div>
          )}
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => handleRevokeSessions("others")}
              disabled={sessionBusy !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-[#d8cec2] bg-[#f4efe7] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#eae2dc] disabled:opacity-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              {sessionBusy === "others" ? "Signing out others..." : "Sign out other devices"}
            </button>
            <button
              type="button"
              onClick={() => handleRevokeSessions("global")}
              disabled={sessionBusy !== null}
              className="inline-flex items-center gap-2 rounded-lg border border-[#d8cec2] bg-white px-4 py-2 text-xs font-bold text-[#842029] hover:bg-[#fce8df] disabled:opacity-50 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              {sessionBusy === "global" ? "Signing out everywhere..." : "Sign out everywhere"}
            </button>
          </div>
        </div>
      </section>

      {/* 3. DPDP Data Portability & Account Closure */}
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 sm:p-8 shadow-xs space-y-6">
        <div>
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">Privacy, data export &amp; closure</h2>
          <p className="text-xs text-[#7c727e]">Download a portable archive of your data or permanently close your workspace.</p>
        </div>

        {!editable ? (
          <p className="text-xs text-[#6b606e]">Data exports and account closure are restricted to the workspace owner.</p>
        ) : (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-4">
              <div>
                <h3 className="text-xs font-bold text-[#211b29]">Export your Biolio data</h3>
                <p className="mt-1 text-[11px] text-[#6b606e]">
                  Generates a JSON archive covering your creator profile, portfolio links, gallery items, stories, inquiries, and billing history without internal credentials.
                </p>
              </div>
              <button
                type="button"
                onClick={handleExportData}
                disabled={exporting}
                className="shrink-0 inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                {exporting ? "Preparing archive..." : "Download JSON export"}
              </button>
            </div>
            {(memberRole === "owner" || memberRole === "admin") && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-[#eee6dc] bg-[#fffdf8] p-4">
                <div>
                  <h3 className="text-xs font-bold text-[#211b29]">Payment history &amp; prior receipts</h3>
                  <p className="mt-1 text-[11px] text-[#6b606e]">
                    Commercial plan purchases are paused during the free portfolio pilot. Review any historical payments or refunds for your workspace.
                  </p>
                </div>
                <Link
                  href="/dashboard/billing"
                  className="shrink-0 inline-flex items-center justify-center rounded-lg border border-[#d8cec2] bg-[#f4efe7] px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#eae2dc]"
                >
                  View payment history
                </Link>
              </div>
            )}
            {exportErr && (
              <div role="alert" className="rounded-lg bg-[#fce8df] p-3 text-xs text-[#842029]">
                {exportErr}
              </div>
            )}
            {exportMsg && (
              <div role="status" className="rounded-lg bg-[#e4f1eb] p-3 text-xs text-[#277a67]">
                {exportMsg}
              </div>
            )}

            <div className="rounded-xl border border-[#f5c2c7] bg-[#fff9f7] p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold text-[#842029]">Close &amp; anonymize account</h3>
                  <p className="mt-1 text-[11px] text-[#6b606e] leading-relaxed">
                    Immediately unpublishes your active portfolio, revokes stored integration tokens, closes your workspace, and disables login credentials while retaining required statutory financial/audit records and archived media/snapshot history where applicable.
                  </p>
                </div>
                {!deleteOpen && (
                  <button
                    type="button"
                    onClick={() => { setDeleteOpen(true); setDeleteErr(null); }}
                    className="shrink-0 inline-flex items-center gap-2 rounded-lg border border-[#f5c2c7] bg-white px-4 py-2 text-xs font-bold text-[#842029] hover:bg-[#fce8df] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Request account closure
                  </button>
                )}
              </div>

              {deleteOpen && (
                <form onSubmit={handleAccountDeletion} className="space-y-3 border-t border-[#f5c2c7]/60 pt-4 max-w-md">
                  {deleteErr && (
                    <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fce8df] p-3 text-xs text-[#842029] flex items-start gap-2">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                      <span>{deleteErr}</span>
                    </div>
                  )}
                  <div>
                    <label htmlFor="delete-confirm-handle" className="block text-xs font-bold text-[#211b29] mb-1.5">
                      Type <span className="font-mono text-[#842029]">{handle}</span> to confirm permanent closure
                    </label>
                    <input
                      id="delete-confirm-handle"
                      name="confirmSlug"
                      type="text"
                      required
                      autoComplete="off"
                      placeholder={handle || "your-handle"}
                      value={confirmSlug}
                      onChange={(e) => setConfirmSlug(e.target.value)}
                      disabled={deleting}
                      className="w-full rounded-lg border border-[#e5dcd1] bg-white px-3.5 py-2 text-xs font-mono text-[#211b29] focus:border-[#842029] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={deleting || confirmSlug.trim().toLowerCase() !== (handle || "").toLowerCase()}
                      className="inline-flex items-center gap-2 rounded-lg bg-[#842029] px-4 py-2 text-xs font-bold text-white hover:bg-[#691820] disabled:opacity-50 cursor-pointer"
                    >
                      {deleting ? "Closing workspace..." : "Permanently close & anonymize"}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setDeleteOpen(false); setConfirmSlug(""); setDeleteErr(null); }}
                      disabled={deleting}
                      className="text-xs font-bold text-[#7c727e] hover:text-[#211b29] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
