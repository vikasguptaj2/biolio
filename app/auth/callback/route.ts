import { NextResponse, type NextRequest } from "next/server";
import { sanitizeNextPath } from "@/lib/creator-navigation";
import {
  authTemporarilyUnavailable,
  continuationPath,
  creatorAuthOriginAllowed,
} from "@/lib/creator-auth-flow";
import {
  isVerifiedRecoveryCallbackGrant,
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

function callbackRedirect(
  path: string,
  recoveryGrant?: { userId: string; sessionId: string }
): NextResponse {
  const response = new NextResponse(null, {
    status: 303,
    headers: {
      Location: path,
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
  if (recoveryGrant) {
    setRecoveryCookie(response, recoveryGrant);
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
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
      ...(process.env.VERCEL_ENV !== "production"
        ? [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL]
        : []),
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
  const isCodeExchange = Boolean(code && !tokenHash);
  const isOtpVerify = Boolean(
    !code &&
      tokenHash &&
      tokenHash.length <= 256 &&
      type &&
      ALLOWED_OTP_TYPES.has(type)
  );

  // Never trust an injected query `type=recovery` on PKCE code exchanges; only direct verifyOtp uses URL `type`.
  const requestedNext =
    isOtpVerify && type === "recovery"
      ? "/auth/reset-password"
      : isOtpVerify && type === "email_change"
        ? "/dashboard/settings?email_updated=1"
        : sanitizeNextPath(
            url.searchParams.get("next") || url.searchParams.get("redirectTo")
          );
  const looksLikeRecoveryNext =
    requestedNext === "/auth/reset-password" || requestedNext === "/reset-password";
  const oauthError = url.searchParams.get("error") || "";
  const errorCode =
    oauthError === "access_denied"
      ? "oauth_cancelled"
      : looksLikeRecoveryNext
        ? "recovery_expired"
        : oauthError
          ? "oauth_failed"
          : "auth_link_failed";
  const failed =
    "/signin?error=" + errorCode + "&next=" + encodeURIComponent(requestedNext);
  const retry = looksLikeRecoveryNext
    ? "/forgot-password"
    : "/signin?next=" + encodeURIComponent(requestedNext);

  if (url.searchParams.has("error")) return creatorRedirect(failed);
  if (!isCodeExchange && !isOtpVerify) return creatorRedirect(failed);

  try {
    const db = await createClient();
    const result = isCodeExchange
      ? await db.auth.exchangeCodeForSession(code!)
      : await db.auth.verifyOtp({
          token_hash: tokenHash!,
          type: type as "recovery" | "signup" | "email" | "email_change" | "magiclink",
        });

    if (result.error) {
      return authTemporarilyUnavailable(result.error)
        ? authUnavailable(retry)
        : creatorRedirect(failed);
    }

    const sessionUserId = result.data?.user?.id || result.data?.session?.user?.id;
    const grant = isVerifiedRecoveryCallbackGrant({
      flow: isCodeExchange ? "code" : "otp",
      type,
      accessToken: result.data?.session?.access_token,
      sessionUserId,
    });

    const destination = grant.verified ? "/auth/reset-password" : requestedNext;
    const recoveryGrant =
      grant.verified && sessionUserId && grant.sessionId
        ? { userId: sessionUserId, sessionId: grant.sessionId }
        : undefined;

    return callbackRedirect(continuationPath(destination), recoveryGrant);
  } catch {
    return authUnavailable(retry);
  }
}
