const DEFAULT_MAX_TOTAL_ENTRIES = 1000;
const DEFAULT_MAX_TOTAL_ITEMS = 2500;

export type ParsedWebhookJsonResult =
  | {
      ok: true;
      body: Record<string, unknown>;
    }
  | {
      ok: false;
      status: 400 | 413;
      code: "INVALID_JSON" | "INVALID_ENVELOPE" | "WEBHOOK_BATCH_TOO_LARGE";
      message: string;
    };

export interface WebhookJsonBoundsOptions {
  maxTotalEntries?: number;
  maxTotalItems?: number;
}

/**
 * Parses a verified webhook JSON payload cleanly into a non-array JSON object
 * with top-level structural checks and bounded batch ceilings so oversized
 * entry/item batches are rejected explicitly (HTTP 413) instead of truncated.
 */
export function parseBoundedWebhookJson(
  rawText: string,
  options?: WebhookJsonBoundsOptions
): ParsedWebhookJsonResult {
  if (!rawText || !rawText.trim()) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      message: "Webhook request body cannot be empty.",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      message: "Webhook request body must be valid JSON.",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ENVELOPE",
      message: "Webhook payload root must be a JSON object.",
    };
  }

  const obj = parsed as Record<string, unknown>;
  if ("object" in obj && typeof obj.object !== "string") {
    return {
      ok: false,
      status: 400,
      code: "INVALID_ENVELOPE",
      message: "Webhook envelope 'object' field must be a string.",
    };
  }

  const maxTotalEntries = Math.max(options?.maxTotalEntries ?? DEFAULT_MAX_TOTAL_ENTRIES, 1);
  const maxTotalItems = Math.max(options?.maxTotalItems ?? DEFAULT_MAX_TOTAL_ITEMS, 1);

  if (Array.isArray(obj.entry)) {
    if (obj.entry.length > maxTotalEntries) {
      return {
        ok: false,
        status: 413,
        code: "WEBHOOK_BATCH_TOO_LARGE",
        message: `Webhook batch exceeds maximum entry ceiling (${obj.entry.length} > ${maxTotalEntries}).`,
      };
    }

    let totalItems = 0;
    for (const rawEntry of obj.entry) {
      if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
        continue;
      }
      const rec = rawEntry as Record<string, unknown>;
      if (Array.isArray(rec.changes)) totalItems += rec.changes.length;
      if (Array.isArray(rec.messaging)) totalItems += rec.messaging.length;
      if (totalItems > maxTotalItems) {
        return {
          ok: false,
          status: 413,
          code: "WEBHOOK_BATCH_TOO_LARGE",
          message: `Webhook batch exceeds maximum item ceiling (> ${maxTotalItems}).`,
        };
      }
    }
  }

  return { ok: true, body: obj };
}
