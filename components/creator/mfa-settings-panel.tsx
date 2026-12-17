"use client";

/* eslint-disable @next/next/no-img-element */
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";

interface CreatorMfaPanelProps {
  initialEnabled: boolean;
  initialEnabledAt: string | null;
  initialRemainingRecoveryCodes: number;
  hasPasswordLogin: boolean;
  mfaJustReset?: boolean;
}

export function CreatorMfaPanel({
  initialEnabled,
  initialEnabledAt,
  initialRemainingRecoveryCodes,
  hasPasswordLogin,
  mfaJustReset = false,
}: CreatorMfaPanelProps) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [enabledAt, setEnabledAt] = useState(initialEnabledAt);
  const [remainingCodes, setRemainingCodes] = useState(initialRemainingRecoveryCodes);

  // Enroll flow
  const [enrollOpen, setEnrollOpen] = useState(false);
  const [reauthPassword, setReauthPassword] = useState("");
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [enrollBusy, setEnrollBusy] = useState(false);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Recovery codes display (shown once on confirm or regenerate)
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [codesSavedAck, setCodesSavedAck] = useState(false);
  const [copiedCodes, setCopiedCodes] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Regenerate & Disable flow
  const [manageMode, setManageMode] = useState<"none" | "regenerate" | "disable">("none");
  const [managePassword, setManagePassword] = useState("");
  const [manageBusy, setManageBusy] = useState(false);

  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function handleStartEnroll(e: React.FormEvent) {
    e.preventDefault();
    if (enrollBusy) return;
    setEnrollBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch("/api/creator/security/mfa/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: hasPasswordLogin ? reauthPassword : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(json?.error?.message || "Could not start authenticator setup.");
        return;
      }
      setFactorId(json.factorId);
      setQrCode(json.totp?.qrCode || null);
      setSecret(json.totp?.secret || null);
      setReauthPassword("");
    } catch {
      setErr("Network error starting authenticator setup.");
    } finally {
      setEnrollBusy(false);
    }
  }

  async function handleConfirmEnroll(e: React.FormEvent) {
    e.preventDefault();
    if (!factorId || confirmBusy) return;
    setConfirmBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/creator/security/mfa/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          factorId,
          code: totpCode.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(json?.error?.message || "Invalid 6-digit authenticator code.");
        return;
      }
      setEnabled(true);
      setEnabledAt(new Date().toISOString());
      setFreshCodes(Array.isArray(json.recoveryCodes) ? json.recoveryCodes : []);
      setRemainingCodes(Array.isArray(json.recoveryCodes) ? json.recoveryCodes.length : 8);
      setCodesSavedAck(false);
      setEnrollOpen(false);
      setFactorId(null);
      setQrCode(null);
      setSecret(null);
      setTotpCode("");
      setMsg("Two-factor authentication is now enabled. Save your single-use backup recovery codes below.");
      router.refresh();
    } catch {
      setErr("Network error verifying authenticator code.");
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleRegenerateOrDisable(e: React.FormEvent) {
    e.preventDefault();
    if (manageMode === "none" || manageBusy) return;
    setManageBusy(true);
    setErr(null);
    setMsg(null);
    const endpoint =
      manageMode === "regenerate"
        ? "/api/creator/security/mfa/recovery-codes/regenerate"
        : "/api/creator/security/mfa/disable";
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword: hasPasswordLogin ? managePassword : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(json?.error?.message || "Security change failed.");
        return;
      }
      if (manageMode === "regenerate") {
        const codes = Array.isArray(json.recoveryCodes) ? json.recoveryCodes : [];
        setFreshCodes(codes);
        setRemainingCodes(codes.length);
        setCodesSavedAck(false);
        setMsg("Generated 8 fresh recovery codes. Earlier codes have been invalidated.");
      } else {
        setEnabled(false);
        setEnabledAt(null);
        setRemainingCodes(0);
        setFreshCodes(null);
        setMsg("Two-factor authentication has been disabled on your account.");
      }
      setManageMode("none");
      setManagePassword("");
      router.refresh();
    } catch {
      setErr("Network error applying security update.");
    } finally {
      setManageBusy(false);
    }
  }

  async function copyAllCodes() {
    if (!freshCodes?.length) return;
    try {
      await navigator.clipboard.writeText(freshCodes.join("\n"));
      setCopiedCodes(true);
      setTimeout(() => setCopiedCodes(false), 3000);
    } catch {
      setErr("Copy failed — download or copy manually.");
    }
  }

  function downloadCodesTxt() {
    if (!freshCodes?.length) return;
    const blob = new Blob(
      [
        "Biolio Two-Factor Authentication Backup Recovery Codes\n" +
          "Each code works once. Store in a password manager.\n\n" +
          freshCodes.join("\n") +
          "\n",
      ],
      { type: "text/plain;charset=utf-8" }
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `biolio-mfa-recovery-codes-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div id="two-factor-security" className="border-t border-[#eee6dc] pt-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#f36b3f]" aria-hidden="true" />
            <h3 className="text-sm font-bold text-[#211b29]">
              Two-factor authentication (TOTP)
            </h3>
          </div>
          <p className="mt-1 text-xs text-[#6b606e]">
            Protect your Biolio BioLink &amp; InstaDM workspaces with an authenticator app and single-use backup recovery codes.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold ${
            enabled
              ? "bg-[#e4f1eb] text-[#277a67]"
              : "bg-[#f4efe7] text-[#6b606e] border border-[#e5dcd1]"
          }`}
        >
          {enabled ? <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" /> : <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />}
          {enabled ? "Enabled (TOTP)" : "Not enabled"}
        </span>
      </div>

      {mfaJustReset && (
        <div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
          Your previous authenticator factor was reset via backup recovery code. Enroll a new authenticator app below to re-enable 2FA.
        </div>
      )}

      {err && (
        <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fce8df] p-3 text-xs text-[#842029] flex items-start gap-2">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{err}</span>
        </div>
      )}
      {msg && (
        <div role="status" className="rounded-lg border border-[#badbcc] bg-[#e4f1eb] p-3 text-xs text-[#277a67] flex items-start gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{msg}</span>
        </div>
      )}

      {freshCodes && freshCodes.length > 0 && (
        <div className="rounded-xl border border-[#badbcc] bg-[#f4fbf7] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-bold text-[#0f5132]">Save your single-use recovery codes now</p>
              <p className="text-[11px] text-[#277a67]">
                These {freshCodes.length} codes are shown only once. Use one if you ever lose access to your authenticator app.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void copyAllCodes()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#badbcc] bg-white px-3 py-1.5 text-[11px] font-bold text-[#0f5132] cursor-pointer"
              >
                {copiedCodes ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {copiedCodes ? "Copied" : "Copy codes"}
              </button>
              <button
                type="button"
                onClick={downloadCodesTxt}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#badbcc] bg-white px-3 py-1.5 text-[11px] font-bold text-[#0f5132] cursor-pointer"
              >
                <Download className="h-3 w-3" />
                Download .txt
              </button>
            </div>
          </div>
          <ul
            aria-label="Backup recovery codes"
            className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs text-[#211b29]"
          >
            {freshCodes.map((c) => (
              <li
                key={c}
                data-testid="mfa-recovery-code"
                className="rounded-md border border-[#d4e9dd] bg-white px-2.5 py-1.5 text-center font-bold"
              >
                {c}
              </li>
            ))}
          </ul>
          <label className="flex items-center gap-2 text-xs text-[#0f5132] pt-1">
            <input
              type="checkbox"
              checked={codesSavedAck}
              onChange={(e) => {
                setCodesSavedAck(e.target.checked);
                if (e.target.checked) {
                  setFreshCodes(null);
                }
              }}
              className="h-4 w-4 accent-[#277a67]"
            />
            <span>I have stored these backup recovery codes safely</span>
          </label>
        </div>
      )}

      {!enabled ? (
        !enrollOpen ? (
          <button
            type="button"
            onClick={() => {
              setEnrollOpen(true);
              setErr(null);
              setMsg(null);
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] cursor-pointer"
          >
            <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
            Set up authenticator app
          </button>
        ) : !factorId ? (
          <form onSubmit={handleStartEnroll} className="max-w-md space-y-3 rounded-xl border border-[#e5dcd1] bg-[#f4efe7] p-4">
            <p className="text-xs font-semibold text-[#211b29]">
              Step 1 of 2: Verify your identity to begin enrollment
            </p>
            {hasPasswordLogin ? (
              <div>
                <label htmlFor="mfa-enroll-password" className="block text-xs font-bold text-[#211b29] mb-1">
                  Current password
                </label>
                <input
                  id="mfa-enroll-password"
                  type="password"
                  required
                  value={reauthPassword}
                  onChange={(e) => setReauthPassword(e.target.value)}
                  disabled={enrollBusy}
                  className="w-full rounded-lg border border-[#e5dcd1] bg-white px-3 py-2 text-xs text-[#211b29]"
                />
              </div>
            ) : (
              <p className="text-[11px] text-[#6b606e]">
                Google accounts require a recent sign-in within the last 10 minutes before enabling 2FA.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={enrollBusy}
                className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e25c30] disabled:opacity-50 cursor-pointer"
              >
                {enrollBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {enrollBusy ? "Generating QR..." : "Generate QR code"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEnrollOpen(false);
                  setReauthPassword("");
                }}
                className="rounded-lg px-3 py-2 text-xs font-bold text-[#7c727e] hover:text-[#211b29] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleConfirmEnroll} className="max-w-lg space-y-4 rounded-xl border border-[#e5dcd1] bg-[#f4efe7] p-4">
            <p className="text-xs font-semibold text-[#211b29]">
              Step 2 of 2: Scan the QR code with Google Authenticator, 1Password, or Authy
            </p>
            <div className="flex flex-col sm:flex-row gap-4 items-start">
              {qrCode && (
                <img
                  src={qrCode}
                  alt="Biolio authenticator setup QR code"
                  className="h-36 w-36 rounded-lg border border-[#e5dcd1] bg-white p-2 shrink-0"
                />
              )}
              <div className="space-y-2 text-xs min-w-0 flex-1">
                <p className="font-semibold text-[#211b29]">Manual entry key</p>
                <div className="flex items-center gap-2">
                  <code
                    data-testid="mfa-totp-secret"
                    className="block truncate rounded border border-[#e5dcd1] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#211b29]"
                  >
                    {secret}
                  </code>
                  {secret && (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(secret);
                        setCopiedSecret(true);
                        setTimeout(() => setCopiedSecret(false), 2000);
                      }}
                      className="rounded border border-[#d8cec2] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#211b29] cursor-pointer"
                    >
                      {copiedSecret ? "Copied" : "Copy"}
                    </button>
                  )}
                </div>
                <div>
                  <label htmlFor="mfa-confirm-code" className="block text-xs font-bold text-[#211b29] mb-1">
                    6-digit verification code
                  </label>
                  <input
                    id="mfa-confirm-code"
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required
                    placeholder="123456"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ""))}
                    disabled={confirmBusy}
                    className="w-40 rounded-lg border border-[#e5dcd1] bg-white px-3 py-2 font-mono text-sm tracking-widest text-[#211b29]"
                  />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={confirmBusy || totpCode.length !== 6}
                className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
              >
                {confirmBusy ? "Confirming..." : "Verify & enable 2FA"}
              </button>
              <button
                type="button"
                onClick={() => {
                  setFactorId(null);
                  setQrCode(null);
                  setSecret(null);
                  setTotpCode("");
                  setEnrollOpen(false);
                }}
                className="rounded-lg px-3 py-2 text-xs font-bold text-[#7c727e] hover:text-[#211b29] cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#eee6dc] bg-[#f4efe7] p-4 text-xs">
            <div>
              <p className="font-bold text-[#211b29]">
                Authenticator app verified{" "}
                {enabledAt
                  ? `· since ${new Date(enabledAt).toLocaleDateString("en-US", {
                      year: "numeric",
                      month: "short",
                      day: "numeric",
                      timeZone: "UTC",
                    })}`
                  : ""}
              </p>
              <p className="text-[11px] text-[#6b606e] mt-0.5">
                Unused backup recovery codes remaining: <strong data-testid="mfa-remaining-codes">{remainingCodes}</strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setManageMode("regenerate");
                  setManagePassword("");
                  setErr(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#d8cec2] bg-white px-3 py-2 text-xs font-bold text-[#211b29] hover:bg-[#eae2dc] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Regenerate backup codes
              </button>
              <button
                type="button"
                onClick={() => {
                  setManageMode("disable");
                  setManagePassword("");
                  setErr(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#f5c2c7] bg-white px-3 py-2 text-xs font-bold text-[#842029] hover:bg-[#fce8df] cursor-pointer"
              >
                <ShieldOff className="h-3.5 w-3.5" aria-hidden="true" />
                Disable 2FA
              </button>
            </div>
          </div>

          {manageMode !== "none" && (
            <form onSubmit={handleRegenerateOrDisable} className="max-w-md space-y-3 rounded-xl border border-[#e5dcd1] bg-[#fffdf8] p-4">
              <p className="text-xs font-bold text-[#211b29]">
                {manageMode === "regenerate"
                  ? "Confirm identity to replace all existing backup codes"
                  : "Confirm identity to disable two-factor authentication"}
              </p>
              {hasPasswordLogin ? (
                <div>
                  <label htmlFor="mfa-manage-password" className="block text-xs font-bold text-[#211b29] mb-1">
                    Current password
                  </label>
                  <input
                    id="mfa-manage-password"
                    type="password"
                    required
                    value={managePassword}
                    onChange={(e) => setManagePassword(e.target.value)}
                    disabled={manageBusy}
                    className="w-full rounded-lg border border-[#e5dcd1] bg-white px-3 py-2 text-xs text-[#211b29]"
                  />
                </div>
              ) : (
                <p className="text-[11px] text-[#6b606e]">
                  Google-only accounts require a fresh sign-in within the last 10 minutes.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={manageBusy}
                  className={`rounded-lg px-4 py-2 text-xs font-bold text-white cursor-pointer disabled:opacity-50 ${
                    manageMode === "disable" ? "bg-[#842029]" : "bg-[#211b29]"
                  }`}
                >
                  {manageBusy
                    ? "Applying..."
                    : manageMode === "regenerate"
                      ? "Regenerate backup codes"
                      : "Confirm disable 2FA"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setManageMode("none");
                    setManagePassword("");
                  }}
                  className="rounded-lg px-3 py-2 text-xs font-bold text-[#7c727e] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
