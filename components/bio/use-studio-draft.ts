"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { prepareDraftChanges, rememberDraftIds } from "./draft-changes";

export function useStudioDraft(serialized: string, ready: boolean, uploading: boolean, publishing = false) {
  const router = useRouter();
  const [version, setVersion] = useState(1);
  const [accepted, setAccepted] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null);
  const latest = useRef(serialized);
  const saved = useRef<string | null>(null);
  const revision = useRef(1);
  const ids = useRef(new Map<string, string>());
  const pending = useRef<Promise<number> | null>(null);
  const halted = useRef(false);

  const initialize = useCallback((draftVersion: number, initialDraft: string) => {
    revision.current = draftVersion;
    setVersion(draftVersion);
    saved.current = initialDraft;
    setAccepted(initialDraft);
    ids.current.clear();
    halted.current = false;
    setProblem(null);
  }, []);

  const flush = useCallback(async function flushLatest(): Promise<number> {
    if (pending.current) {
      await pending.current;
      return flushLatest();
    }
    if (halted.current) throw Error("A newer draft exists. Reload to continue.");
    const text = latest.current;
    if (saved.current === null || text === saved.current) return revision.current;
    const { changed, sent } = prepareDraftChanges(saved.current, text, ids.current);
    async function perform() {
      setSaving(true);
      setProblem(null);
      try {
        const response = await fetch("/api/bio/studio", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...changed, expectedDraftVersion: revision.current }),
        });
        const data = await response.json();
        if (!response.ok || !Number.isSafeInteger(data.draft_version)) {
          halted.current = response.status === 409;
          throw Error(data?.error?.message || "Could not save your draft.");
        }
        rememberDraftIds(sent, data.savedIds || {}, ids.current);
        revision.current = data.draft_version;
        saved.current = text;
        setVersion(data.draft_version);
        setAccepted(text);
        return data.draft_version as number;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not save your draft.";
        setProblem({ message, conflict: halted.current });
        throw error;
      } finally {
        pending.current = null;
        setSaving(false);
      }
    }
    pending.current = perform();
    const confirmedVersion = await pending.current;
    if (text !== latest.current) return flushLatest();
    return confirmedVersion;
  }, []);

  useLayoutEffect(() => {
    latest.current = serialized;
  }, [serialized]);
  useEffect(() => {
    if (!ready || publishing) return;
    if (serialized === saved.current || halted.current) return;
    const timer = window.setTimeout(() => { void flush().catch(() => {}); }, 1100);
    return () => window.clearTimeout(timer);
  }, [serialized, ready, flush, publishing]);

  // Privacy changes use the last committed revision, even when a local field
  // is incomplete. A save already in flight must settle before unpublishing.
  async function committedVersion() {
    while (pending.current) await pending.current.catch(() => {});
    if (halted.current) throw Error("A newer draft exists. Reload to continue.");
    return revision.current;
  }

  const dirty = ready && accepted !== null && accepted !== serialized;
  useEffect(() => {
    if (!dirty && !uploading) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    const followAfterSave = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target && link.target !== "_self" || link.download || link.origin !== window.location.origin || link.pathname === window.location.pathname) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (uploading) return;
      const destination = link.pathname + link.search + link.hash;
      void flush().then(() => router.push(destination)).catch(() => {});
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", followAfterSave, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", followAfterSave, true);
    };
  }, [dirty, flush, router, uploading]);

  const reportConflict = (message: string) => {
    halted.current = true;
    setProblem({ message, conflict: true });
  };

  const acknowledgeVersion = (nextVersion: number) => {
    revision.current = nextVersion;
    setVersion(nextVersion);
  };
  return { initialize, acknowledgeVersion, reportConflict, committedVersion, version, saving, dirty, problem, flush };
}
