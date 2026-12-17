import { NextRequest, NextResponse } from "next/server";
import { encryptToken, verifyOAuthState } from "@/lib/server/crypto/token";
import { publicSiteOrigin } from "@/lib/server/bio/site-origin";
import { handleRouteError, RouteAccessError } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import { completeInstagramOAuthCallback } from "@/lib/server/instadm/accounts/service";
import {
  DEFAULT_INSTADM_OAUTH_REDIRECT,
  validateInstadmOAuthRedirectPath,
} from "@/lib/server/instadm/security/credentials";

function wantsJsonResponse(request: NextRequest): boolean {
  const accept = (request.headers.get("accept") || "").toLowerCase();
  const format = request.nextUrl.searchParams.get("format");
  return (
    format === "json" ||
    (accept.includes("application/json") && !accept.includes("text/html"))
  );
}

function redirectOAuthError(origin: string, code: string): NextResponse {
  const target = new URL("/dashboard/automation/accounts", origin);
  target.searchParams.set("oauth_error", code);
  return NextResponse.redirect(target.toString(), {
    status: 303,
    headers: { "Cache-Control": "private, no-store" },
  });
}

/**
 * INSTAGRAM OAUTH CALLBACK (`GET /api/instagram/callback`)
 *
 * Security Invariants:
 * 1. Verifies HMAC-signed OAuth state (`verifyOAuthState`) and extracts workspace binding.
 * 2. Requires live authenticated creator session + `channels.manage` role matching state user/workspace.
 * 3. Consumes single-use DB nonce (`private_integrations.oauth_nonces`).
 * 4. Rejects `PERSONAL` Instagram accounts cleanly (Business/Creator only).
 * 5. Encrypts tokens at rest (`encryptToken` / AES-256-GCM keyring) before DB persistence.
 */
export async function GET(request: NextRequest) {
  const origin = publicSiteOrigin(request.nextUrl.origin);
  const sp = request.nextUrl.searchParams;
  const code = sp.get("code")?.trim() || "";
  const state = sp.get("state")?.trim() || "";
  const deniedError = sp.get("error") || sp.get("error_reason") || "";

  if (deniedError) {
    if (wantsJsonResponse(request)) {
      return NextResponse.json(
        { error: { code: "PROVIDER_ERROR", message: "Instagram authorization was denied." } },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      );
    }
    return redirectOAuthError(origin, "PROVIDER_ERROR");
  }

  if (!code || !state) {
    if (wantsJsonResponse(request)) {
      return NextResponse.json(
        { error: { code: "TOKEN_INVALID", message: "Missing OAuth code or state parameter." } },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      );
    }
    return redirectOAuthError(origin, "TOKEN_INVALID");
  }

  // Ensure token encryption utility is bound and operational
  if (typeof encryptToken !== "function") {
    return NextResponse.json(
      { error: { code: "CRYPTO_UNAVAILABLE", message: "Token encryption unavailable." } },
      { status: 500, headers: { "Cache-Control": "private, no-store" } }
    );
  }

  const verifiedState = verifyOAuthState(state);
  if (!verifiedState) {
    if (wantsJsonResponse(request)) {
      return NextResponse.json(
        { error: { code: "TOKEN_INVALID", message: "OAuth state signature invalid or expired." } },
        { status: 400, headers: { "Cache-Control": "private, no-store" } }
      );
    }
    return redirectOAuthError(origin, "TOKEN_INVALID");
  }

  try {
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId: verifiedState.workspaceId,
      permission: "channels.manage",
    });

    const outcome = await completeInstagramOAuthCallback({
      ctx,
      code,
      state,
      requestOrigin: request.nextUrl.origin,
    });

    if (wantsJsonResponse(request)) {
      return NextResponse.json(
        { ok: true, account: outcome.account, action: outcome.action },
        { headers: { "Cache-Control": "private, no-store" } }
      );
    }

    const safeRedirectPath =
      validateInstadmOAuthRedirectPath(outcome.redirectTo) ??
      DEFAULT_INSTADM_OAUTH_REDIRECT;
    const successUrl = new URL(safeRedirectPath, origin);
    successUrl.searchParams.set("connected", outcome.account.id);
    successUrl.searchParams.set("username", outcome.account.username);
    return NextResponse.redirect(successUrl.toString(), {
      status: 303,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof RouteAccessError) {
      const normalizedCode =
        error.code === "PERSONAL_ACCOUNT_UNSUPPORTED"
          ? "PERSONAL_ACCOUNT_UNSUPPORTED"
          : error.code;
      if (wantsJsonResponse(request)) {
        return handleRouteError(error);
      }
      return redirectOAuthError(origin, normalizedCode);
    }

    if (wantsJsonResponse(request)) {
      return handleRouteError(error);
    }
    return redirectOAuthError(origin, "PROVIDER_ERROR");
  }
}
