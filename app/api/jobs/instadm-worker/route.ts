import { NextRequest, NextResponse } from "next/server";
import { constantTimeCompare } from "@/lib/admin-auth";
import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { parseStrictProviderMode } from "@/lib/instadm/access-policy";
import { getServerEnv } from "@/lib/server/config/env";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { runWorkerIteration } from "@/workers/instadm/outbound-runner";

function verifyCronAuth(request: NextRequest, envSecret?: string): boolean {
  if (!envSecret) return false;
  const supplied =
    request.headers.get("x-cron-secret") ||
    (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return Boolean(supplied && constantTimeCompare(supplied.trim(), envSecret));
}

export async function POST(request: NextRequest) {
  const env = getServerEnv();
  if (!verifyCronAuth(request, env.CRON_SECRET)) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "Invalid worker secret." } },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  let body: Record<string, unknown> = {};
  try {
    const raw = await readBoundedText(request, 8_192);
    if (raw.trim()) {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Invalid JSON object");
      }
      body = parsed as Record<string, unknown>;
    }
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "INVALID_BODY",
          message: "Worker trigger payload must be a JSON object.",
        },
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const targetMode =
    parseStrictProviderMode(body.targetMode ?? process.env.INSTADM_MODE ?? "sandbox") ??
    "sandbox";

  if (targetMode === "live" && CREATOR_PILOT.automationPaused) {
    return pausedFeature("automation");
  }

  const workerId =
    typeof body.workerId === "string" && body.workerId.trim()
      ? body.workerId.trim().slice(0, 80)
      : undefined;
  const batchSize =
    typeof body.batchSize === "number" && Number.isFinite(body.batchSize)
      ? Math.min(Math.max(Math.trunc(body.batchSize), 1), 50)
      : 10;
  const leaseSeconds =
    typeof body.leaseSeconds === "number" && Number.isFinite(body.leaseSeconds)
      ? Math.min(Math.max(Math.trunc(body.leaseSeconds), 15), 300)
      : 60;

  try {
    const report = await runWorkerIteration({
      workerId,
      targetMode,
      batchSize,
      leaseSeconds,
      includeReclaim: body.includeReclaim !== false,
      includeScopeSync: body.includeScopeSync === true,
      requestOrigin: request.nextUrl.origin,
    });

    if (!report.safety.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: report.safety.code,
            message: report.safety.reason,
          },
          report,
        },
        {
          status: report.safety.code === "SANDBOX_FORBIDDEN_IN_PRODUCTION" ? 403 : 409,
          headers: { "Cache-Control": "no-store" },
        }
      );
    }

    return NextResponse.json(
      { ok: true, report },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "WORKER_ITERATION_FAILED",
          message: "Worker iteration failed.",
        },
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
