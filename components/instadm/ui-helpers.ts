"use client";

export function formatUtcDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "—";
  return (
    new Date(ms).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "UTC",
    }) + " UTC"
  );
}

export function formatUtcShortDate(isoDateOrTs: string | null | undefined): string {
  if (!isoDateOrTs) return "—";
  const normalized =
    /^\d{4}-\d{2}-\d{2}$/.test(isoDateOrTs)
      ? `${isoDateOrTs}T00:00:00.000Z`
      : isoDateOrTs;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return isoDateOrTs;
  return new Date(ms).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export interface ParsedApiError {
  text: string;
  code: string | null;
  fields: Record<string, string[]>;
}

export function extractApiError(
  body: unknown,
  fallback: string
): ParsedApiError {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { text: fallback, code: null, fields: {} };
  }
  const obj = body as Record<string, unknown>;
  const errObj =
    obj.error && typeof obj.error === "object" && !Array.isArray(obj.error)
      ? (obj.error as Record<string, unknown>)
      : obj;

  const message =
    typeof errObj.message === "string" && errObj.message.trim()
      ? errObj.message.trim()
      : fallback;
  const code =
    typeof errObj.code === "string" && errObj.code.trim()
      ? errObj.code.trim()
      : null;

  const fields: Record<string, string[]> = {};
  if (
    errObj.fields &&
    typeof errObj.fields === "object" &&
    !Array.isArray(errObj.fields)
  ) {
    for (const [k, v] of Object.entries(
      errObj.fields as Record<string, unknown>
    )) {
      if (Array.isArray(v)) {
        fields[k] = v.map((item) => String(item));
      }
    }
  }

  return { text: message, code, fields };
}
