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
    const altWwwHost = url.hostname.startsWith("www.") ? url.hostname.slice(4) : `www.${url.hostname}`;
    return allowed.some(value => {
      if (!value) return false;
      try {
        const candidate = new URL(value.trim());
        if (candidate.origin === url.origin) return true;
        return candidate.protocol === url.protocol && candidate.port === url.port && candidate.hostname === altWwwHost;
      } catch {
        return false;
      }
    });
  } catch { return false; }
}

export function continuationPath(safeNext: string) {
  return "/auth/continue?next=" + encodeURIComponent(safeNext);
}
