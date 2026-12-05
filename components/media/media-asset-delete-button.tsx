"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";

export function MediaAssetDeleteButton({
  assetId,
  disabledReason,
}: {
  assetId: string;
  disabledReason?: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    if (disabledReason || busy) return;
    if (!window.confirm("Remove this unused image permanently from your library?")) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/media/assets/${encodeURIComponent(assetId)}`, {
        method: "DELETE",
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload?.error?.message || "Could not remove this image.");
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove this image.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={Boolean(disabledReason) || busy}
        title={disabledReason || "Delete unused image"}
        onClick={() => void handleDelete()}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-[#e0d4cb] px-3 py-1.5 text-xs font-semibold text-[#842029] hover:bg-[#fce8df] disabled:cursor-not-allowed disabled:opacity-45"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
        {busy ? "Removing…" : "Delete"}
      </button>
      {error && (
        <p role="alert" className="text-[11px] text-[#842029]">
          {error}
        </p>
      )}
    </div>
  );
}
