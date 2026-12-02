import "server-only";

// Relative Location keeps the browser on the approved host that received the session cookies.
export function creatorRedirect(path: string) {
  return new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" } });
}

export function authUnavailable(retryPath: string) {
  const href = retryPath.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign-in temporarily unavailable | Biolio</title><body style="font:16px/1.6 system-ui;background:#f8f5ee;color:#242822;padding:8vh 6vw"><main><h1>We couldn’t verify your access</h1><p>Please try again in a moment.</p><a href="${href}">Try again</a></main></body></html>`;
  return new Response(page, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "Retry-After": "10" } });
}
