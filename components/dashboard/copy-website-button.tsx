"use client";

import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";

/**
 * Copies the creator's public portfolio URL to the clipboard with polite feedback.
 */
export function CopyWebsiteButton({
  path,
  className,
}: {
  path: string;
  className?: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2400);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function handleCopy() {
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    const fullUrl =
      typeof window !== "undefined" && window.location?.origin
        ? `${window.location.origin}${cleanPath}`
        : cleanPath;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(fullUrl);
        setStatus("copied");
        return;
      }
      setStatus("failed");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-live="polite"
      className={
        className ||
        "inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/40 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      }
    >
      {status === "copied" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      <span>
        {status === "copied"
          ? "Link copied"
          : status === "failed"
            ? `Share ${path}`
            : "Copy link"}
      </span>
    </button>
  );
}
