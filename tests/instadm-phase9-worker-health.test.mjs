import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  classifySingleWorkerLease,
  computeOldestPendingAgeSeconds,
  evaluateWorkerHealthState,
} from "../lib/server/instadm/queue/health-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

const NOW_MS = Date.UTC(2026, 11, 18, 12, 0, 0);

function baseInput(overrides = {}) {
  return {
    nowMs: NOW_MS,
    configValid: true,
    sandboxAllowed: true,
    liveAllowed: false,
    globalKillswitch: false,
    dispatchKillswitch: false,
    workers: [
      {
        workerId: "instadm-sandbox-1-out",
        queueName: "outbound",
        hostname: "host-1",
        status: "active",
        lastHeartbeatAt: new Date(NOW_MS - 10_000).toISOString(),
        leaseExpiresAt: new Date(NOW_MS + 60_000).toISOString(),
        processedCount: 12,
      },
    ],
    inboundPending: 0,
    outboundPending: 0,
    oldestInboundPendingAt: null,
    oldestOutboundPendingAt: null,
    inboundExpiredLeases: 0,
    outboundExpiredLeases: 0,
    inboundDeadLetter: 0,
    outboundDeadLetter: 0,
    outboundUnknown: 0,
    cooldownCount: 0,
    accepted1h: 10,
    failed1h: 0,
    unknown1h: 0,
    avgDispatchMs1h: 145,
    maintenanceFailingTasks: 0,
    maintenanceStaleLeases: 0,
    ...overrides,
  };
}

test("Stage 9.3 evaluateWorkerHealthState classifies all 6 canonical worker health states accurately", () => {
  // 1. healthy
  const healthy = evaluateWorkerHealthState(baseInput());
  assert.equal(healthy.status, "healthy");
  assert.equal(healthy.freshWorkers, 1);
  assert.equal(healthy.alerts.length, 0);
  assert.equal(healthy.avgDispatchMs1h, 145);

  // 2. degraded (outcome_unknown, cooldown, or backlog lag > 300s)
  const degraded = evaluateWorkerHealthState(
    baseInput({
      outboundUnknown: 1,
      cooldownCount: 2,
      oldestOutboundPendingAt: new Date(NOW_MS - 420_000).toISOString(),
      outboundPending: 3,
    })
  );
  assert.equal(degraded.status, "degraded");
  assert.equal(degraded.oldestPendingAgeSeconds, 420);
  assert.ok(degraded.alerts.some((a) => a.code === "OUTCOME_UNKNOWN_PENDING"));
  assert.ok(degraded.alerts.some((a) => a.code === "QUEUE_LAG_HIGH"));
  assert.ok(degraded.alerts.some((a) => a.code === "CONNECTION_COOLDOWN_ACTIVE"));

  // 3. stale_heartbeat
  const stale = evaluateWorkerHealthState(
    baseInput({
      workers: [
        {
          workerId: "instadm-sandbox-crashed",
          queueName: "outbound",
          hostname: "host-1",
          status: "active",
          lastHeartbeatAt: new Date(NOW_MS - 180_000).toISOString(),
          leaseExpiresAt: new Date(NOW_MS - 60_000).toISOString(),
          processedCount: 4,
        },
      ],
    })
  );
  assert.equal(stale.status, "stale_heartbeat");
  assert.equal(stale.staleWorkers, 1);
  assert.ok(stale.alerts.some((a) => a.code === "STALE_WORKER_HEARTBEAT"));

  // 4. offline (zero active workers, stopped lease + pending backlog)
  const offline = evaluateWorkerHealthState(
    baseInput({
      workers: [
        {
          workerId: "instadm-sandbox-stopped",
          queueName: "outbound",
          hostname: "host-1",
          status: "stopped",
          lastHeartbeatAt: new Date(NOW_MS - 600_000).toISOString(),
          leaseExpiresAt: new Date(NOW_MS - 500_000).toISOString(),
          processedCount: 20,
        },
      ],
      outboundPending: 4,
      oldestOutboundPendingAt: new Date(NOW_MS - 45_000).toISOString(),
    })
  );
  assert.equal(offline.status, "offline");
  assert.equal(offline.stoppedWorkers, 1);
  assert.ok(offline.alerts.some((a) => a.code === "NO_ACTIVE_WORKERS_WITH_BACKLOG"));

  // 5. paused (global killswitch or neither mode allowed)
  const paused = evaluateWorkerHealthState(
    baseInput({
      globalKillswitch: true,
    })
  );
  assert.equal(paused.status, "paused");
  assert.ok(paused.alerts.some((a) => a.code === "KILLSWITCH_GLOBAL"));

  // 6. config_unavailable
  const configDown = evaluateWorkerHealthState(
    baseInput({
      configValid: false,
    })
  );
  assert.equal(configDown.status, "config_unavailable");
  assert.ok(configDown.alerts.some((a) => a.code === "CONFIG_UNAVAILABLE"));
});

test("Stage 9.3 worker helpers clamp pending lag & wire queue/health + outbound-runner cleanly", () => {
  assert.equal(
    computeOldestPendingAgeSeconds([null, new Date(NOW_MS + 10_000).toISOString()], NOW_MS),
    0
  );
  assert.equal(computeOldestPendingAgeSeconds([null, undefined], NOW_MS), null);

  const draining = classifySingleWorkerLease(
    {
      workerId: "w-drain",
      queueName: "inbound",
      hostname: "h1",
      status: "draining",
      lastHeartbeatAt: new Date(NOW_MS - 5_000).toISOString(),
      leaseExpiresAt: new Date(NOW_MS + 20_000).toISOString(),
      processedCount: 1,
    },
    NOW_MS
  );
  assert.equal(draining.classification, "draining");

  const healthSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/queue/health.ts"),
    "utf8"
  );
  assert.match(healthSrc, /evaluateWorkerHealthState/);
  assert.match(healthSrc, /healthAssessment/);

  const runnerSrc = fs.readFileSync(
    path.join(WEB_ROOT, "workers/instadm/outbound-runner.ts"),
    "utf8"
  );
  assert.match(runnerSrc, /reclaimExpiredMaintenanceLeasesRpc/);
});
