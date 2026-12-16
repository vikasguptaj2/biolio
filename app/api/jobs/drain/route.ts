import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { createAdminClient } from "@/lib/supabase/admin";

function verifyCronAuth(request: NextRequest, envSecret?: string): boolean {
  if (!envSecret) return false;

  // 1. Check x-cron-secret header
  const xSecret = request.headers.get("x-cron-secret");
  if (xSecret && constantTimeCompare(xSecret, envSecret)) {
    return true;
  }

  // 2. Check Authorization: Bearer <token> (Used by Vercel Cron)
  const authHeader = request.headers.get("authorization") || "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (constantTimeCompare(token, envSecret)) {
      return true;
    }
  }

  return false;
}

async function handleDrain(request: NextRequest) {
  const env = getServerEnv();

  if (!verifyCronAuth(request, env.CRON_SECRET)) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Invalid cron secret." } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");

  try {
    const adminDb = createAdminClient();

    // Check global outbound dispatch killswitch
    const { data: killswitch } = await adminDb
      .from("feature_flags")
      .select("is_enabled")
      .eq("key", "killswitch.automation_dispatch")
      .maybeSingle();

    if (killswitch?.is_enabled) {
      return NextResponse.json({
        ok: true,
        status: "paused_by_killswitch",
        processed: 0,
      });
    }

    // Direct cron dispatch must never mark queued executions accepted or debit
    // quota without an actual verified Meta Graph API delivery response.
    return NextResponse.json(
      {
        error: {
          code: "OUTBOUND_WORKER_REQUIRED",
          message:
            "Direct cron dispatch is retired. Queued InstaDM deliveries must be processed by the durable outbound worker with real Meta API confirmation.",
        },
      },
      { status: 501, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Queue drain failed." } },
      { status: 500 }
    );
  }
}

/**
 * Handles GET (Vercel Cron natively sends GET with Authorization: Bearer $CRON_SECRET)
 */
export async function GET(request: NextRequest) {
  return handleDrain(request);
}

/**
 * Handles POST (Manual or webhook-triggered drain with x-cron-secret)
 */
export async function POST(request: NextRequest) {
  return handleDrain(request);
}
