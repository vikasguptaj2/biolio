"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Globe2, Lock, ShieldCheck } from "lucide-react";
import type { InstadmAccessSnapshot } from "@/lib/server/instadm/access";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";

export function InstadmPageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0 space-y-1.5">
        <h1 className="font-editorial text-2xl sm:text-3xl font-bold tracking-[-0.02em] text-[#211b29] break-words">
          {title}
        </h1>
        {subtitle && (
          <p className="max-w-2xl text-sm leading-relaxed text-[#615767]">
            {subtitle}
          </p>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {actions}
        </div>
      )}
    </header>
  );
}

export type InstadmStatusTone = "neutral" | "info" | "success" | "warn" | "danger";

const PILL_TONES: Record<InstadmStatusTone, string> = {
  neutral: "border-[#dfd5c7] bg-[#f4efe7] text-[#3a3040]",
  info: "border-[#d4c4ef] bg-[#f0eafa] text-[#433068]",
  success: "border-[#b5dfd2] bg-[#e4f1eb] text-[#175948]",
  warn: "border-[#e3c78d] bg-[#f8efd9] text-[#7a4b09]",
  danger: "border-[#efb4ae] bg-[#fce8df] text-[#98251a]",
};

export function InstadmStatusPill({
  tone = "neutral",
  children,
  testId,
}: {
  tone?: InstadmStatusTone;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide tabular-nums ${PILL_TONES[tone]}`}
    >
      {children}
    </span>
  );
}

export function InstadmOperatingModeBanner({
  snapshot,
}: {
  snapshot: InstadmAccessSnapshot;
}) {
  const { messages } = useInstadmI18n();

  if (snapshot.killswitchActive) {
    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-2xl border border-[#efb4ae] bg-[#fce8df] p-4 text-sm text-[#7f1d1d]"
      >
        <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-[#b42318]" aria-hidden="true" />
        <div>
          <p className="font-bold">{messages.shell.modeKillswitchBannerTitle}</p>
          <p className="mt-1 text-xs leading-relaxed">
            {snapshot.denialReason || messages.shell.modeKillswitchBannerBody}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.activeWorkspace?.instadmPaused) {
    return (
      <div
        role="alert"
        className="flex items-start gap-3 rounded-2xl border border-[#e3c78d] bg-[#f8efd9] p-4 text-sm text-[#573e09]"
      >
        <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5 text-[#8a5d0a]" aria-hidden="true" />
        <div>
          <p className="font-bold">{messages.shell.modePausedBannerTitle}</p>
          <p className="mt-1 text-xs leading-relaxed">
            {snapshot.activeWorkspace.instadmPausedReason ||
              messages.shell.modePausedBannerBody}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.mode === "SANDBOX") {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-[#e3c78d] bg-[#fdf4df] p-4 text-sm text-[#573e09]"
      >
        <ShieldCheck className="h-5 w-5 shrink-0 mt-0.5 text-[#8a5d0a]" aria-hidden="true" />
        <div>
          <p className="font-bold">{messages.shell.modeSandboxBannerTitle}</p>
          <p className="mt-1 text-xs leading-relaxed">
            {messages.shell.modeSandboxBannerBody}
          </p>
        </div>
      </div>
    );
  }

  if (snapshot.mode === "DISABLED") {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-2xl border border-[#ddd4c8] bg-[#fffdf8] p-4 text-sm text-[#3d3440]"
      >
        <Lock className="h-5 w-5 shrink-0 mt-0.5 text-[#6b606e]" aria-hidden="true" />
        <div>
          <p className="font-bold">{messages.shell.modeDisabledBannerTitle}</p>
          <p className="mt-1 text-xs leading-relaxed">
            {snapshot.denialReason || messages.shell.modeDisabledBannerBody}
          </p>
        </div>
      </div>
    );
  }

  return null;
}

const KPI_ACCENTS: Record<"ink" | "green" | "orange" | "danger", string> = {
  ink: "text-[#211b29]",
  green: "text-[#277a67]",
  orange: "text-[#d44d22]",
  danger: "text-[#b42318]",
};

export function InstadmKpiCard({
  label,
  value,
  meta,
  accent = "ink",
  icon,
}: {
  label: string;
  value: number | string;
  meta?: string;
  accent?: "ink" | "green" | "orange" | "danger";
  icon?: ReactNode;
}) {
  return (
    <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-4 transition-colors duration-150">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-[#615767]">
          {label}
        </p>
        {icon && <span className="text-[#7c727e]">{icon}</span>}
      </div>
      <p className={`mt-1.5 text-2xl font-extrabold tabular-nums ${KPI_ACCENTS[accent]}`}>
        {value}
      </p>
      {meta && (
        <p className="mt-1 text-[11px] text-[#6b606e] tabular-nums">{meta}</p>
      )}
    </div>
  );
}

export function InstadmEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center space-y-3">
      {icon && (
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-[#eee6dc] bg-[#f4efe7] text-[#3a3040]">
          {icon}
        </div>
      )}
      <div className="space-y-1 max-w-md mx-auto">
        <h2 className="font-editorial text-xl font-bold text-[#211b29]">{title}</h2>
        <p className="text-xs leading-relaxed text-[#615767]">{description}</p>
      </div>
      {action && <div className="pt-1 flex justify-center">{action}</div>}
    </section>
  );
}

export function InstadmLocaleSwitcher() {
  const hydrated = useIsHydrated();
  const { locale, messages, updatingLocale, localeError, setLocale } =
    useInstadmI18n();

  return (
    <div className="flex flex-col items-end gap-1">
      <div
        role="group"
        aria-label={messages.common.languageLabel}
        className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-[#fffdf8] p-0.5 text-xs"
      >
        <Globe2
          className="ml-1.5 h-3.5 w-3.5 text-[#6b606e] shrink-0"
          aria-hidden="true"
        />
        <button
          type="button"
          data-testid="instadm-locale-en"
          aria-pressed={locale === "en"}
          disabled={!hydrated || updatingLocale}
          onClick={() => void setLocale("en")}
          className={`rounded-md px-2 py-1 text-[11px] font-bold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer ${
            locale === "en"
              ? "bg-[#211b29] text-white"
              : "text-[#3a3040] hover:bg-[#f4efe7]"
          }`}
        >
          EN
        </button>
        <button
          type="button"
          data-testid="instadm-locale-es"
          aria-pressed={locale === "es"}
          disabled={!hydrated || updatingLocale}
          onClick={() => void setLocale("es")}
          className={`rounded-md px-2 py-1 text-[11px] font-bold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#211b29] cursor-pointer ${
            locale === "es"
              ? "bg-[#211b29] text-white"
              : "text-[#3a3040] hover:bg-[#f4efe7]"
          }`}
        >
          ES
        </button>
      </div>
      {localeError && (
        <p role="alert" className="text-[11px] text-[#98251a]">
          {localeError}
        </p>
      )}
    </div>
  );
}
