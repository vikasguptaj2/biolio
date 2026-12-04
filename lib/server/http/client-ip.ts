const IPV4_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_REGEX = /^[0-9a-f:]{2,45}$/i;

function normalizeIpCandidate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let candidate = raw.trim();
  if (!candidate || candidate.length > 64) return null;

  // Strip IPv6 brackets and optional port (e.g. [::1]:1234 -> ::1 or 1.2.3.4:1234 -> 1.2.3.4)
  if (candidate.startsWith("[")) {
    const closeIdx = candidate.indexOf("]");
    if (closeIdx > 1) {
      candidate = candidate.slice(1, closeIdx);
    }
  } else {
    const lastColon = candidate.lastIndexOf(":");
    const firstColon = candidate.indexOf(":");
    if (lastColon > 0 && lastColon === firstColon && /^\d+$/.test(candidate.slice(lastColon + 1))) {
      candidate = candidate.slice(0, lastColon);
    }
  }

  if (IPV4_REGEX.test(candidate)) return candidate;
  if (candidate.includes(":") && IPV6_REGEX.test(candidate)) {
    return candidate.toLowerCase();
  }
  return null;
}

/**
 * Resolves the client IP address from platform-verified headers before falling back
 * to X-Forwarded-For (using the rightmost non-empty valid hop to resist leftmost spoofing).
 */
export function resolveClientIp(requestHeaders?: { get(name: string): string | null } | null): string {
  if (!requestHeaders) return "127.0.0.1";

  const trustedHeaders = [
    "x-vercel-forwarded-for",
    "cf-connecting-ip",
    "fly-client-ip",
    "x-real-ip",
  ];

  for (const header of trustedHeaders) {
    const raw = requestHeaders.get(header);
    if (!raw) continue;
    const parts = raw.split(",");
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const parsed = normalizeIpCandidate(parts[i]);
      if (parsed) return parsed;
    }
  }

  const forwarded = requestHeaders.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",");
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const parsed = normalizeIpCandidate(parts[i]);
      if (parsed) return parsed;
    }
  }

  return "127.0.0.1";
}
