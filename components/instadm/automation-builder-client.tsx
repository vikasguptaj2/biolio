"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  History,
  Link2,
  Pause,
  Play,
  Plus,
  Send,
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
import type { InstagramAccountDto } from "@/lib/server/instadm/accounts/service";
import type { InstagramMediaItem } from "@/lib/server/instadm/providers/types";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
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
}

function previewText(template: string): string {
  return (template || "")
    .replace(/\{username\}/g, "@creator_fan")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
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
}: BuilderProps) {
  const router = useRouter();
  const hydrated = useIsHydrated();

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
    return emptyAutomationDraft({
      channelId: chosenChannel,
      bufferPostId: defaultBufferPostId,
      triggerType: "COMMENT",
    });
  });

  const [keywordInput, setKeywordInput] = useState("");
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

  const selectedChannel = useMemo(
    () => accounts.find((a) => a.id === draft.channelId) ?? null,
    [accounts, draft.channelId]
  );

  const loadChannelMedia = useCallback(
    async (channelId: string) => {
      if (!channelId) return;
      const seq = ++mediaReqSeq.current;
      setLoadingMedia(true);
      try {
        const res = await fetch(
          `/api/instagram/accounts/${encodeURIComponent(channelId)}/media?workspaceId=${encodeURIComponent(workspaceId)}&limit=18`
        );
        const body = (await res.json()) as { media?: InstagramMediaItem[] };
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
        `/api/instadm/integrations/buffer/posts?view=scheduled&workspaceId=${encodeURIComponent(workspaceId)}`
      );
      const body = (await res.json()) as { posts?: BufferPostDto[] };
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
    if (draft.triggerType === "COMMENT" && draft.postScope === "SPECIFIC" && draft.channelId) {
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

  async function handleSave(intent: "DRAFT" | "ACTIVE" | "UPDATE") {
    if (!canWrite) return;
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
      setBanner({ type: "success", text: "Automation saved and new rule version recorded." });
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Link
            href="/dashboard/automation/automations"
            className="inline-flex items-center gap-1 text-xs font-bold text-[#5b506b] hover:text-[#211b29]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to automations
          </Link>
          <h1 className="font-editorial text-3xl font-bold text-[#211b29]">
            {mode === "create"
              ? "New automation"
              : automation?.name || "Edit automation"}
          </h1>
        </div>

        {mode === "edit" && automation && canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!hydrated || statusBusy}
              onClick={() => void handleToggleStatus()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-white px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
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
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#d6ccbe] bg-white px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              Duplicate
            </button>
            {!confirmDelete ? (
              <button
                type="button"
                disabled={!hydrated || statusBusy}
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete
              </button>
            ) : (
              <button
                type="button"
                disabled={!hydrated || statusBusy}
                onClick={() => void handleDelete()}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700"
              >
                Confirm delete
              </button>
            )}
          </div>
        )}
      </div>

      {banner && (
        <div
          role="alert"
          className={`rounded-xl border p-3 text-xs font-semibold ${
            banner.type === "error"
              ? "border-red-200 bg-red-50 text-red-900"
              : banner.type === "success"
                ? "border-[#b5dfd2] bg-[#e9f7f2] text-[#175948]"
                : "border-[#dcd2c5] bg-[#fffdf8] text-[#211b29]"
          }`}
        >
          {banner.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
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
                  className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-sm text-[#211b29]"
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
                  className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-sm text-[#211b29]"
                >
                  <option value="">Select Instagram account...</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      @{acc.username} ({acc.providerMode})
                    </option>
                  ))}
                </select>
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
                  disabled={!hydrated}
                  onClick={() => setDraft((p) => ({ ...p, triggerType: tt }))}
                  className={`rounded-xl border p-3 text-left transition ${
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
                  <p className="mt-0.5 text-[11px] text-[#6b606e]">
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
                      disabled={!hydrated}
                      onClick={() =>
                        setDraft((p) => ({ ...p, postScope: scopeKey }))
                      }
                      className={`rounded-lg border px-2.5 py-2 text-xs font-bold ${
                        draft.postScope === scopeKey
                          ? "border-[#211b29] bg-[#211b29] text-white"
                          : "border-[#dfd5c7] bg-white text-[#211b29]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {draft.postScope === "SPECIFIC" && (
                  <div className="space-y-2 rounded-xl border border-[#eee6dc] bg-[#faf7f2] p-3">
                    <p className="text-xs font-bold text-[#211b29]">
                      Select posts ({draft.mediaIds.length}/
                      {AUTOMATION_FIELD_LIMITS.mediaIdsPerAutomation})
                    </p>
                    {loadingMedia ? (
                      <p className="text-xs text-[#6b606e]">Loading channel media...</p>
                    ) : channelMedia.length === 0 ? (
                      <p className="text-xs text-[#6b606e]">
                        No cached posts found for @{selectedChannel?.username || "account"}. Visit Accounts → Media to sync.
                      </p>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-60 overflow-y-auto">
                        {channelMedia.map((m) => {
                          const picked = draft.mediaIds.includes(m.id);
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => toggleMediaSelection(m.id)}
                              className={`flex items-start gap-2 rounded-lg border p-2 text-left text-[11px] ${
                                picked
                                  ? "border-[#277a67] bg-[#e9f7f2]"
                                  : "border-[#dfd5c7] bg-white"
                              }`}
                            >
                              <Check
                                className={`h-3.5 w-3.5 shrink-0 mt-0.5 ${
                                  picked ? "text-[#277a67]" : "text-transparent"
                                }`}
                                aria-hidden="true"
                              />
                              <span className="line-clamp-2 font-semibold text-[#211b29]">
                                {m.caption || m.id}
                              </span>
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
                  <p className="rounded-lg border border-[#e5dcd1] bg-[#faf7f2] px-3 py-2 text-xs text-[#5b506b]">
                    {automation.scopeResolvedAt
                      ? `Bound to media ${automation.mediaIds.join(", ")} on ${formatUtcDateTime(automation.scopeResolvedAt)}.`
                      : automation.armedAt
                        ? `Armed since ${formatUtcDateTime(automation.armedAt)} — waiting for first new post.`
                        : "Will arm automatically once activated."}
                  </p>
                )}

                {draft.postScope === "BUFFER_POST" && (
                  <div className="space-y-2 rounded-xl border border-[#eee6dc] bg-[#faf7f2] p-3">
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
                      <p className="text-xs text-[#6b606e]">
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
                  disabled={!hydrated}
                  onClick={() => setDraft((p) => ({ ...p, matchMode: mm }))}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-bold ${
                    draft.matchMode === mm
                      ? "border-[#211b29] bg-[#211b29] text-white"
                      : "border-[#dfd5c7] bg-white text-[#211b29]"
                  }`}
                >
                  {mm === "KEYWORDS" ? "Specific keywords" : "Match any message"}
                </button>
              ))}
            </div>

            {draft.matchMode === "KEYWORDS" && (
              <div className="space-y-2">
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
                    className="rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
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
                          className="text-[#6b606e] hover:text-red-700"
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
                              e.target.checked && p.response.publicReply.variants.length === 0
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
                                variants: p.response.publicReply.variants.map((v, i) =>
                                  i === idx ? e.target.value : v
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
                                  variants: p.response.publicReply.variants.filter(
                                    (_, i) => i !== idx
                                  ),
                                },
                              },
                            }))
                          }
                          className="rounded-lg border border-[#d6ccbe] px-2.5 text-xs text-red-700"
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
                              variants: [...p.response.publicReply.variants, ""],
                            },
                          },
                        }))
                      }
                      className="text-xs font-bold text-[#d44d22] hover:underline"
                    >
                      + Add reply variant
                    </button>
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

            {/* Opening Gate */}
            <div className="rounded-xl border border-[#eee6dc] bg-[#faf7f2] p-3.5 space-y-2.5">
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
                              e.target.checked && !p.response.opening.buttonLabel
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
                          opening: { ...p.response.opening, text: e.target.value },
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
            </div>

            {/* Follow Gate */}
            <div className="rounded-xl border border-[#eee6dc] bg-[#faf7f2] p-3.5 space-y-2.5">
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
                              e.target.checked && !p.response.followGate.buttonLabel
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
            </div>
          </section>

          {/* 6. Direct Message & Tracked Buttons */}
          <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-editorial text-lg font-bold text-[#211b29]">
                Final DM message &amp; tracked link buttons
              </h2>
              <span className="text-[11px] font-mono text-[#6b606e]">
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
                className="w-full rounded-lg border border-[#d6ccbe] bg-white px-3 py-2 text-sm text-[#211b29]"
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
                    className="inline-flex items-center gap-1 text-xs font-bold text-[#d44d22] hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add link button
                  </button>
                )}
              </div>

              {draft.response.message.buttons.map((btn, idx) => {
                const tracked = trackedLinks.find((l) => l.position === idx);
                return (
                  <div
                    key={idx}
                    className="rounded-xl border border-[#eee6dc] bg-[#faf7f2] p-3 space-y-2"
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
                    <div className="flex items-center justify-between text-[11px] text-[#6b606e]">
                      <span>
                        {tracked ? (
                          <span
                            data-testid={`tracked-link-${idx}`}
                            data-slug={tracked.slug}
                            className="inline-flex items-center gap-1 font-mono text-[#277a67]"
                          >
                            <Link2 className="h-3 w-3" aria-hidden="true" />
                            Short link: {tracked.shortPath}
                          </span>
                        ) : (
                          "Tracked /l/<slug> link generated automatically on save."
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
                        className="font-bold text-red-700 hover:underline"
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
                      className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden="true" />
                      {saving ? "Saving..." : "Save & activate"}
                    </button>
                    <button
                      type="button"
                      disabled={!hydrated || saving}
                      onClick={() => void handleSave("DRAFT")}
                      className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] disabled:opacity-50"
                    >
                      Save as draft
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={!hydrated || saving}
                    onClick={() => void handleSave("UPDATE")}
                    className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e15c31] disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" aria-hidden="true" />
                    {saving ? "Saving..." : "Save changes"}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Live DM Preview & Immutable Versions Column */}
        <aside className="space-y-4">
          <div className="rounded-2xl border border-[#e5dcd1] bg-[#211b29] p-5 text-white space-y-4">
            <div className="flex items-center justify-between text-xs text-[#cbbdd9]">
              <span className="font-bold uppercase tracking-wider">Live DM Preview</span>
              <span>@{selectedChannel?.username || "your_account"}</span>
            </div>

            {draft.triggerType === "COMMENT" && draft.response.publicReply.enabled && (
              <div className="rounded-xl border border-white/10 bg-white/5 p-3 text-xs">
                <p className="text-[10px] uppercase tracking-wider text-[#cbbdd9] mb-1">
                  Public Comment Reply
                </p>
                <p>{previewText(draft.response.publicReply.variants[0] || "Sent!")}</p>
              </div>
            )}

            {draft.response.opening.enabled && (
              <div className="rounded-xl bg-white/10 p-3 space-y-2 text-xs">
                <p className="text-[10px] uppercase tracking-wider text-[#ffd59b]">
                  Step 1 · Opening Gate
                </p>
                <p>{previewText(draft.response.opening.text)}</p>
                <div className="rounded-lg bg-white/20 px-3 py-1.5 text-center font-bold">
                  {draft.response.opening.buttonLabel || "Continue"}
                </div>
              </div>
            )}

            {draft.response.followGate.enabled && (
              <div className="rounded-xl bg-white/10 p-3 space-y-2 text-xs">
                <p className="text-[10px] uppercase tracking-wider text-[#9ee8d3]">
                  Follow Gate Check
                </p>
                <p>{previewText(draft.response.followGate.text)}</p>
                <div className="rounded-lg bg-white/20 px-3 py-1.5 text-center font-bold">
                  {draft.response.followGate.buttonLabel || "I follow"}
                </div>
              </div>
            )}

            <div className="rounded-xl bg-[#fffdf8] p-3.5 text-[#211b29] space-y-2 text-xs">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#d44d22]">
                Final DM Payload
              </p>
              <p className="whitespace-pre-wrap">
                {previewText(draft.response.message.text) ||
                  "Enter your direct message text..."}
              </p>
              {draft.response.message.buttons.map((b, i) => (
                <div
                  key={i}
                  className="rounded-lg border border-[#dfd5c7] bg-[#f6f1e9] px-3 py-1.5 text-center font-bold text-[#211b29]"
                >
                  {b.label || `Button ${i + 1}`}
                </div>
              ))}
            </div>
          </div>

          {mode === "edit" && versions.length > 0 && (
            <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#211b29]">
                <History className="h-3.5 w-3.5 text-[#d44d22]" aria-hidden="true" />
                Immutable Rule Versions
              </div>
              <ul className="space-y-1.5 max-h-56 overflow-y-auto text-[11px]">
                {versions.map((v) => (
                  <li
                    key={v.id}
                    className="flex items-center justify-between rounded-lg border border-[#eee6dc] bg-[#faf7f2] px-2.5 py-1.5"
                  >
                    <span className="font-bold text-[#211b29]">
                      v{v.versionNumber} · {v.postScope}
                    </span>
                    <span className="text-[#6b606e]">
                      {formatUtcDateTime(v.createdAt)}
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
