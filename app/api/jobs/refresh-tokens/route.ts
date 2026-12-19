import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { getServerEnv } from "@/lib/server/config/env";
import { runMaintenanceTask } from "@/lib/server/instadm/maintenance/runner";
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
 * Orchestrates durable token refresh & credential key-rotation batches using
 * `instagram_token_refresh` lease locking and backoff. Keeps live Meta token
 * refresh fail-closed paused during Creator Pilot and killswitches.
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
  const taskResult = await runMaintenanceTask(
    {
      taskKey: "instagram_token_refresh",
      triggerSource: "cron_refresh_tokens",
      force: true,
      deadlineMs: Date.now() + 20_000,
    },
    adminDb
  );

  if (!taskResult.claimed) {
    const isAlreadyRunning = taskResult.claimCode === "ALREADY_RUNNING";
    return NextResponse.json(
      {
        ok: !isAlreadyRunning,
        status: isAlreadyRunning ? "already_running" : "skipped",
        scanned: 0,
        refreshed: 0,
        maintenance: {
          claimCode: taskResult.claimCode,
          nextEligibleAt: taskResult.nextEligibleAt,
        },
      },
      {
        status: isAlreadyRunning ? 409 : 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  }

  if (taskResult.status === "paused") {
    return NextResponse.json(
      {
        ok: true,
        status:
          taskResult.errorCode === "PAUSED_BY_KILLSWITCH"
            ? "paused_by_killswitch"
            : "paused",
        scanned: 0,
        refreshed: 0,
        maintenance: {
          runId: taskResult.runId,
          status: taskResult.status,
          nextEligibleAt: taskResult.nextEligibleAt,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (taskResult.errorCode === "FLAGS_UNAVAILABLE") {
    return NextResponse.json(
      {
        ok: false,
        code: "FLAGS_UNAVAILABLE",
        message: "Feature flags could not be loaded.",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const isFailed = taskResult.status === "failed";
  const isPartial = taskResult.status === "partial_failure";
  return NextResponse.json(
    {
      ok: !isFailed && !isPartial,
      status: isFailed ? "failed" : isPartial ? "partial" : taskResult.status,
      ...taskResult.metrics,
      maintenance: {
        runId: taskResult.runId,
        status: taskResult.status,
        nextEligibleAt: taskResult.nextEligibleAt,
      },
    },
    {
      status: isFailed ? 500 : isPartial ? 207 : 200,
      headers: { "Cache-Control": "no-store" },
    }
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
