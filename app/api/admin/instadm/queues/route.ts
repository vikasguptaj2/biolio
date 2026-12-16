import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { verifySameOrigin } from "@/lib/server/http/guard";
import {
  replayInboundDeadLetterJobs,
  replayOutboundDeadLetterJobs,
} from "@/lib/server/instadm/queue/dead-letter";
import { getGlobalAdminQueueHealth } from "@/lib/server/instadm/queue/health";
import { reclaimExpiredWorkerLeases } from "@/lib/server/instadm/queue/lease-manager";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET() {
  try {
    const actor = await requireAdminPermission("automation.read");
    const data = await getGlobalAdminQueueHealth({
      userId: actor.userId,
      roleId: actor.roleId,
    });
    return NextResponse.json(
      { ok: true, ...data },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    await requireAdminPermission("automation.ops");

    const body = await readAdminJson(request, 8_192);
    const action = typeof body.action === "string" ? body.action.trim() : "";

    if (action === "reclaim_expired_leases") {
      const result = await reclaimExpiredWorkerLeases();
      return NextResponse.json(
        { ok: true, action, result },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "replay_dead_letter") {
      const queue =
        body.queue === "inbound" || body.queue === "outbound"
          ? body.queue
          : null;
      if (!queue) {
        return NextResponse.json(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "queue must be 'inbound' or 'outbound'.",
            },
          },
          { status: 422, headers: { "Cache-Control": "no-store" } }
        );
      }

      const rawIds = Array.isArray(body.jobIds) ? body.jobIds : [];
      const jobIds: string[] = [];
      for (const item of rawIds.slice(0, 50)) {
        if (typeof item !== "string" || !UUID_RE.test(item.trim())) {
          return NextResponse.json(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "Each jobIds entry must be a valid UUID.",
              },
            },
            { status: 422, headers: { "Cache-Control": "no-store" } }
          );
        }
        jobIds.push(item.trim());
      }

      const maxJobsRaw =
        typeof body.maxJobs === "number" && Number.isFinite(body.maxJobs)
          ? Math.min(Math.max(Math.trunc(body.maxJobs), 1), 100)
          : 25;

      const result =
        queue === "inbound"
          ? await replayInboundDeadLetterJobs({
              jobIds: jobIds.length ? jobIds : undefined,
              maxJobs: maxJobsRaw,
            })
          : await replayOutboundDeadLetterJobs({
              jobIds: jobIds.length ? jobIds : undefined,
              maxJobs: maxJobsRaw,
            });

      return NextResponse.json(
        { ok: true, action, result },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      {
        error: {
          code: "VALIDATION_ERROR",
          message:
            "action must be 'reclaim_expired_leases' or 'replay_dead_letter'.",
        },
      },
      { status: 422, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
