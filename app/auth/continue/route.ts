import type { NextRequest } from "next/server";
import { sanitizeNextPath, creatorDestination } from "@/lib/creator-navigation";
import { continuationPath } from "@/lib/creator-auth-flow";
import { authUnavailable, creatorRedirect } from "@/lib/server/auth/redirect";
import { getSessionContext } from "@/lib/supabase/server";

export async function GET(request: NextRequest) {
  const next = sanitizeNextPath(request.nextUrl.searchParams.get("next"));
  const retry = continuationPath(next);
  try {
    const ctx = await getSessionContext();
    if (ctx.authState === "service_unavailable" || ctx.isAccessUnavailable) {
      return authUnavailable(retry);
    }
    if (ctx.authState === "anonymous" || !ctx.user) {
      return creatorRedirect("/signin?next=" + encodeURIComponent(next));
    }
    if (ctx.authState === "unverified" || !ctx.user.email_confirmed_at) {
      return creatorRedirect("/signin?error=unverified");
    }
    if (
      ctx.authState === "suspended" ||
      ctx.authState === "workspace_unavailable" ||
      ctx.authState === "inconsistent_state" ||
      ctx.isSuspended
    ) {
      return creatorRedirect("/dashboard");
    }
    if (next === "/auth/reset-password" || next === "/reset-password") {
      return creatorRedirect("/auth/reset-password");
    }
    if (ctx.mfaRequired) {
      return creatorRedirect("/auth/mfa?next=" + encodeURIComponent(next));
    }
    return creatorRedirect(
      creatorDestination(next, Boolean(ctx.workspace || ctx.authorizedWorkspaces.length > 0))
    );
  } catch {
    return authUnavailable(retry);
  }
}
