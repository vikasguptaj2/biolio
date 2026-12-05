import { NextResponse, type NextRequest } from "next/server";
import { sanitizeNextPath } from "@/lib/creator-navigation";
import {
  authTemporarilyUnavailable,
  continuationPath,
  creatorAuthOriginAllowed,
} from "@/lib/creator-auth-flow";
import {
  extractJwtAmrMethods,
  setRecoveryCookie,
} from "@/lib/server/auth/recovery-token";
import { authUnavailable, creatorRedirect } from "@/lib/server/auth/redirect";
import { createClient } from "@/lib/supabase/server";

const ALLOWED_OTP_TYPES = new Set([
  "recovery",
  "signup",
  "email",
  "email_change",
  "magiclink",
]);

function callbackRedirect(path: string, userIdForRecoveryCookie?: string): NextResponse {
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      Location: path,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
  if (userIdForRecoveryCookie) {
    setRecoveryCookie(response, userIdForRecoveryCookie);
  }
  return response;
}

export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const approvedOrigins = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_SITE_URL,
    ...((process.env.CREATOR_AUTH_ORIGINS || "").split(",")),
    ...[
      process.env.VERCEL_URL,
      process.env.VERCEL_BRANCH_URL,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
    ]
      .filter(Boolean)
      .map((host) => "https://" + host),
  ];

  if (
    !creatorAuthOriginAllowed(
      url.origin,
      approvedOrigins,
      process.env.NODE_ENV !== "production"
    )
  ) {
    return new Response(
      "This sign-in address is not configured for Biolio. Open the website where you started signing in.",
      {
        status: 400,
        headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      }
    );
  }

  const type = url.searchParams.get("type");
  const code = url.searchParams.get("code");
  const tokenHash = url.searchParams.get("token_hash");
  const next =
    type === "recovery"
      ? "/auth/reset-password"
      : type === "email_change"
        ? "/dashboard/settings?email_updated=1"
        : sanitizeNextPath(
            url.searchParams.get("next") || url.searchParams.get("redirectTo")
          );
  const recovery = next === "/auth/reset-password" || next === "/reset-password";
  const oauthError = url.searchParams.get("error") || "";
  const errorCode =
    oauthError === "access_denied"
      ? "oauth_cancelled"
      : recovery
        ? "recovery_expired"
        : oauthError
          ? "oauth_failed"
          : "auth_link_failed";
  const failed = "/signin?error=" + errorCode + "&next=" + encodeURIComponent(next);
  const retry = recovery ? "/forgot-password" : "/signin?next=" + encodeURIComponent(next);

  if (url.searchParams.has("error")) return creatorRedirect(failed);

  try {
    const db = await createClient();
    let result;
    if (code && !tokenHash) {
      result = await db.auth.exchangeCodeForSession(code);
    } else if (
      !code &&
      tokenHash &&
      tokenHash.length <= 256 &&
      type &&
      ALLOWED_OTP_TYPES.has(type)
    ) {
      result = await db.auth.verifyOtp({
        token_hash: tokenHash,
        type: type as "recovery" | "signup" | "email" | "email_change" | "magiclink",
      });
    } else {
      return creatorRedirect(failed);
    }

    if (result.error) {
      return authTemporarilyUnavailable(result.error)
        ? authUnavailable(retry)
        : creatorRedirect(failed);
    }

    const sessionUserId = result.data?.user?.id || result.data?.session?.user?.id;
    const amrMethods = extractJwtAmrMethods(result.data?.session?.access_token);
    const isVerifiedRecoveryGrant =
      type === "recovery" || amrMethods.includes("recovery");

    return callbackRedirect(
      continuationPath(next),
      isVerifiedRecoveryGrant && sessionUserId ? sessionUserId : undefined
    );
  } catch {
    return authUnavailable(retry);
  }
}
