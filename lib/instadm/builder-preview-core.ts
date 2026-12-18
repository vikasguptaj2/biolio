/**
 * Pure client- and Node-test-safe helpers for the Biolio InstaDM Automations list
 * and visual Automation Builder (Unicode keyword matching mirror, template
 * preview renderer, draft client validator, and list filter/sort).
 *
 * Strictly zero `server-only`, zero Node builtins, zero runtime `@/` aliases.
 */

import type {
  AutomationDraft,
  AutomationDto,
  AutomationStatusDto,
  FieldValidationErrors,
} from "./automation-schemas";

export const AUTOMATION_PREVIEW_LIMITS = {
  keywordsPerAutomation: 20,
  keywordLength: 50,
  publicReplyVariants: 5,
  publicReplyLength: 300,
  dmTextLength: 640,
  dmButtons: 3,
  buttonLabelLength: 20,
  urlLength: 2000,
  mediaIdsPerAutomation: 20,
  automationNameLength: 80,
} as const;

const COMBINING_MARK_RE = new RegExp("\\p{M}", "u");
const LATIN_SCRIPT_RE = new RegExp("\\p{Script=Latin}", "u");
const NON_WORD_RE = new RegExp("[^\\p{L}\\p{N}\\p{M}]+", "gu");

function foldLatinAccents(text: string): string {
  let out = "";
  let previousIsLatin = false;
  for (const char of text.normalize("NFD")) {
    if (COMBINING_MARK_RE.test(char)) {
      if (!previousIsLatin) out += char;
      continue;
    }
    previousIsLatin = LATIN_SCRIPT_RE.test(char);
    out += char;
  }
  return out.normalize("NFC");
}

export function normalizeBuilderText(text: string): string {
  return foldLatinAccents(String(text || "").normalize("NFKC"))
    .toLowerCase()
    .replace(NON_WORD_RE, " ")
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface KeywordPreviewTestResult {
  hasInput: boolean;
  matches: boolean;
  mode: "KEYWORDS" | "ANYTHING";
  matchedKeyword: string | null;
}

export function testDraftKeywordMatch(
  draft: Pick<AutomationDraft, "matchMode" | "keywords" | "wholeWord">,
  sampleText: string
): KeywordPreviewTestResult {
  const trimmed = String(sampleText || "").trim();
  if (!trimmed) {
    return {
      hasInput: false,
      matches: false,
      mode: draft.matchMode,
      matchedKeyword: null,
    };
  }

  if (draft.matchMode === "ANYTHING") {
    return {
      hasInput: true,
      matches: true,
      mode: "ANYTHING",
      matchedKeyword: null,
    };
  }

  const haystack = normalizeBuilderText(trimmed);
  if (!haystack) {
    return {
      hasInput: true,
      matches: false,
      mode: "KEYWORDS",
      matchedKeyword: null,
    };
  }

  for (const kw of draft.keywords) {
    const needle = normalizeBuilderText(kw);
    if (!needle) continue;
    if (draft.wholeWord) {
      const pattern = new RegExp(
        `(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`,
        "u"
      );
      if (pattern.test(haystack)) {
        return {
          hasInput: true,
          matches: true,
          mode: "KEYWORDS",
          matchedKeyword: kw,
        };
      }
    } else if (haystack.includes(needle)) {
      return {
        hasInput: true,
        matches: true,
        mode: "KEYWORDS",
        matchedKeyword: kw,
      };
    }
  }

  return {
    hasInput: true,
    matches: false,
    mode: "KEYWORDS",
    matchedKeyword: null,
  };
}

export function renderPreviewTemplate(
  template: string,
  username = "ana.rios"
): string {
  const handle = `@${String(username || "ana.rios").replace(/^@+/, "")}`;
  return String(template || "")
    .replace(/@?\{username\}/g, handle)
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function isValidHttpOrHttpsUrl(raw: string): boolean {
  const trimmed = String(raw || "").trim();
  if (!trimmed || trimmed.length > AUTOMATION_PREVIEW_LIMITS.urlLength) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateAutomationDraftClient(
  draft: AutomationDraft
): FieldValidationErrors {
  const fields: FieldValidationErrors = {};
  const addError = (key: string, msg: string) => {
    if (!fields[key]) fields[key] = [];
    fields[key].push(msg);
  };

  const cleanName = draft.name.trim();
  if (!cleanName) {
    addError("name", "Enter a name for this automation.");
  } else if (cleanName.length > AUTOMATION_PREVIEW_LIMITS.automationNameLength) {
    addError(
      "name",
      `Automation name must be at most ${AUTOMATION_PREVIEW_LIMITS.automationNameLength} characters.`
    );
  }

  if (!draft.channelId.trim()) {
    addError("channelId", "Choose an Instagram account.");
  }

  if (draft.triggerType === "COMMENT") {
    if (draft.postScope === "SPECIFIC" && draft.mediaIds.length === 0) {
      addError("mediaIds", "Select at least one Instagram post or reel.");
    }
    if (draft.postScope === "BUFFER_POST" && !(draft.bufferPostId || "").trim()) {
      addError("bufferPostId", "Choose a scheduled Buffer post.");
    }
    if (draft.response.publicReply.enabled) {
      const cleanVariants = draft.response.publicReply.variants
        .map((v) => v.trim())
        .filter(Boolean);
      if (cleanVariants.length === 0) {
        addError(
          "response.publicReply.variants",
          "Add at least one public reply variant or turn off public replies."
        );
      }
    }
  }

  if (draft.matchMode === "KEYWORDS") {
    const cleanKeywords = draft.keywords.map((k) => k.trim()).filter(Boolean);
    if (cleanKeywords.length === 0) {
      addError(
        "keywords",
        "Add at least one keyword or switch matching to Match any message."
      );
    }
  }

  if (draft.response.opening.enabled) {
    if (!draft.response.opening.text.trim()) {
      addError("response.opening.text", "Enter the opening DM message prompt.");
    }
    if (!draft.response.opening.buttonLabel.trim()) {
      addError(
        "response.opening.buttonLabel",
        "Enter an opening button label (max 20 chars)."
      );
    } else if (
      draft.response.opening.buttonLabel.trim().length >
      AUTOMATION_PREVIEW_LIMITS.buttonLabelLength
    ) {
      addError(
        "response.opening.buttonLabel",
        "Opening button label cannot exceed 20 characters."
      );
    }
  }

  if (draft.response.followGate.enabled) {
    if (!draft.response.followGate.text.trim()) {
      addError("response.followGate.text", "Enter the follow-check message prompt.");
    }
    if (!draft.response.followGate.buttonLabel.trim()) {
      addError(
        "response.followGate.buttonLabel",
        "Enter a follow verification button label (max 20 chars)."
      );
    } else if (
      draft.response.followGate.buttonLabel.trim().length >
      AUTOMATION_PREVIEW_LIMITS.buttonLabelLength
    ) {
      addError(
        "response.followGate.buttonLabel",
        "Follow verification button label cannot exceed 20 characters."
      );
    }
  }

  if (!draft.response.message.text.trim()) {
    addError("response.message.text", "Enter the direct message text to send.");
  }

  draft.response.message.buttons.forEach((btn, idx) => {
    if (!btn.label.trim()) {
      addError(`response.message.buttons.${idx}.label`, `Button #${idx + 1} needs a label.`);
    } else if (
      btn.label.trim().length > AUTOMATION_PREVIEW_LIMITS.buttonLabelLength
    ) {
      addError(
        `response.message.buttons.${idx}.label`,
        `Button #${idx + 1} label must be 20 characters or fewer.`
      );
    }
    if (!isValidHttpOrHttpsUrl(btn.url)) {
      addError(
        `response.message.buttons.${idx}.url`,
        `Button #${idx + 1} needs a valid http:// or https:// destination URL.`
      );
    }
  });

  return fields;
}

export type AutomationSortKey =
  | "updated_desc"
  | "name_asc"
  | "sent_desc"
  | "clicks_desc";

export function filterAndSortAutomations(
  rules: AutomationDto[],
  options: {
    status: "ALL" | AutomationStatusDto;
    query: string;
    sort: AutomationSortKey;
    channelNamesById?: ReadonlyMap<string, string>;
  }
): AutomationDto[] {
  const q = normalizeBuilderText(options.query || "");
  const filtered = rules.filter((rule) => {
    if (options.status !== "ALL" && rule.status !== options.status) {
      return false;
    }
    if (!q) return true;
    const channelHandle = options.channelNamesById?.get(rule.channelId) || "";
    const searchable = normalizeBuilderText(
      [
        rule.name,
        channelHandle,
        rule.keywords.join(" "),
        rule.triggerType,
        rule.postScope,
      ].join(" ")
    );
    return searchable.includes(q);
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    switch (options.sort) {
      case "name_asc":
        return a.name.localeCompare(b.name, "en-US", { sensitivity: "base" });
      case "sent_desc":
        if (b.stats.sent !== a.stats.sent) return b.stats.sent - a.stats.sent;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      case "clicks_desc":
        if (b.stats.clicks !== a.stats.clicks) return b.stats.clicks - a.stats.clicks;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      case "updated_desc":
      default:
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    }
  });
  return sorted;
}
