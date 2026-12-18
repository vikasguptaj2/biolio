import type { InstadmLocale, InstadmMessages } from "./types";
import { INSTADM_MESSAGES_EN } from "./en";
import { INSTADM_MESSAGES_ES } from "./es";
import {
  getIntlLocaleTag,
  INSTADM_LOCALE_COOKIE,
  INSTADM_LOCALE_LABELS,
  interpolateMessage,
  isSupportedInstadmLocale,
  normalizeInstadmLocale,
  parseLocaleFromAcceptLanguage,
  parseLocaleFromCookieHeader,
  parseStrictInstadmLocaleInput,
  SUPPORTED_INSTADM_LOCALES,
  translateErrorCode,
} from "./core";

const DICTIONARIES: Record<InstadmLocale, InstadmMessages> = {
  en: INSTADM_MESSAGES_EN,
  es: INSTADM_MESSAGES_ES,
};

export function getInstadmMessages(locale: InstadmLocale): InstadmMessages {
  return locale === "es" ? DICTIONARIES.es : DICTIONARIES.en;
}

export {
  getIntlLocaleTag,
  INSTADM_LOCALE_COOKIE,
  INSTADM_LOCALE_LABELS,
  interpolateMessage,
  isSupportedInstadmLocale,
  normalizeInstadmLocale,
  parseLocaleFromAcceptLanguage,
  parseLocaleFromCookieHeader,
  parseStrictInstadmLocaleInput,
  SUPPORTED_INSTADM_LOCALES,
  translateErrorCode,
};

export type { InstadmLocale, InstadmMessages };
