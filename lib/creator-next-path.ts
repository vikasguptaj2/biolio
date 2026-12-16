const INVITE_PATH_REGEX = /^\/invite\/[A-Za-z0-9_-]{16,128}$/;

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
    if (
      /[\\\\\x00-\x1f\x7f]/.test(decoded) ||
      decoded.includes("://") ||
      path.startsWith("//") ||
      path.split("/").some((part) => part === "." || part === "..")
    ) {
      return "/dashboard";
    }
    const url = new URL(trimmed, "https://biolio.site");
    if (url.origin !== "https://biolio.site") return "/dashboard";
    const allowed =
      url.pathname === "/dashboard" ||
      url.pathname.startsWith("/dashboard/") ||
      ["/onboarding", "/auth/reset-password", "/reset-password", "/auth/mfa"].includes(
        url.pathname
      ) ||
      INVITE_PATH_REGEX.test(url.pathname);
    return allowed ? url.pathname + url.search : "/dashboard";
  } catch {
    return "/dashboard";
  }
}

export function creatorDestinationCore(
  safeNext: string,
  hasWorkspace: boolean,
  resolveTemplateId?: (rawTemplate: string | null) => string
): string {
  const basePath = safeNext.split(/[?#]/, 1)[0];
  if (INVITE_PATH_REGEX.test(basePath) || basePath === "/auth/mfa") {
    return safeNext;
  }
  const onboarding = safeNext === "/onboarding" || safeNext.startsWith("/onboarding?");
  if (!hasWorkspace) return onboarding ? safeNext : "/onboarding";
  if (!onboarding) return safeNext;
  const requested = new URL(safeNext, "https://biolio.site").searchParams.get("template");
  const resolved = resolveTemplateId ? resolveTemplateId(requested) : requested || "atelier";
  return requested ? `/dashboard/bio?template=${resolved}` : "/dashboard/bio";
}
