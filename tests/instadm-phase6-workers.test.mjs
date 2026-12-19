import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractNormalizedEventFromQueuePayload,
  mapInboundHandlerResultToJobOutcome,
} from "../lib/server/instadm/queue/inbound-worker-core.ts";
import {
  createEmptyOutboundBatchSummary,
  tallyCompletedDeliveryOutcome,
  tallyFailedDeliveryOutcome,
} from "../lib/server/instadm/queue/outbound-worker-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.11 inbound worker core safely validates Phase 5 envelopes and maps handler outcomes", () => {
  assert.equal(extractNormalizedEventFromQueuePayload({}), null);
  assert.equal(
    extractNormalizedEventFromQueuePayload({ normalized: { kind: "unknown" } }),
    null
  );

  const valid = extractNormalizedEventFromQueuePayload({
    object: "instagram",
    schemaVersion: "phase5.v1",
    normalized: {
      channel: "instagram",
      kind: "comment",
      externalAccountId: "ig-1",
      externalEventId: "cmt-1",
      senderExternalId: "u-1",
      senderUsername: "alice",
    },
  });
  assert.equal(valid?.kind, "comment");

  assert.deepEqual(
    mapInboundHandlerResultToJobOutcome({ handled: true, outcome: "enqueued_start" }),
    { outcome: "processed" }
  );
  assert.deepEqual(
    mapInboundHandlerResultToJobOutcome({
      handled: false,
      outcome: "skipped_once_per_contact",
    }),
    { outcome: "ignored", ignoreReason: "skipped_once_per_contact" }
  );
});

test("Stage 6.11 outbound worker core tallies sent, awaiting_response, retried, deadLettered, and outcomeUnknown cleanly", () => {
  const sum = createEmptyOutboundBatchSummary(true, null);
  tallyCompletedDeliveryOutcome(sum, {
    status: "completed",
    outcome: "sent",
    deliveryStatus: "SENT",
    deliveryStage: "COMPLETED",
  });
  tallyCompletedDeliveryOutcome(sum, {
    status: "completed",
    outcome: "awaiting_response",
    deliveryStatus: "AWAITING_RESPONSE",
    deliveryStage: "AWAITING_OPENING",
  });
  tallyCompletedDeliveryOutcome(sum, {
    status: "completed",
    outcome: "skipped",
    deliveryStatus: "SKIPPED",
    deliveryStage: "COMPLETED",
  });
  tallyFailedDeliveryOutcome(sum, "transient_error", 1, 5);
  tallyFailedDeliveryOutcome(sum, "transient_error", 5, 5);
  tallyFailedDeliveryOutcome(sum, "permanent_error", 1, 5);
  tallyFailedDeliveryOutcome(sum, "outcome_unknown", 1, 5);

  assert.equal(sum.sent, 1);
  assert.equal(sum.awaitingResponse, 1);
  assert.equal(sum.skipped, 1);
  assert.equal(sum.retried, 1);
  assert.equal(sum.deadLettered, 2);
  assert.equal(sum.outcomeUnknown, 1);
});

test("Stage 6.11 worker, queue, and reconcile source contracts enforce live pause, leases, and mode safety", () => {
  const outQSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/outbound-queue.ts"),
    "utf8"
  );
  assert.match(outQSrc, /instadm_claim_outbound_jobs_v3/);
  assert.match(outQSrc, /instadm_claim_outbound_jobs_v4/);
  assert.match(outQSrc, /instadm_finish_outbound_job_v2/);
  assert.match(outQSrc, /instadm_reschedule_outbound_rate_limited_v2/);
  assert.match(outQSrc, /evaluateOutboundDispatchPolicy/);

  const outWSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/outbound-worker.ts"),
    "utf8"
  );
  assert.match(outWSrc, /claimOutboundJobsBatchV4/);
  assert.match(outWSrc, /executeLeasedOutboundJob/);

  const sbxSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/sandbox-worker.ts"),
    "utf8"
  );
  assert.match(sbxSrc, /nodeEnv === "production"/);
  assert.match(sbxSrc, /SANDBOX_FORBIDDEN_IN_PRODUCTION/);

  const recSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/jobs/reconcile/route.ts"),
    "utf8"
  );
  assert.match(recSrc, /runMaintenanceSuite/);
  assert.match(recSrc, /worker_lease_recovery/);
  assert.match(recSrc, /next_post_scope_reconciliation/);
  assert.match(recSrc, /buffer_post_reconciliation/);

  const runnerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/maintenance/runner.ts"),
    "utf8"
  );
  assert.match(runnerSrc, /reclaimExpiredWorkerLeasesRpc/);
  assert.match(runnerSrc, /resolvePendingNextPostScopes/);
  assert.match(runnerSrc, /resolveArmedBufferAutomations/);
  assert.match(runnerSrc, /evaluateOutboundDispatchPolicy/);
});
