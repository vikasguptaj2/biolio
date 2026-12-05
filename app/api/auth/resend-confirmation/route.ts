import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/lib/admin-auth";
import { authTemporarilyUnavailable, creatorAuthOriginAllowed } from "@/lib/creator-auth-flow";
import { sanitizeNextPath } from "@/lib/creator-navigation";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import { handleRouteError, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createPublicClient } from "@/lib/supabase/public";

const GENERIC_RESEND_MESSAGE =
  "If an unconfirmed Biolio account exists for that email address, a new confirmation link has been sent.";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);

    const raw = await readBoundedText(request, 2_048);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad json");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new RouteAccessError(400, "INVALID_BODY", "Confirmation request must be a JSON object.");
    }

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new RouteAccessError(422, "INVALID_EMAIL", "Enter a valid email address to resend verification.");
    }

    const next = sanitizeNextPath(typeof body.next === "string" ? body.next : "/onboarding");
    const adminDb = createAdminClient();
    const ipHash = sha256Hex(resolveClientIp(request.headers));
    const emailHash = sha256Hex(email);

    const [ipLimit, emailLimit] = await Promise.all([
      adminDb.rpc("consume_rate_limit", {
        p_bucket_key: `auth_resend:ip:${ipHash}`,
        p_window_seconds: 900,
        p_max_hits: 6,
      }),
      adminDb.rpc("consume_rate_limit", {
        p_bucket_key: `auth_resend:email:${emailHash}`,
        p_window_seconds: 900,
        p_max_hits: 3,
      }),
    ]);

    if (ipLimit.error || emailLimit.error) {
      throw new RouteAccessError(503, "RESEND_UNAVAILABLE", "Verification delivery is temporarily unavailable.");
    }
    if (ipLimit.data !== true || emailLimit.data !== true) {
      return NextResponse.json(
        { error: { code: "RATE_LIMITED", message: "Please wait a few minutes before requesting another verification email." } },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "900" } }
      );
    }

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
    const reqOrigin = request.nextUrl.origin;
    const redirectBase = creatorAuthOriginAllowed(
      reqOrigin,
      approvedOrigins,
      process.env.NODE_ENV !== "production"
    )
      ? reqOrigin
      : publicSiteOrigin(reqOrigin);

    const pub = createPublicClient();
    const { error } = await pub.auth.resend({
      type: "signup",
      email,
      options: {
        emailRedirectTo: `${redirectBase}/auth/callback?next=${encodeURIComponent(next)}`,
      },
    });

    if (error && authTemporarilyUnavailable(error)) {
      const rateLimited = error.status === 429;
      return NextResponse.json(
        {
          error: {
            code: rateLimited ? "RATE_LIMITED" : "RESEND_UNAVAILABLE",
            message: rateLimited
              ? "Please wait before requesting another verification email."
              : "Verification email service is temporarily unavailable.",
          },
        },
        { status: rateLimited ? 429 : 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    // Return identical non-enumerating success regardless of whether account exists or is already confirmed.
    return NextResponse.json(
      { ok: true, message: GENERIC_RESEND_MESSAGE },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
