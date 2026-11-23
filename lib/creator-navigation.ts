import { resolveBioTemplate } from "@/lib/design-tokens";

export function sanitizeNextPath(rawNext: string | null): string {
  if (!rawNext || typeof rawNext !== "string") return "/dashboard";
  const trimmed = rawNext.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 200 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("://") ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return "/dashboard";
  }

  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    return "/dashboard";
  }

  if (
    decoded.startsWith("//") ||
    decoded.startsWith("/\\") ||
    decoded.includes("://")
  ) {
    return "/dashboard";
  }

  const allowedPrefixes = [
    "/dashboard",
    "/onboarding",
    "/auth/reset-password",
    "/reset-password",
  ];
  const isAllowed = allowedPrefixes.some(
    (prefix) =>
      trimmed === prefix ||
      trimmed.startsWith(`${prefix}/`) ||
      trimmed.startsWith(`${prefix}?`)
  );

  return isAllowed ? trimmed : "/dashboard";
}

export function creatorDestination(safeNext: string, hasWorkspace: boolean): string {
  const onboarding = safeNext === "/onboarding" || safeNext.startsWith("/onboarding?");
  if (!hasWorkspace) return onboarding ? safeNext : "/onboarding";
  if (!onboarding) return safeNext;
  const requested = new URL(safeNext, "https://biolio.site").searchParams.get("template");
  return requested ? `/dashboard/bio?template=${resolveBioTemplate(requested).id}` : "/dashboard/bio";
}
