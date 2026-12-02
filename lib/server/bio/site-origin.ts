const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseOrigin(value: string | undefined): URL | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname))) return url;
  } catch { /* Ignore invalid deployment settings and try the next candidate. */ }
  return null;
}

/** Only developer loopback URLs may come from the incoming request. */
export function publicSiteOrigin(requestOrigin?: string, env: NodeJS.ProcessEnv = process.env): string {
  const deployment = parseOrigin(env.VERCEL_URL && "https://" + env.VERCEL_URL);
  const configured = [parseOrigin(env.NEXT_PUBLIC_SITE_URL), parseOrigin(env.NEXT_PUBLIC_APP_URL)];
  const incoming = parseOrigin(requestOrigin);
  const localRequest = incoming && loopbackHosts.has(incoming.hostname) ? incoming : null;
  if (!deployment && env.NODE_ENV !== "production" && localRequest) return localRequest.origin;

  const candidates = env.VERCEL_ENV === "preview" ? [deployment, ...configured] : [...configured, deployment];
  const publicOrigin = candidates.find(url => url && !loopbackHosts.has(url.hostname));
  if (publicOrigin) return publicOrigin.origin;

  const localConfig = configured.find(url => url && loopbackHosts.has(url.hostname));
  if (!deployment && localConfig) return (localRequest || localConfig).origin;
  if (env.NODE_ENV !== "production") return "http://localhost:3000";
  throw new Error("Set NEXT_PUBLIC_APP_URL to the canonical HTTPS origin for this deployment.");
}
