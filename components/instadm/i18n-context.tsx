"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import {
  getInstadmMessages,
  INSTADM_LOCALE_COOKIE,
  interpolateMessage,
  translateErrorCode,
  type InstadmLocale,
  type InstadmMessages,
} from "@/lib/instadm/i18n";

interface InstadmI18nContextValue {
  locale: InstadmLocale;
  messages: InstadmMessages;
  updatingLocale: boolean;
  localeError: string | null;
  setLocale: (next: InstadmLocale) => Promise<void>;
  clearLocaleError: () => void;
  t: (
    template: string,
    vars?: Record<string, string | number | null | undefined>
  ) => string;
  errorText: (code: string | null | undefined, fallback?: string) => string;
}

const DEFAULT_MESSAGES = getInstadmMessages("en");

const InstadmI18nContext = createContext<InstadmI18nContextValue>({
  locale: "en",
  messages: DEFAULT_MESSAGES,
  updatingLocale: false,
  localeError: null,
  setLocale: async () => {},
  clearLocaleError: () => {},
  t: (template, vars) => interpolateMessage(template, vars),
  errorText: (code, fallback) =>
    translateErrorCode(
      code,
      DEFAULT_MESSAGES.errors.codes,
      fallback || DEFAULT_MESSAGES.errors.generic
    ),
});

export function InstadmI18nProvider({
  initialLocale = "en",
  children,
}: {
  initialLocale?: InstadmLocale;
  children: ReactNode;
}) {
  const router = useRouter();
  const [locale, setLocaleState] = useState<InstadmLocale>(initialLocale);
  const [updatingLocale, setUpdatingLocale] = useState(false);
  const [localeError, setLocaleError] = useState<string | null>(null);

  const messages = useMemo(() => getInstadmMessages(locale), [locale]);

  const setLocale = useCallback(
    async (next: InstadmLocale) => {
      if (next === locale || updatingLocale) return;
      const previous = locale;
      setUpdatingLocale(true);
      setLocaleError(null);
      setLocaleState(next);

      try {
        const res = await fetch("/api/creator/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locale: next }),
        });
        if (!res.ok) {
          setLocaleState(previous);
          setLocaleError(getInstadmMessages(previous).shell.languageUpdateFailed);
          return;
        }
        if (typeof document !== "undefined") {
          document.cookie = `${INSTADM_LOCALE_COOKIE}=${encodeURIComponent(
            next
          )}; Path=/; Max-Age=31536000; SameSite=Lax`;
        }
        router.refresh();
      } catch {
        setLocaleState(previous);
        setLocaleError(getInstadmMessages(previous).shell.languageUpdateFailed);
      } finally {
        setUpdatingLocale(false);
      }
    },
    [locale, router, updatingLocale]
  );

  const value = useMemo<InstadmI18nContextValue>(
    () => ({
      locale,
      messages,
      updatingLocale,
      localeError,
      setLocale,
      clearLocaleError: () => setLocaleError(null),
      t: (template, vars) => interpolateMessage(template, vars),
      errorText: (code, fallback) =>
        translateErrorCode(
          code,
          messages.errors.codes,
          fallback || messages.errors.generic
        ),
    }),
    [locale, messages, updatingLocale, localeError, setLocale]
  );

  return (
    <InstadmI18nContext.Provider value={value}>
      {children}
    </InstadmI18nContext.Provider>
  );
}

export function useInstadmI18n(): InstadmI18nContextValue {
  return useContext(InstadmI18nContext);
}
