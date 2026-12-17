import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { refreshExpiringInstagramTokens } from "@/lib/server/instadm/accounts/service";
import { createAdminClient } from "@/lib/supabase/admin";

function verifyCronAuth(request: NextRequest, envSecret?: string): boolean {
  if (!envSecret) return false;
  const supplied =
    request.headers.get("x-cron-secret") ||
    (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return Boolean(supplied && constantTimeCompare(supplied.trim(), envSecret));
}

/**
 * INSTAGRAM TOKEN REFRESH CRON WORKER (`GET / POST /api/jobs/refresh-tokens`)
 *
 * Refreshes long-lived Instagram tokens expiring within 10 days and rotates
 * encrypted credentials when key IDs change, using optimistic token versioning.
 * Keeps live Meta dispatch/token cron paused during the Bio pilot.
 */
async function handleRefreshCron(request: NextRequest) {
  const env = getServerEnv();
  if (!verifyCronAuth(request, env.CRON_SECRET)) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Invalid cron secret." } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");

  const adminDb = createAdminClient();
  const { data: flags, error: flagsErr } = await adminDb
    .from("feature_flags")
    .select("key, is_enabled")
    .in("key", ["killswitch.instadm_global", "killswitch.automation_dispatch"]);

  if (flagsErr) {
    return NextResponse.json(
      { ok: false, code: "FLAGS_UNAVAILABLE", message: "Feature flags could not be loaded." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const killswitchActive = (flags || []).some((f) => Boolean(f.is_enabled));
  if (killswitchActive) {
    return NextResponse.json(
      { ok: true, status: "paused_by_killswitch", scanned: 0, refreshed: 0 },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  const summary = await refreshExpiringInstagramTokens({
    includeSandbox: false,
    limit: 50,
  });

  return NextResponse.json(
    { ok: true, ...summary },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function GET(request: NextRequest) {
  try {
    return await handleRefreshCron(request);
  } catch (error) {
    if (error && typeof error === "object" && "status" in error && "code" in error) {
      const e = error as { status: number; code: string; message: string };
      return NextResponse.json(
        { error: { code: e.code, message: e.message } },
        { status: e.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Token refresh failed." } },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  return GET(request);
}
