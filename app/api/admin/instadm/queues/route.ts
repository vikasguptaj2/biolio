import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { verifySameOrigin } from "@/lib/server/http/guard";
import {
  cancelAuditedUnsentAction,
  reconcileAttemptOutcome,
  replayAuditedUnsentDeadLetterJob,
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
    const actor = await requireAdminPermission("automation.ops");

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

    if (action === "replay_unsent_dead_letter") {
      const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
      if (!UUID_RE.test(jobId)) {
        return NextResponse.json(
          { error: { code: "VALIDATION_ERROR", message: "jobId must be a valid UUID." } },
          { status: 422, headers: { "Cache-Control": "no-store" } }
        );
      }
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 400)
          : "Admin audited unsent DLQ replay";
      const result = await replayAuditedUnsentDeadLetterJob({
        jobId,
        actorUserId: actor.userId,
        actorSurface: "admin_console",
        reason,
      });
      if (!result.ok) {
        return NextResponse.json(
          {
            error: {
              code: result.code || "REPLAY_REJECTED",
              message: `Replay rejected (${result.code || "NOT_ELIGIBLE"}).`,
            },
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
      return NextResponse.json(
        { ok: true, action, result },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "cancel_unsent_action") {
      const actionId = typeof body.actionId === "string" ? body.actionId.trim() : "";
      if (!UUID_RE.test(actionId)) {
        return NextResponse.json(
          { error: { code: "VALIDATION_ERROR", message: "actionId must be a valid UUID." } },
          { status: 422, headers: { "Cache-Control": "no-store" } }
        );
      }
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 400)
          : "Canceled via admin queue console";
      const result = await cancelAuditedUnsentAction({
        actionId,
        actorUserId: actor.userId,
        actorSurface: "admin_console",
        reason,
      });
      if (!result.ok) {
        return NextResponse.json(
          {
            error: {
              code: result.code || "CANCEL_REJECTED",
              message: `Cancel rejected (${result.code || "NOT_UNSENT"}).`,
            },
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
      return NextResponse.json(
        { ok: true, action, result },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (action === "reconcile_attempt") {
      const attemptId = typeof body.attemptId === "string" ? body.attemptId.trim() : "";
      const resolution =
        body.resolution === "confirmed_accepted" || body.resolution === "confirmed_not_sent"
          ? body.resolution
          : null;
      const evidenceType =
        typeof body.evidenceType === "string" ? body.evidenceType.trim().slice(0, 80) : "";
      if (!UUID_RE.test(attemptId) || !resolution || !evidenceType) {
        return NextResponse.json(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Valid attemptId, resolution, and evidenceType are required.",
            },
          },
          { status: 422, headers: { "Cache-Control": "no-store" } }
        );
      }
      const evidenceRef =
        typeof body.evidenceRef === "string" && body.evidenceRef.trim()
          ? body.evidenceRef.trim().slice(0, 160)
          : undefined;
      const reason =
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 400)
          : "Reconciled via admin queue console";
      const result = await reconcileAttemptOutcome({
        attemptId,
        actorUserId: actor.userId,
        actorSurface: "admin_console",
        resolution,
        evidenceType,
        evidenceRef,
        reason,
      });
      if (!result.ok) {
        return NextResponse.json(
          {
            error: {
              code: result.code || "RECONCILE_REJECTED",
              message: `Reconciliation rejected (${result.code || "STATE_MISMATCH"}).`,
            },
          },
          { status: 409, headers: { "Cache-Control": "no-store" } }
        );
      }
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
            "action must be 'reclaim_expired_leases', 'replay_dead_letter', 'replay_unsent_dead_letter', 'cancel_unsent_action', or 'reconcile_attempt'.",
        },
      },
      { status: 422, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return adminErrorResponse(error);
  }
}
