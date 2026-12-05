import { NextRequest, NextResponse } from "next/server";
import { sha256Hex } from "@/lib/admin-auth";
import { clearRecoveryCookie } from "@/lib/server/auth/recovery-token";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();

    const raw = await readBoundedText(request, 2_048);
    let body: Record<string, unknown> = {};
    if (raw.trim()) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("bad json");
        body = parsed as Record<string, unknown>;
      } catch {
        throw new RouteAccessError(400, "INVALID_BODY", "Session action must be a JSON object.");
      }
    }

    const scope = body.scope === "global" ? "global" : "others";
    const supabase = await createClient();
    const { error } = await supabase.auth.signOut({ scope });
    if (error) {
      throw new RouteAccessError(503, "SIGNOUT_UNAVAILABLE", "Sessions could not be revoked. Please retry shortly.");
    }

    const adminDb = createAdminClient();
    const ipHash = sha256Hex(resolveClientIp(request.headers));
    await adminDb.from("security_events").insert({
      event_type: scope === "global" ? "auth.sessions_revoked_global" : "auth.sessions_revoked_others",
      actor_user_id: creator.user.id,
      ip_hmac: ipHash,
      endpoint: "/api/auth/sessions/revoke",
      severity: "low",
      details: { scope },
    });

    const response = NextResponse.json(
      {
        ok: true,
        scope,
        message:
          scope === "global"
            ? "All active sessions have been signed out."
            : "All other devices and browsers have been signed out.",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
    if (scope === "global") {
      clearRecoveryCookie(response);
    }
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
