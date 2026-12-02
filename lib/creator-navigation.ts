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

  try {
    const decoded = decodeURIComponent(trimmed);
    const path = decoded.split(/[?#]/, 1)[0];
    if (/[\\\\\x00-\x1f\x7f]/.test(decoded) || decoded.includes("://") || path.startsWith("//") || path.split("/").some(part => part === "." || part === "..")) return "/dashboard";
    const url = new URL(trimmed, "https://biolio.site");
    if (url.origin !== "https://biolio.site") return "/dashboard";
    const allowed = url.pathname === "/dashboard" || url.pathname.startsWith("/dashboard/") ||
      ["/onboarding", "/auth/reset-password", "/reset-password"].includes(url.pathname);
    return allowed ? url.pathname + url.search : "/dashboard";
  } catch { return "/dashboard"; }
}

export function creatorDestination(safeNext: string, hasWorkspace: boolean): string {
  const onboarding = safeNext === "/onboarding" || safeNext.startsWith("/onboarding?");
  if (!hasWorkspace) return onboarding ? safeNext : "/onboarding";
  if (!onboarding) return safeNext;
  const requested = new URL(safeNext, "https://biolio.site").searchParams.get("template");
  return requested ? `/dashboard/bio?template=${resolveBioTemplate(requested).id}` : "/dashboard/bio";
}
