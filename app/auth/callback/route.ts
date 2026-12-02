import type { NextRequest } from "next/server";
import { sanitizeNextPath } from "@/lib/creator-navigation";
import { authTemporarilyUnavailable, continuationPath, creatorAuthOriginAllowed } from "@/lib/creator-auth-flow";
import { authUnavailable, creatorRedirect } from "@/lib/server/auth/redirect";
import { createClient } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const approvedOrigins = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    ...((process.env.CREATOR_AUTH_ORIGINS || "").split(",")),
    ...[process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].filter(Boolean).map(host => "https://" + host),
  ];
  if (!creatorAuthOriginAllowed(url.origin, approvedOrigins, process.env.NODE_ENV !== "production")) {
    return new Response("This sign-in address is not configured for Biolio. Open the website where you started signing in.", {
      status: 400, headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }

  const type = url.searchParams.get("type");
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const next = type === "recovery" ? "/auth/reset-password" : sanitizeNextPath(url.searchParams.get("next") || url.searchParams.get("redirectTo"));
  const recovery = next === "/auth/reset-password" || next === "/reset-password";
  const failed = "/signin?error=" + (recovery ? "recovery_expired" : "auth_link_failed") + "&next=" + encodeURIComponent(next);
  const retry = recovery ? "/forgot-password" : "/signin?next=" + encodeURIComponent(next);
  if (url.searchParams.has("error")) return creatorRedirect(failed);

  try {
    const db = await createClient();
    let result;
    if (code && !tokenHash) {
      result = await db.auth.exchangeCodeForSession(code);
    } else if (!code && tokenHash && tokenHash.length <= 256 && (type === "recovery" || type === "signup" || type === "email")) {
      result = await db.auth.verifyOtp({ token_hash: tokenHash, type });
    } else {
      return creatorRedirect(failed);
    }
    if (result.error) {
      return authTemporarilyUnavailable(result.error) ? authUnavailable(retry) : creatorRedirect(failed);
    }
    return creatorRedirect(continuationPath(next));
  } catch {
    return authUnavailable(retry);
  }
}
