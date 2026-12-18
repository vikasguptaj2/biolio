import type { InstadmLocale } from "./types";

export const SUPPORTED_INSTADM_LOCALES: readonly InstadmLocale[] = ["en", "es"];

export const INSTADM_LOCALE_COOKIE = "biolio_instadm_locale";

export const INSTADM_LOCALE_LABELS: Record<InstadmLocale, string> = {
  en: "English",
  es: "Español",
};

export function isSupportedInstadmLocale(raw: unknown): raw is InstadmLocale {
  return raw === "en" || raw === "es";
}

export function normalizeInstadmLocale(raw: unknown): InstadmLocale {
  if (typeof raw !== "string") return "en";
  const clean = raw.trim().toLowerCase();
  if (clean === "es" || clean.startsWith("es-") || clean.startsWith("es_")) {
    return "es";
  }
  return "en";
}

export function parseStrictInstadmLocaleInput(raw: unknown): InstadmLocale | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().toLowerCase();
  if (clean === "en" || clean === "es") {
    return clean;
  }
  return null;
}

export function parseLocaleFromAcceptLanguage(
  header: string | null | undefined
): InstadmLocale {
  if (!header || typeof header !== "string") return "en";
  const parts = header
    .split(",")
    .map((segment) => {
      const [tagPart, qPart] = segment.trim().split(";");
      const tag = (tagPart || "").trim().toLowerCase();
      let q = 1;
      if (qPart && qPart.trim().startsWith("q=")) {
        const parsed = Number.parseFloat(qPart.trim().slice(2));
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
          q = parsed;
        }
      }
      return { tag, q };
    })
    .filter((item) => item.tag.length > 0 && item.q > 0)
    .sort((a, b) => b.q - a.q);

  for (const item of parts) {
    if (item.tag === "es" || item.tag.startsWith("es-")) {
      return "es";
    }
    if (item.tag === "en" || item.tag.startsWith("en-")) {
      return "en";
    }
  }
  return "en";
}

export function parseLocaleFromCookieHeader(
  cookieHeader: string | null | undefined
): InstadmLocale | null {
  if (!cookieHeader || typeof cookieHeader !== "string") return null;
  const prefix = `${INSTADM_LOCALE_COOKIE}=`;
  for (const entry of cookieHeader.split(";")) {
    const trimmed = entry.trim();
    if (!trimmed.startsWith(prefix)) continue;
    const rawVal = trimmed.slice(prefix.length);
    let decoded = rawVal;
    try {
      decoded = decodeURIComponent(rawVal);
    } catch {
      decoded = rawVal;
    }
    const strict = parseStrictInstadmLocaleInput(decoded);
    if (strict) return strict;
  }
  return null;
}

export function interpolateMessage(
  template: string,
  values?: Record<string, string | number | null | undefined>
): string {
  if (!values) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) return full;
    const val = values[key];
    return val === null || val === undefined ? "" : String(val);
  });
}

export function getIntlLocaleTag(locale: InstadmLocale): "en-US" | "es-419" {
  return locale === "es" ? "es-419" : "en-US";
}

export function translateErrorCode(
  code: string | null | undefined,
  codeMap: Record<string, string>,
  fallback: string
): string {
  if (!code) return fallback;
  const normalized = code.trim();
  if (Object.prototype.hasOwnProperty.call(codeMap, normalized)) {
    return codeMap[normalized];
  }
  return fallback;
}
