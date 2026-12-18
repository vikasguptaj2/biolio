import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createEmptyOutboundBatchSummary,
  mapOperatorResolutionToSql,
  parseOutboundJobKind,
  resolveAbortDenialCode,
  tallyLeasedExecutionOutcome,
} from "../lib/server/instadm/queue/outbound-worker-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 7.6 parseOutboundJobKind and abort guard normalize Phase 7 job kinds safely", () => {
  assert.equal(parseOutboundJobKind("start"), "start");
  assert.equal(parseOutboundJobKind("postback"), "postback");
  assert.equal(parseOutboundJobKind("action_step"), "action_step");
  assert.equal(parseOutboundJobKind("public_reply"), "public_reply");
  assert.equal(parseOutboundJobKind("unknown_kind"), "start");
  assert.equal(parseOutboundJobKind(null), "start");

  assert.equal(resolveAbortDenialCode(undefined), null);
  assert.equal(resolveAbortDenialCode({ aborted: false }), null);
  assert.equal(resolveAbortDenialCode({ aborted: true }), "WORKER_SHUTTING_DOWN");

  assert.equal(mapOperatorResolutionToSql("confirmed_accepted"), "reconcile_accepted");
  assert.equal(mapOperatorResolutionToSql("confirmed_not_sent"), "reconcile_unsent");
});

test("Stage 7.6 tallyLeasedExecutionOutcome counts all Phase 7 outcomes and late acceptance saves", () => {
  const sum = createEmptyOutboundBatchSummary(true, null);

  tallyLeasedExecutionOutcome(sum, {
    status: "completed",
    outcome: "sent",
    deliveryStatus: "SENT",
    deliveryStage: "COMPLETED",
    lateAcceptanceSaved: true,
    queueSettledByRpc: true,
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "completed",
    outcome: "awaiting_response",
    deliveryStatus: "AWAITING_RESPONSE",
    deliveryStage: "AWAITING_OPENING",
    queueSettledByRpc: true,
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "completed",
    outcome: "already_handled",
    deliveryStatus: "SENT",
    deliveryStage: "COMPLETED",
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "deferred",
    code: "ACCOUNT_COOLDOWN_ACTIVE",
    retryAfterSeconds: 60,
    nextAvailableAtIso: new Date(Date.now() + 60_000).toISOString(),
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "retry_scheduled",
    errorCode: "META_RETRYABLE",
    errorMessage: "transient timeout",
    retryAfterSeconds: 30,
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "failed",
    errorCode: "META_PERMANENT",
    errorMessage: "comment unavailable",
    deliveryStatus: "FAILED",
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "outcome_unknown",
    errorCode: "META_OUTCOME_UNKNOWN",
    errorMessage: "socket reset after POST write",
  });
  tallyLeasedExecutionOutcome(sum, {
    status: "lease_fenced",
    code: "LEASE_FENCE_LOST",
  });

  assert.equal(sum.sent, 1);
  assert.equal(sum.awaitingResponse, 1);
  assert.equal(sum.skipped, 1);
  assert.equal(sum.lateAcceptanceSaved, 1);
  assert.equal(sum.rateLimitedDeferred, 1);
  assert.equal(sum.retried, 1);
  assert.equal(sum.deadLettered, 1);
  assert.equal(sum.outcomeUnknown, 1);
  assert.equal(sum.leaseFenced, 1);
});

test("Stage 7.6 worker, queue, lease-manager, and dead-letter contracts enforce safe lease reclamation & audited recovery", () => {
  const outQSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/outbound-queue.ts"),
    "utf8"
  );
  assert.match(outQSrc, /instadm_claim_outbound_jobs_v4/);
  assert.match(outQSrc, /instadm_renew_outbound_lease/);
  assert.match(outQSrc, /instadm_stop_worker_lease/);
  assert.match(outQSrc, /instadm_reclaim_expired_leases_v3/);
  assert.match(outQSrc, /instadm_replay_unsent_dead_letter_action/);
  assert.match(outQSrc, /instadm_cancel_unsent_action/);
  assert.match(outQSrc, /instadm_operator_reconcile_attempt/);
  assert.match(outQSrc, /mapOperatorResolutionToSql/);
  assert.match(outQSrc, /evaluateOutboundDispatchPolicy/);

  const outWSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/outbound-worker.ts"),
    "utf8"
  );
  assert.match(outWSrc, /claimOutboundJobsBatchV4/);
  assert.match(outWSrc, /executeLeasedOutboundJob/);
  assert.match(outWSrc, /renewOutboundLease/);
  assert.match(outWSrc, /clearInterval\(timer\)/);
  assert.match(outWSrc, /options\.signal\?\.aborted/);
  assert.match(outWSrc, /settlePreSendEarlyExitQueueJob/);

  const repoSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/repository.ts"),
    "utf8"
  );
  assert.match(repoSrc, /instadm_reclaim_expired_leases_v3/);
  assert.match(repoSrc, /unknownIsolatedOutbound/);

  const leaseSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/lease-manager.ts"),
    "utf8"
  );
  assert.match(leaseSrc, /extendOutboundLease/);
  assert.match(leaseSrc, /stopQueueWorkerLease/);

  const dlqSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/dead-letter.ts"),
    "utf8"
  );
  assert.match(dlqSrc, /replayAuditedUnsentDeadLetterJob/);
  assert.match(dlqSrc, /cancelAuditedUnsentAction/);
  assert.match(dlqSrc, /reconcileAttemptOutcome/);

  for (const rel of [
    "lib/server/instadm/queue/outbound-queue.ts",
    "lib/server/instadm/queue/outbound-worker.ts",
    "lib/server/instadm/queue/lease-manager.ts",
    "lib/server/instadm/queue/dead-letter.ts",
    "lib/server/instadm/queue/sandbox-worker.ts",
  ]) {
    const src = fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");
    assert.doesNotMatch(
      src,
      /(?:import|from|require)\s*(?:\(\s*)?["'](?:bullmq|ioredis|redis|@nestjs|@prisma)/i
    );
  }
});
