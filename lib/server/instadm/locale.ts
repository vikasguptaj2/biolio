import "server-only";
import { cookies, headers } from "next/headers";
import {
  INSTADM_LOCALE_COOKIE,
  normalizeInstadmLocale,
  parseLocaleFromAcceptLanguage,
  parseStrictInstadmLocaleInput,
  type InstadmLocale,
} from "@/lib/instadm/i18n";

/**
 * Resolves the creator's active InstaDM locale without URL path prefixes:
 * 1. Explicit cookie (`biolio_instadm_locale`) updated on language switch
 * 2. Persisted `user_profiles.locale` from Postgres session context
 * 3. `Accept-Language` negotiation (`en` | `es`)
 */
export async function resolveCreatorInstadmLocale(
  profileLocale?: string | null
): Promise<InstadmLocale> {
  try {
    const cookieStore = await cookies();
    const fromCookie = parseStrictInstadmLocaleInput(
      cookieStore.get(INSTADM_LOCALE_COOKIE)?.value
    );
    if (fromCookie) {
      return fromCookie;
    }
  } catch {
    // Non-request context falls back to profile or Accept-Language
  }

  if (profileLocale && profileLocale.trim() !== "") {
    return normalizeInstadmLocale(profileLocale);
  }

  try {
    const reqHeaders = await headers();
    return parseLocaleFromAcceptLanguage(reqHeaders.get("accept-language"));
  } catch {
    return "en";
  }
}
