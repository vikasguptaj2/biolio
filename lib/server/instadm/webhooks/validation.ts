export type ParsedWebhookJsonResult =
  | {
      ok: true;
      body: Record<string, unknown>;
    }
  | {
      ok: false;
      status: 400;
      code: "INVALID_JSON" | "INVALID_ENVELOPE";
      message: string;
    };

/**
 * Parses a verified webhook JSON payload cleanly into a non-array JSON object
 * with top-level structural checks.
 */
export function parseBoundedWebhookJson(rawText: string): ParsedWebhookJsonResult {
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

  return { ok: true, body: obj };
}
