/** Used by the proxy and the session resolver so provider outages keep the session. */
export function authTemporarilyUnavailable(error: { name?: string; status?: number } | null | undefined) {
  if (!error) return false;
  if (error.name === "AuthSessionMissingError") return false;
  return error.name === "AuthRetryableFetchError" || !error.status || error.status >= 500 || error.status === 429;
}

export function creatorAuthOriginAllowed(origin: string, allowed: readonly (string | undefined)[], local: boolean) {
  try {
    const url = new URL(origin);
    if (local && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && ["http:", "https:"].includes(url.protocol)) return true;
    return allowed.some(value => {
      if (!value) return false;
      try { return new URL(value.trim()).origin === url.origin; } catch { return false; }
    });
  } catch { return false; }
}

export function continuationPath(safeNext: string) {
  return "/auth/continue?next=" + encodeURIComponent(safeNext);
}
