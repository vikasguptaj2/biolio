"use client";

import { useState } from "react";
import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";

export function InvitationAcceptCard({
  token,
  workspaceName,
  displayRole,
}: {
  token: string;
  workspaceName: string;
  displayRole: "Admin" | "Member";
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleAccept() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/instadm/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not accept workspace invitation.");
        setBusy(false);
        return;
      }
      window.location.replace("/dashboard/automation");
    } catch {
      setError("Network error while accepting invitation.");
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-[#f5c2c7] bg-[#f8d7da] p-3.5 text-xs text-[#842029]"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => void handleAccept()}
        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#f36b3f] px-5 py-3 text-sm font-bold text-white shadow-sm hover:bg-[#e25c30] disabled:opacity-50 cursor-pointer"
      >
        {busy ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Joining {workspaceName}...</span>
          </>
        ) : (
          <>
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            <span>Accept invite &amp; join as {displayRole}</span>
          </>
        )}
      </button>
    </div>
  );
}
