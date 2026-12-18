"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  History,
  Link2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  AUTOMATION_FIELD_LIMITS,
  draftFromAutomation,
  draftToInput,
  emptyAutomationDraft,
  getFirstFieldError,
  type AutomationDraft,
  type AutomationDto,
  type AutomationRuleVersionDto,
  type BufferPostDto,
  type TrackedLinkDto,
} from "@/lib/instadm/automation-schemas";
import {
  renderPreviewTemplate,
  testDraftKeywordMatch,
  validateAutomationDraftClient,
} from "@/lib/instadm/builder-preview-core";
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import type { InstagramMediaItem } from "@/lib/server/instadm/providers/types";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import { InstadmStatusPill } from "@/components/instadm/primitives";
import {
  extractApiError,
  formatUtcDateTime,
} from "@/components/instadm/ui-helpers";

interface BuilderProps {
  mode: "create" | "edit";
  workspaceId: string;
  canWrite: boolean;
  accounts: InstagramAccountDto[];
  initialAutomation?: AutomationDto | null;
  initialTrackedLinks?: TrackedLinkDto[];
  initialVersions?: AutomationRuleVersionDto[];
  defaultChannelId?: string | null;
  defaultBufferPostId?: string | null;
  defaultPostId?: string | null;
}

export function AutomationBuilderClient({
  mode,
  workspaceId,
  canWrite,
  accounts,
  initialAutomation = null,
  initialTrackedLinks = [],
  initialVersions = [],
  defaultChannelId = null,
  defaultBufferPostId = null,
  defaultPostId = null,
}: BuilderProps) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();

  const [automation, setAutomation] = useState<AutomationDto | null>(
    initialAutomation
  );
  const [trackedLinks, setTrackedLinks] = useState<TrackedLinkDto[]>(
    initialTrackedLinks
  );
  const [versions] = useState<AutomationRuleVersionDto[]>(initialVersions);

  const [draft, setDraft] = useState<AutomationDraft>(() => {
    if (initialAutomation) {
      return draftFromAutomation(initialAutomation);
    }
    const chosenChannel =
      defaultChannelId && accounts.some((a) => a.id === defaultChannelId)
        ? defaultChannelId
        : accounts[0]?.id ?? "";
    const base = emptyAutomationDraft({
      channelId: chosenChannel,
      bufferPostId: defaultBufferPostId,
      triggerType: "COMMENT",
    });
    if (defaultPostId && !defaultBufferPostId) {
      return {
        ...base,
        postScope: "SPECIFIC",
        mediaIds: [defaultPostId],
      };
    }
    return base;
  });

  const [keywordInput, setKeywordInput] = useState("");
  const [testerInput, setTesterInput] = useState("");
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [banner, setBanner] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [channelMedia, setChannelMedia] = useState<InstagramMediaItem[]>([]);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const mediaReqSeq = useRef(0);

  const [bufferPosts, setBufferPosts] = useState<BufferPostDto[]>([]);
  const [loadingBuffer, setLoadingBuffer] = useState(false);
  const errorSummaryRef = useRef<HTMLDivElement | null>(null);

  const selectedChannel = useMemo(
    () => accounts.find((a) => a.id === draft.channelId) ?? null,
    [accounts, draft.channelId]
  );

  const keywordMatchPreview = useMemo(
    () => testDraftKeywordMatch(draft, testerInput),
    [draft, testerInput]
  );

  const flattenedValidationErrors = useMemo(
    () =>
      Object.entries(fieldErrors).flatMap(([field, list]) =>
        list.map((message) => ({ field, message }))
      ),
    [fieldErrors]
  );

  const loadChannelMedia = useCallback(
    async (channelId: string) => {
      if (!channelId) return;
      const seq = ++mediaReqSeq.current;
      setLoadingMedia(true);
      try {
        const res = await fetch(
          `/api/instagram/accounts/${encodeURIComponent(channelId)}/media?workspaceId=${encodeURIComponent(workspaceId)}&limit=18`,
          { cache: "no-store" }
        );
        const body = (await res.json().catch(() => ({}))) as {
          media?: InstagramMediaItem[];
        };
        if (seq !== mediaReqSeq.current) return;
        if (res.ok && Array.isArray(body.media)) {
          setChannelMedia(body.media);
        }
      } finally {
        if (seq === mediaReqSeq.current) {
          setLoadingMedia(false);
        }
      }
    },
    [workspaceId]
  );

  const loadBufferScheduledPosts = useCallback(async () => {
    setLoadingBuffer(true);
    try {
      const res = await fetch(
        `/api/instadm/integrations/buffer/posts?view=scheduled&workspaceId=${encodeURIComponent(workspaceId)}`,
        { cache: "no-store" }
      );
      const body = (await res.json().catch(() => ({}))) as {
        posts?: BufferPostDto[];
      };
      if (res.ok && Array.isArray(body.posts)) {
        setBufferPosts(body.posts);
      } else {
        setBufferPosts([]);
      }
    } finally {
      setLoadingBuffer(false);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (
      draft.triggerType === "COMMENT" &&
      draft.postScope === "SPECIFIC" &&
      draft.channelId
    ) {
      const targetChannelId = draft.channelId;
      void Promise.resolve().then(() => loadChannelMedia(targetChannelId));
    }
  }, [draft.triggerType, draft.postScope, draft.channelId, loadChannelMedia]);

  useEffect(() => {
    if (draft.triggerType === "COMMENT" && draft.postScope === "BUFFER_POST") {
      void Promise.resolve().then(() => loadBufferScheduledPosts());
    }
  }, [draft.triggerType, draft.postScope, loadBufferScheduledPosts]);

  function addKeywordsFromInput() {
    const rawParts = keywordInput
      .split(",")
      .map((s) => s.trim().slice(0, AUTOMATION_FIELD_LIMITS.keywordLength))
      .filter(Boolean);
    if (rawParts.length === 0) return;

    setDraft((prev) => {
      const existingLower = new Set(prev.keywords.map((k) => k.toLowerCase()));
      const merged = [...prev.keywords];
      for (const kw of rawParts) {
        if (
          !existingLower.has(kw.toLowerCase()) &&
          merged.length < AUTOMATION_FIELD_LIMITS.keywordsPerAutomation
        ) {
          existingLower.add(kw.toLowerCase());
          merged.push(kw);
        }
      }
      return { ...prev, keywords: merged };
    });
    setKeywordInput("");
  }

  function removeKeyword(idx: number) {
    setDraft((prev) => ({
      ...prev,
      keywords: prev.keywords.filter((_, i) => i !== idx),
    }));
  }

  function toggleMediaSelection(mediaId: string) {
    setDraft((prev) => {
      const exists = prev.mediaIds.includes(mediaId);
      if (exists) {
        return {
          ...prev,
          mediaIds: prev.mediaIds.filter((id) => id !== mediaId),
        };
      }
      if (prev.mediaIds.length >= AUTOMATION_FIELD_LIMITS.mediaIdsPerAutomation) {
        return prev;
      }
      return { ...prev, mediaIds: [...prev.mediaIds, mediaId] };
    });
  }

  async function handleCopyShortLink(shortPath: string, slug: string) {
    if (typeof window === "undefined" || !navigator?.clipboard) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${shortPath}`);
      setCopiedSlug(slug);
      window.setTimeout(() => {
        setCopiedSlug((prev) => (prev === slug ? null : prev));
      }, 2000);
    } catch {
      // Ignore clipboard denials gracefully
    }
  }

  async function handleSave(intent: "DRAFT" | "ACTIVE" | "UPDATE") {
    if (!canWrite) return;

    const clientValidation = validateAutomationDraftClient(draft);
    if (Object.keys(clientValidation).length > 0) {
      setFieldErrors(clientValidation);
      setBanner({
        type: "error",
        text: messages.errors.codes.VALIDATION_FAILED,
      });
      errorSummaryRef.current?.focus();
      return;
    }

    setSaving(true);
    setBanner(null);
    setFieldErrors({});
    try {
      const payload = draftToInput(draft);
      if (mode === "create") {
        const res = await fetch("/api/instadm/automations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...payload,
            workspaceId,
            status: intent === "ACTIVE" ? "ACTIVE" : "DRAFT",
          }),
        });
        const body = (await res.json()) as { automation?: AutomationDto };
        if (!res.ok || !body.automation) {
          const parsed = extractApiError(body, "Could not create automation.");
          setFieldErrors(parsed.fields);
          setBanner({ type: "error", text: parsed.text });
          return;
        }
        router.push(`/dashboard/automation/automations/${body.automation.id}`);
        router.refresh();
        return;
      }

      if (!automation) return;
      const res = await fetch(`/api/instadm/automations/${automation.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payload, workspaceId }),
      });
      const body = (await res.json()) as { automation?: AutomationDto };
      if (!res.ok || !body.automation) {
        const parsed = extractApiError(body, "Could not save changes.");
        setFieldErrors(parsed.fields);
        setBanner({ type: "error", text: parsed.text });
        return;
      }
      setAutomation(body.automation);
      setTrackedLinks(body.automation.trackedLinks ?? []);
      setDraft(draftFromAutomation(body.automation));
      setBanner({
        type: "success",
        text: "Automation saved and new rule version recorded.",
      });
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleStatus() {
    if (!automation || !canWrite) return;
    const nextStatus = automation.status === "ACTIVE" ? "PAUSED" : "ACTIVE";
    setStatusBusy(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/instadm/automations/${automation.id}/status`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId, status: nextStatus }),
        }
      );
      const body = (await res.json()) as { automation?: AutomationDto };
      if (!res.ok || !body.automation) {
        setBanner({
          type: "error",
          text: extractApiError(body, "Status update failed.").text,
        });
        return;
      }
      setAutomation(body.automation);
      setBanner({
        type: "success",
        text:
          nextStatus === "ACTIVE"
            ? "Automation is now ACTIVE."
            : "Automation paused.",
      });
      router.refresh();
    } finally {
      setStatusBusy(false);
    }
  }

  async function handleDuplicate() {
    if (!automation || !canWrite) return;
    setStatusBusy(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/instadm/automations/${automation.id}/duplicate?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "POST" }
      );
      const body = (await res.json()) as { automation?: AutomationDto };
      if (!res.ok || !body.automation) {
        setBanner({
          type: "error",
          text: extractApiError(body, "Duplicate failed.").text,
        });
        return;
      }
      router.push(`/dashboard/automation/automations/${body.automation.id}`);
    } finally {
      setStatusBusy(false);
    }
  }

  async function handleDelete() {
    if (!automation || !canWrite) return;
    setStatusBusy(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/instadm/automations/${automation.id}?workspaceId=${encodeURIComponent(workspaceId)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setBanner({
          type: "error",
          text: extractApiError(body, "Delete failed.").text,
        });
        return;
      }
      router.push("/dashboard/automation/automations");
      router.refresh();
    } finally {
      setStatusBusy(false);
    }
  }

  const msgErr = getFirstFieldError(fieldErrors, "response.message.text");
  const kwErr = getFirstFieldError(fieldErrors, "keywords");
  const mediaErr = getFirstFieldError(fieldErrors, "mediaIds");
  const bufErr = getFirstFieldError(fieldErrors, "bufferPostId");
  const nameErr = getFirstFieldError(fieldErrors, "name");
  const channelErr = getFirstFieldError(fieldErrors, "channelId");
  const publicReplyErr = getFirstFieldError(
    fieldErrors,
    "response.publicReply.variants"
  );
  const openingErr =
    getFirstFieldError(fieldErrors, "response.opening.text") ||
    getFirstFieldError(fieldErrors, "response.opening.buttonLabel");
  const followGateErr =
    getFirstFieldError(fieldErrors, "response.followGate.text") ||
    getFirstFieldError(fieldErrors, "response.followGate.buttonLabel");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            href="/dashboard/automation/automations"
            className="inline-flex items-center gap-1 text-xs font-bold text-[#5b506b] hover:text-[#211b29]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            {messages.automations.builderBackLink}
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-editorial text-2xl sm:text-3xl font-bold text-[#211b29]">
              {mode === "create"
                ? messages.automations.builderNewTitle
                : automation?.name || messages.automations.builderEditFallback}
            </h1>
            {mode === "edit" && automation && (
              <InstadmStatusPill
                tone={
                  automation.status === "ACTIVE"
                    ? "success"
                    : automation.status === "PAUSED"
                      ? "warn"
                      : "neutral"
                }
              >
                {automation.status}
              </InstadmStatusPill>
            )}
          </div>
        </div>

        {mode === "edit" && automation && canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!hydrated || statusBusy}
              onClick={() => void handleToggleStatus()}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-white px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
            >
              {automation.status === "ACTIVE" ? (
                <>
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  Pause rule
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  Activate rule
                </>
              )}
            </button>
            <button
              type="button"
              disabled={!hydrated || statusBusy}
              onClick={() => void handleDuplicate()}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-white px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Duplicate
            </button>
            {!confirmDelete ? (
              <button
                type="button"
                disabled={!hydrated || statusBusy}
                onClick={() => setConfirmDelete(true)}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete
              </button>
            ) : (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!hydrated || statusBusy}
                  onClick={() => void handleDelete()}
                  className="min-h-9 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700 cursor-pointer"
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="min-h-9 rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs font-bold text-[#211b29] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {!canWrite && (
        <div
          role="status"
          className="rounded-xl border border-[#e3c78d] bg-[#f8efd9] px-4 py-3 text-xs font-semibold text-[#573e09]"
        >
          {messages.common.readOnlyMemberNote}
        </div>
      )}

      {banner && (
        <div
          role={banner.type === "error" ? "alert" : "status"}
          className={`rounded-xl border p-3.5 text-xs font-semibold ${
            banner.type === "error"
              ? "border-[#efb4ae] bg-[#fce8df] text-[#98251a]"
              : banner.type === "success"
                ? "border-[#b5dfd2] bg-[#e4f1eb] text-[#175948]"
                : "border-[#dcd2c5] bg-[#fffdf8] text-[#211b29]"
          }`}
        >
          {banner.text}
        </div>
      )}

      {flattenedValidationErrors.length > 0 && (
        <div
          ref={errorSummaryRef}
          tabIndex={-1}
          role="alert"
          data-testid="builder-error-summary"
          className="rounded-2xl border border-[#efb4ae] bg-[#fce8df] p-4 text-xs text-[#842029] space-y-1.5 focus:outline-2 focus:outline-[#842029]"
        >
          <div className="flex items-center gap-2 font-bold">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{messages.automations.builderErrorSummaryTitle}</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {flattenedValidationErrors.map((err, i) => (
              <li key={`${err.field}-${i}`}>{err.message}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        {/* Builder Form Column */}
        <div className="space-y-5">
          {/* 1. Basics & Channel */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4">
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              1. Name &amp; Instagram account
            </h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="auto-name"
                  className="block text-xs font-bold text-[#211b29] mb-1"
                >
                  Automation name
                </label>
                <input
                  id="auto-name"
                  type="text"
                  maxLength={AUTOMATION_FIELD_LIMITS.automationNameLength}
                  value={draft.name}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, name: e.target.value }))
                  }
                  placeholder="e.g. Reel Comment Guide + Follow Gate"
                  className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-sm text-[#211b29] focus:border-[#211b29] focus:outline-none"
                />
                {nameErr && (
                  <p className="mt-1 text-xs font-semibold text-red-700">
                    {nameErr}
                  </p>
                )}
              </div>

              <div>
                <label
                  htmlFor="auto-channel"
                  className="block text-xs font-bold text-[#211b29] mb-1"
                >
                  Connected account
                </label>
                <select
                  id="auto-channel"
                  value={draft.channelId}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      channelId: e.target.value,
                      mediaIds: [],
                    }))
                  }
                  className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-sm text-[#211b29] focus:border-[#211b29] focus:outline-none"
                >
                  <option value="">Select Instagram account...</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      @{acc.username} ({acc.providerMode})
                    </option>
                  ))}
                </select>
                {channelErr && (
                  <p className="mt-1 text-xs font-semibold text-red-700">
                    {channelErr}
                  </p>
                )}
              </div>
            </div>
          </section>

          {/* 2. Trigger & Scope */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4">
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              2. Trigger &amp; post targeting
            </h2>

            <div className="grid gap-3 sm:grid-cols-2">
              {(["COMMENT", "MESSAGE"] as const).map((tt) => (
                <button
                  key={tt}
                  type="button"
                  aria-pressed={draft.triggerType === tt}
                  disabled={!hydrated}
                  onClick={() => setDraft((p) => ({ ...p, triggerType: tt }))}
                  className={`rounded-xl border p-3.5 text-left transition-colors duration-150 cursor-pointer ${
                    draft.triggerType === tt
                      ? "border-[#f36b3f] bg-[#fff5f0]"
                      : "border-[#dfd5c7] bg-white hover:bg-[#faf7f2]"
                  }`}
                >
                  <p className="text-xs font-bold text-[#211b29]">
                    {tt === "COMMENT"
                      ? "Comment on Post / Reel / Ad"
                      : "Direct Message or Story Reply"}
                  </p>
                  <p className="mt-0.5 text-[11px] text-[#615767]">
                    {tt === "COMMENT"
                      ? "Sends private DM + optional public reply variant."
                      : "Replies inside the user DM thread."}
                  </p>
                </button>
              ))}
            </div>

            {draft.triggerType === "COMMENT" && (
              <div className="space-y-3 border-t border-[#eee6dc] pt-3">
                <span className="block text-xs font-bold text-[#211b29]">
                  Post scope
                </span>
                <div className="grid gap-2 sm:grid-cols-4">
                  {(
                    [
                      ["ANY", "Any post"],
                      ["SPECIFIC", "Specific posts"],
                      ["NEXT_POST", "Next published post"],
                      ["BUFFER_POST", "Buffer post"],
                    ] as const
                  ).map(([scopeKey, label]) => (
                    <button
                      key={scopeKey}
                      type="button"
                      aria-pressed={draft.postScope === scopeKey}
                      disabled={!hydrated}
                      onClick={() =>
                        setDraft((p) => ({ ...p, postScope: scopeKey }))
                      }
                      className={`min-h-9 rounded-lg border px-2.5 py-2 text-xs font-bold transition-colors duration-150 cursor-pointer ${
                        draft.postScope === scopeKey
                          ? "border-[#211b29] bg-[#211b29] text-white"
                          : "border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {draft.postScope === "SPECIFIC" && (
                  <div className="space-y-2.5 rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-[#211b29]">
                        Select posts ({draft.mediaIds.length}/
                        {AUTOMATION_FIELD_LIMITS.mediaIdsPerAutomation})
                      </p>
                      {draft.channelId && (
                        <button
                          type="button"
                          disabled={!hydrated || loadingMedia}
                          onClick={() => void loadChannelMedia(draft.channelId)}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-[#d44d22] hover:underline cursor-pointer"
                        >
                          <RefreshCw
                            className={`h-3 w-3 ${loadingMedia ? "animate-spin" : ""}`}
                            aria-hidden="true"
                          />
                          {messages.automations.builderMediaRefresh}
                        </button>
                      )}
                    </div>
                    {loadingMedia ? (
                      <p className="text-xs text-[#615767]">
                        {messages.automations.builderMediaLoading}
                      </p>
                    ) : channelMedia.length === 0 ? (
                      <p className="text-xs text-[#615767]">
                        {t(messages.automations.builderMediaEmpty, {
                          username: selectedChannel?.username || "account",
                        })}
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-60 overflow-y-auto pr-1">
                        {channelMedia.map((m) => {
                          const picked = draft.mediaIds.includes(m.id);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              aria-pressed={picked}
                              onClick={() => toggleMediaSelection(m.id)}
                              className={`flex items-start gap-2 rounded-lg border p-2 text-left text-[11px] transition-colors cursor-pointer ${
                                picked
                                  ? "border-[#277a67] bg-[#e4f1eb]"
                                  : "border-[#dfd5c7] bg-white hover:bg-[#f5ede2]"
                              }`}
                            >
                              <Check
                                className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                                  picked ? "text-[#277a67]" : "text-transparent"
                                }`}
                                aria-hidden="true"
                              />
                              <div className="min-w-0 space-y-0.5">
                                <span className="block text-[10px] font-bold uppercase text-[#615767]">
                                  {m.mediaType}
                                </span>
                                <span className="line-clamp-2 font-semibold text-[#211b29]">
                                  {m.caption || m.id}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {mediaErr && (
                      <p className="text-xs font-semibold text-red-700">{mediaErr}</p>
                    )}
                  </div>
                )}

                {draft.postScope === "NEXT_POST" && automation && (
                  <p className="rounded-lg border border-[#e5dcd1] bg-[#fff9f2] px-3 py-2 text-xs text-[#4f445c]">
                    {automation.scopeResolvedAt
                      ? `Bound to media ${automation.mediaIds.join(", ")} on ${formatUtcDateTime(automation.scopeResolvedAt, locale)}.`
                      : automation.armedAt
                        ? `Armed since ${formatUtcDateTime(automation.armedAt, locale)} — waiting for first new post.`
                        : "Will arm automatically once activated."}
                  </p>
                )}

                {draft.postScope === "BUFFER_POST" && (
                  <div className="space-y-2 rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="buffer-post-select"
                        className="text-xs font-bold text-[#211b29]"
                      >
                        Scheduled Buffer post
                      </label>
                      <Link
                        href="/dashboard/automation/integrations"
                        className="text-[11px] font-bold text-[#d44d22] hover:underline"
                      >
                        Manage Buffer connection
                      </Link>
                    </div>
                    {loadingBuffer ? (
                      <p className="text-xs text-[#615767]">
                        Loading Buffer scheduled posts...
                      </p>
                    ) : (
                      <select
                        id="buffer-post-select"
                        value={draft.bufferPostId ?? ""}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            bufferPostId: e.target.value || null,
                          }))
                        }
                        className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs text-[#211b29]"
                      >
                        <option value="">Select scheduled Buffer post...</option>
                        {draft.bufferPostId &&
                          !bufferPosts.some((bp) => bp.id === draft.bufferPostId) && (
                            <option value={draft.bufferPostId}>
                              Selected ID: {draft.bufferPostId}
                            </option>
                          )}
                        {bufferPosts.map((bp) => (
                          <option key={bp.id} value={bp.id}>
                            [{bp.status}] {bp.text.slice(0, 60) || bp.id}
                          </option>
                        ))}
                      </select>
                    )}
                    {bufErr && (
                      <p className="text-xs font-semibold text-red-700">{bufErr}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* 3. Matching Rules */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4">
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              3. Keyword matching &amp; frequency
            </h2>

            <div className="flex flex-wrap gap-2">
              {(["KEYWORDS", "ANYTHING"] as const).map((mm) => (
                <button
                  key={mm}
                  type="button"
                  aria-pressed={draft.matchMode === mm}
                  disabled={!hydrated}
                  onClick={() => setDraft((p) => ({ ...p, matchMode: mm }))}
                  className={`min-h-9 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer ${
                    draft.matchMode === mm
                      ? "border-[#211b29] bg-[#211b29] text-white"
                      : "border-[#dfd5c7] bg-white text-[#211b29] hover:bg-[#f5ede2]"
                  }`}
                >
                  {mm === "KEYWORDS" ? "Specific keywords" : "Match any message"}
                </button>
              ))}
            </div>

            {draft.matchMode === "KEYWORDS" && (
              <div className="space-y-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={keywordInput}
                    onChange={(e) => setKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addKeywordsFromInput();
                      }
                    }}
                    placeholder="Add keyword (e.g. GUIDE, PRICE) and press Enter"
                    className="flex-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs text-[#211b29]"
                  />
                  <button
                    type="button"
                    disabled={!hydrated}
                    onClick={addKeywordsFromInput}
                    className="rounded-lg border border-[#d6ccbe] bg-white px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                  >
                    Add
                  </button>
                </div>

                {draft.keywords.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {draft.keywords.map((kw, i) => (
                      <span
                        key={`${kw}-${i}`}
                        className="inline-flex items-center gap-1 rounded-full border border-[#d6ccbe] bg-[#f4efe7] px-2.5 py-1 text-xs font-bold text-[#211b29]"
                      >
                        {kw}
                        <button
                          type="button"
                          aria-label={`Remove keyword ${kw}`}
                          onClick={() => removeKeyword(i)}
                          className="text-[#615767] hover:text-red-700 cursor-pointer"
                        >
                          &times;
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {kwErr && (
                  <p className="text-xs font-semibold text-red-700">{kwErr}</p>
                )}

                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#3d3440]">
                  <input
                    type="checkbox"
                    checked={draft.wholeWord}
                    onChange={(e) =>
                      setDraft((p) => ({ ...p, wholeWord: e.target.checked }))
                    }
                  />
                  Whole word matching only (prevents &ldquo;GUIDE&rdquo; matching &ldquo;misguided&rdquo;)
                </label>
              </div>
            )}

            <label className="block text-xs font-semibold text-[#3d3440]">
              <input
                type="checkbox"
                checked={draft.oncePerContact}
                onChange={(e) =>
                  setDraft((p) => ({ ...p, oncePerContact: e.target.checked }))
                }
                className="mr-2"
              />
              Reply at most once per contact for this automation
            </label>
          </section>

          {/* 4. Comment Public Reply */}
          {draft.triggerType === "COMMENT" && (
            <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-editorial text-lg font-bold text-[#211b29]">
                  4. Public comment reply variants
                </h2>
                <label className="inline-flex items-center gap-2 text-xs font-bold text-[#211b29]">
                  <input
                    type="checkbox"
                    checked={draft.response.publicReply.enabled}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          publicReply: {
                            enabled: e.target.checked,
                            variants:
                              e.target.checked &&
                              p.response.publicReply.variants.length === 0
                                ? ["Sent to your DMs!"]
                                : p.response.publicReply.variants,
                          },
                        },
                      }))
                    }
                  />
                  Enabled
                </label>
              </div>
              {draft.response.publicReply.enabled && (
                <div className="space-y-2">
                  {draft.response.publicReply.variants.map((variant, idx) => (
                    <div key={idx} className="flex gap-2">
                      <input
                        type="text"
                        maxLength={AUTOMATION_FIELD_LIMITS.publicReplyLength}
                        value={variant}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            response: {
                              ...p.response,
                              publicReply: {
                                ...p.response.publicReply,
                                variants: p.response.publicReply.variants.map(
                                  (v, i) => (i === idx ? e.target.value : v)
                                ),
                              },
                            },
                          }))
                        }
                        placeholder="e.g. Check your DMs, {username}!"
                        className="flex-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                      />
                      {draft.response.publicReply.variants.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraft((p) => ({
                              ...p,
                              response: {
                                ...p.response,
                                publicReply: {
                                  ...p.response.publicReply,
                                  variants:
                                    p.response.publicReply.variants.filter(
                                      (_, i) => i !== idx
                                    ),
                                },
                              },
                            }))
                          }
                          className="rounded-lg border border-[#d6ccbe] px-2.5 text-xs text-red-700 cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  ))}
                  {draft.response.publicReply.variants.length <
                    AUTOMATION_FIELD_LIMITS.publicReplyVariants && (
                    <button
                      type="button"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          response: {
                            ...p.response,
                            publicReply: {
                              ...p.response.publicReply,
                              variants: [
                                ...p.response.publicReply.variants,
                                "",
                              ],
                            },
                          },
                        }))
                      }
                      className="text-xs font-bold text-[#d44d22] hover:underline cursor-pointer"
                    >
                      + Add reply variant
                    </button>
                  )}
                  {publicReplyErr && (
                    <p className="text-xs font-semibold text-red-700">
                      {publicReplyErr}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {/* 5. Flow Gates */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4">
            <h2 className="font-editorial text-lg font-bold text-[#211b29]">
              Interactive gates (before final DM link)
            </h2>

            {/* Opening Gate (MUST stay direct child div nth(0) for E2E contract) */}
            <div className="rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#211b29]">
                  Opening gate button
                </span>
                <label className="inline-flex items-center gap-1.5 text-xs font-bold text-[#211b29]">
                  <input
                    type="checkbox"
                    checked={draft.response.opening.enabled}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          opening: {
                            ...p.response.opening,
                            enabled: e.target.checked,
                            text:
                              e.target.checked && !p.response.opening.text
                                ? "Hey {username}! Tap below so I can send your link:"
                                : p.response.opening.text,
                            buttonLabel:
                              e.target.checked &&
                              !p.response.opening.buttonLabel
                                ? "Send link"
                                : p.response.opening.buttonLabel,
                          },
                        },
                      }))
                    }
                  />
                  Enable
                </label>
              </div>
              {draft.response.opening.enabled && (
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    maxLength={AUTOMATION_FIELD_LIMITS.dmTextLength}
                    value={draft.response.opening.text}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          opening: {
                            ...p.response.opening,
                            text: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="Opening DM prompt..."
                    className="sm:col-span-2 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                  />
                  <input
                    type="text"
                    maxLength={AUTOMATION_FIELD_LIMITS.buttonLabelLength}
                    value={draft.response.opening.buttonLabel}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          opening: {
                            ...p.response.opening,
                            buttonLabel: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="Button (max 20)"
                    className="rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                  />
                </div>
              )}
              {openingErr && (
                <p className="text-xs font-semibold text-red-700">{openingErr}</p>
              )}
            </div>

            {/* Follow Gate (MUST stay direct child div nth(1) for E2E contract) */}
            <div className="rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#211b29]">
                  Follow gate verification
                </span>
                <label className="inline-flex items-center gap-1.5 text-xs font-bold text-[#211b29]">
                  <input
                    type="checkbox"
                    checked={draft.response.followGate.enabled}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          followGate: {
                            ...p.response.followGate,
                            enabled: e.target.checked,
                            text:
                              e.target.checked && !p.response.followGate.text
                                ? "Follow us on Instagram and tap verify to unlock!"
                                : p.response.followGate.text,
                            buttonLabel:
                              e.target.checked &&
                              !p.response.followGate.buttonLabel
                                ? "I follow now"
                                : p.response.followGate.buttonLabel,
                          },
                        },
                      }))
                    }
                  />
                  Enable
                </label>
              </div>
              {draft.response.followGate.enabled && (
                <div className="grid gap-2 sm:grid-cols-3">
                  <input
                    type="text"
                    maxLength={AUTOMATION_FIELD_LIMITS.dmTextLength}
                    value={draft.response.followGate.text}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          followGate: {
                            ...p.response.followGate,
                            text: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="Ask visitor to follow..."
                    className="sm:col-span-2 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                  />
                  <input
                    type="text"
                    maxLength={AUTOMATION_FIELD_LIMITS.buttonLabelLength}
                    value={draft.response.followGate.buttonLabel}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          followGate: {
                            ...p.response.followGate,
                            buttonLabel: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="Verify label (max 20)"
                    className="rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                  />
                </div>
              )}
              {followGateErr && (
                <p className="text-xs font-semibold text-red-700">
                  {followGateErr}
                </p>
              )}
            </div>
          </section>

          {/* 6. Direct Message & Tracked Buttons */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-editorial text-lg font-bold text-[#211b29]">
                Final DM message &amp; tracked link buttons
              </h2>
              <span className="text-[11px] font-mono tabular-nums text-[#615767]">
                {draft.response.message.text.length}/
                {AUTOMATION_FIELD_LIMITS.dmTextLength}
              </span>
            </div>

            <div>
              <label htmlFor="dm-message-text" className="sr-only">
                Direct message text
              </label>
              <textarea
                id="dm-message-text"
                rows={4}
                maxLength={AUTOMATION_FIELD_LIMITS.dmTextLength}
                value={draft.response.message.text}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    response: {
                      ...p.response,
                      message: { ...p.response.message, text: e.target.value },
                    },
                  }))
                }
                placeholder="Hey {username}, here is your creator resource!"
                className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-sm text-[#211b29] focus:border-[#211b29] focus:outline-none"
              />
              {msgErr && (
                <p className="mt-1 text-xs font-semibold text-red-700">{msgErr}</p>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[#211b29]">
                  Tracked buttons ({draft.response.message.buttons.length}/
                  {AUTOMATION_FIELD_LIMITS.dmButtons})
                </span>
                {draft.response.message.buttons.length <
                  AUTOMATION_FIELD_LIMITS.dmButtons && (
                  <button
                    type="button"
                    disabled={!hydrated}
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        response: {
                          ...p.response,
                          message: {
                            ...p.response.message,
                            buttons: [
                              ...p.response.message.buttons,
                              { label: "", url: "" },
                            ],
                          },
                        },
                      }))
                    }
                    className="inline-flex items-center gap-1 text-xs font-bold text-[#d44d22] hover:underline cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add link button
                  </button>
                )}
              </div>

              {draft.response.message.buttons.map((btn, idx) => {
                const tracked = trackedLinks.find((l) => l.position === idx);
                const btnLabelErr = getFirstFieldError(
                  fieldErrors,
                  `response.message.buttons.${idx}.label`
                );
                const btnUrlErr = getFirstFieldError(
                  fieldErrors,
                  `response.message.buttons.${idx}.url`
                );
                return (
                  <div
                    key={idx}
                    className="rounded-xl border border-[#eee6dc] bg-[#fff9f2] p-3 space-y-2"
                  >
                    <div className="grid gap-2 sm:grid-cols-3">
                      <input
                        type="text"
                        maxLength={AUTOMATION_FIELD_LIMITS.buttonLabelLength}
                        value={btn.label}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            response: {
                              ...p.response,
                              message: {
                                ...p.response.message,
                                buttons: p.response.message.buttons.map((b, i) =>
                                  i === idx ? { ...b, label: e.target.value } : b
                                ),
                              },
                            },
                          }))
                        }
                        placeholder="Button label (max 20)"
                        className="rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                      />
                      <input
                        type="url"
                        maxLength={AUTOMATION_FIELD_LIMITS.urlLength}
                        value={btn.url}
                        onChange={(e) =>
                          setDraft((p) => ({
                            ...p,
                            response: {
                              ...p.response,
                              message: {
                                ...p.response.message,
                                buttons: p.response.message.buttons.map((b, i) =>
                                  i === idx ? { ...b, url: e.target.value } : b
                                ),
                              },
                            },
                          }))
                        }
                        placeholder="https://biolio.site/guide"
                        className="sm:col-span-2 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29]"
                      />
                    </div>
                    {(btnLabelErr || btnUrlErr) && (
                      <p className="text-xs font-semibold text-red-700">
                        {btnLabelErr || btnUrlErr}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#615767]">
                      <span>
                        {tracked ? (
                          <span className="inline-flex items-center gap-2">
                            <span
                              data-testid={`tracked-link-${idx}`}
                              data-slug={tracked.slug}
                              className="inline-flex items-center gap-1 font-mono text-[#277a67]"
                            >
                              <Link2 className="h-3 w-3" aria-hidden="true" />
                              {t(messages.automations.builderTrackedLinksReady, {
                                shortPath: tracked.shortPath,
                                clicks: tracked.clickCount ?? 0,
                              })}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void handleCopyShortLink(
                                  tracked.shortPath,
                                  tracked.slug
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-[#d6ccbe] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                            >
                              {copiedSlug === tracked.slug ? (
                                <>
                                  <Check className="h-2.5 w-2.5" aria-hidden="true" />
                                  Copied
                                </>
                              ) : (
                                <>
                                  <Copy className="h-2.5 w-2.5" aria-hidden="true" />
                                  Copy
                                </>
                              )}
                            </button>
                          </span>
                        ) : (
                          messages.automations.builderTrackedLinksHint
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft((p) => ({
                            ...p,
                            response: {
                              ...p.response,
                              message: {
                                ...p.response.message,
                                buttons: p.response.message.buttons.filter(
                                  (_, i) => i !== idx
                                ),
                              },
                            },
                          }))
                        }
                        className="font-bold text-red-700 hover:underline cursor-pointer"
                      >
                        Remove button
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {canWrite && (
              <div className="flex flex-wrap items-center gap-2 border-t border-[#eee6dc] pt-4">
                {mode === "create" ? (
                  <>
                    <button
                      type="button"
                      disabled={!hydrated || saving}
                      onClick={() => void handleSave("ACTIVE")}
                      className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-50 cursor-pointer"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      {saving ? "Saving..." : "Save & activate"}
                    </button>
                    <button
                      type="button"
                      disabled={!hydrated || saving}
                      onClick={() => void handleSave("DRAFT")}
                      className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50 cursor-pointer"
                    >
                      Save as draft
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!hydrated || saving}
                    onClick={() => void handleSave("UPDATE")}
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-50 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {saving ? "Saving..." : "Save changes"}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Sticky Live DM Simulator, Keyword Tester & Versions Column */}
        <aside className="space-y-4 lg:sticky lg:top-6 lg:self-start">
          {/* Interactive Keyword Tester */}
          <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-[#211b29]">
              <Sparkles className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
              <label htmlFor="builder-keyword-tester">
                {messages.automations.builderTesterTitle}
              </label>
            </div>
            <input
              id="builder-keyword-tester"
              data-testid="builder-tester-input"
              type="text"
              value={testerInput}
              maxLength={120}
              onChange={(e) => setTesterInput(e.target.value)}
              placeholder={messages.automations.builderTesterPlaceholder}
              className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs text-[#211b29] focus:border-[#211b29] focus:outline-none"
            />
            {keywordMatchPreview.hasInput ? (
              <div data-testid="builder-tester-result">
                <InstadmStatusPill
                  tone={keywordMatchPreview.matches ? "success" : "warn"}
                >
                  {keywordMatchPreview.matches
                    ? keywordMatchPreview.matchedKeyword
                      ? t(messages.automations.builderTesterMatchKeyword, {
                          keyword: keywordMatchPreview.matchedKeyword,
                        })
                      : messages.automations.builderTesterMatchAny
                    : messages.automations.builderTesterNoMatch}
                </InstadmStatusPill>
              </div>
            ) : (
              <p className="text-[11px] text-[#615767]">
                {messages.automations.builderTesterPrompt}
              </p>
            )}
          </div>

          {/* Sticky Phone DM Simulator */}
          <div
            data-testid="builder-dm-preview"
            className="rounded-2xl border border-[#2f273a] bg-[#211b29] p-5 text-white space-y-3.5"
          >
            <div className="flex items-center justify-between text-xs text-[#d6cae3]">
              <span className="font-bold uppercase tracking-wider">
                {messages.automations.builderPreviewTitle}
              </span>
              <span className="font-mono">
                @{selectedChannel?.username || "your_account"}
              </span>
            </div>

            {/* Simulated Visitor Incoming Trigger */}
            <div className="flex justify-end">
              <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#3a3040] px-3 py-2 text-xs text-[#f4efe7]">
                <span className="block text-[10px] font-bold text-[#ffdfb8]">
                  @ana.rios · {draft.triggerType === "COMMENT" ? "comment" : "DM"}
                </span>
                <span>
                  {testerInput.trim() ||
                    (draft.keywords[0] ? `${draft.keywords[0]} please!` : "Send link please")}
                </span>
              </div>
            </div>

            {draft.triggerType === "COMMENT" &&
              draft.response.publicReply.enabled && (
                <div className="rounded-xl border border-white/15 bg-white/5 p-3 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#d6cae3] mb-1">
                    Public Comment Reply
                  </p>
                  <p>
                    {renderPreviewTemplate(
                      draft.response.publicReply.variants[0] || "Sent!"
                    )}
                  </p>
                </div>
              )}

            {draft.response.opening.enabled && (
              <div className="space-y-1.5">
                <div className="rounded-xl bg-white/10 p-3 space-y-2 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#ffd59b]">
                    Step 1 · Opening Gate
                  </p>
                  <p>{renderPreviewTemplate(draft.response.opening.text)}</p>
                  <div className="rounded-lg bg-white/20 px-3 py-1.5 text-center font-bold">
                    {draft.response.opening.buttonLabel || "Continue"}
                  </div>
                </div>
                <div className="flex justify-end">
                  <span className="rounded-full bg-[#3a3040] px-2.5 py-0.5 text-[10px] font-semibold text-[#e7dfe9]">
                    Tapped: {draft.response.opening.buttonLabel || "Continue"}
                  </span>
                </div>
              </div>
            )}

            {draft.response.followGate.enabled && (
              <div className="space-y-1.5">
                <div className="rounded-xl bg-white/10 p-3 space-y-2 text-xs">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#9ee8d3]">
                    Follow Gate Check
                  </p>
                  <p>{renderPreviewTemplate(draft.response.followGate.text)}</p>
                  <div className="rounded-lg bg-white/20 px-3 py-1.5 text-center font-bold">
                    {draft.response.followGate.buttonLabel || "I follow"}
                  </div>
                </div>
                <div className="flex justify-end">
                  <span className="rounded-full bg-[#3a3040] px-2.5 py-0.5 text-[10px] font-semibold text-[#e7dfe9]">
                    Verified follower &check;
                  </span>
                </div>
              </div>
            )}

            <div className="rounded-xl bg-[#fffdf8] p-3.5 text-[#211b29] space-y-2 text-xs">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#d44d22]">
                Final DM Payload
              </p>
              <p className="whitespace-pre-wrap leading-relaxed">
                {renderPreviewTemplate(draft.response.message.text) ||
                  "Enter your direct message text..."}
              </p>
              {draft.response.message.buttons.map((b, i) => {
                const tracked = trackedLinks.find((l) => l.position === i);
                return (
                  <div
                    key={i}
                    className="rounded-lg border border-[#dfd5c7] bg-[#f4efe7] px-3 py-1.5 text-center font-bold text-[#211b29]"
                  >
                    <span>{b.label || `Button ${i + 1}`}</span>
                    {tracked && (
                      <span className="block text-[10px] font-mono font-normal text-[#277a67]">
                        {tracked.shortPath}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {mode === "edit" && versions.length > 0 && (
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#211b29]">
                <History className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
                {messages.automations.builderVersionsHeading}
              </div>
              <ul className="space-y-1.5 max-h-56 overflow-y-auto text-[11px]">
                {versions.map((v) => (
                  <li
                    key={v.id}
                    className="flex items-center justify-between rounded-lg border border-[#eee6dc] bg-[#fff9f2] px-2.5 py-1.5"
                  >
                    <span className="font-bold text-[#211b29]">
                      v{v.versionNumber} · {v.postScope}
                    </span>
                    <span className="text-[#615767] tabular-nums">
                      {formatUtcDateTime(v.createdAt, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
