"use client";

import { useEffect, useState } from "react";

export const CREATOR_HANDLE_REGEX = /^[a-z0-9][a-z0-9_-]{2,29}$/;

export type HandleAvailabilityStatus =
  | "idle"
  | "checking"
  | "available"
  | "taken"
  | "reserved"
  | "invalid"
  | "unavailable";

type RemoteHandleStatus = Exclude<
  HandleAvailabilityStatus,
  "idle" | "checking" | "invalid"
>;

interface RemoteCheckResult {
  handle: string;
  status: RemoteHandleStatus;
}

export function useHandleAvailability(rawHandle: string) {
  const cleanHandle = rawHandle.trim().toLowerCase();
  const isValidFormat = CREATOR_HANDLE_REGEX.test(cleanHandle);
  const [remoteResult, setRemoteResult] = useState<RemoteCheckResult | null>(null);

  useEffect(() => {
    if (!cleanHandle || !isValidFormat) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/bio/handle/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ handle: cleanHandle }),
        });
        const body = await res.json().catch(() => ({}));
        if (cancelled) return;
        const s = body?.status;
        if (s === "available" || s === "taken" || s === "reserved") {
          setRemoteResult({ handle: cleanHandle, status: s });
        } else {
          setRemoteResult({ handle: cleanHandle, status: "unavailable" });
        }
      } catch {
        if (!cancelled) {
          setRemoteResult({ handle: cleanHandle, status: "unavailable" });
        }
      }
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cleanHandle, isValidFormat]);

  const status: HandleAvailabilityStatus = !cleanHandle
    ? "idle"
    : !isValidFormat
      ? "invalid"
      : remoteResult?.handle === cleanHandle
        ? remoteResult.status
        : "checking";

  return { cleanHandle, status };
}
