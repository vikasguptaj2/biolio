import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MAINTENANCE_TASK_KEYS } from "../lib/server/instadm/maintenance/types.ts";
import {
  calculateMaintenanceRetryDelaySeconds,
  classifyMaintenanceFailure,
  normalizeMaintenanceOutcome,
  runMaintenanceSuiteCore,
  runMaintenanceTaskCore,
  sanitizeMaintenanceSummary,
} from "../lib/server/instadm/maintenance/core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function createInMemoryMaintDeps(initialState = {}) {
  let clockMs = initialState.nowMs ?? Date.UTC(2026, 11, 18, 12, 0, 0);
  const tasks = new Map();
  for (const key of MAINTENANCE_TASK_KEYS) {
    tasks.set(key, {
      taskKey: key,
      status: "idle",
      isEnabled: true,
      fenceToken: 0,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAtMs: null,
      currentRunId: null,
      nextEligibleAtMs: clockMs - 1000,
      lastSucceededAtMs: null,
      consecutiveFailures: 0,
      cadenceSeconds: 1800,
      ...(initialState.tasks?.[key] || {}),
    });
  }
  const runs = [];
  let seq = 1;

  return {
    nowMs: () => clockMs,
    advanceMs: (ms) => {
      clockMs += ms;
    },
    getTask: (k) => tasks.get(k),
    runs,
    async claimTask(params) {
      const t = tasks.get(params.taskKey);
      if (!t) {
        return {
          ok: false,
          code: "UNKNOWN_TASK",
          reclaimedStale: false,
          taskKey: params.taskKey,
          runId: null,
          workerId: null,
          leaseToken: null,
          fenceToken: null,
          leaseExpiresAt: null,
          cadenceSeconds: null,
          nextEligibleAt: null,
          currentLeaseOwner: null,
        };
      }
      if (!t.isEnabled && !params.force) {
        return {
          ok: false,
          code: "TASK_DISABLED",
          reclaimedStale: false,
          taskKey: params.taskKey,
          runId: null,
          workerId: null,
          leaseToken: null,
          fenceToken: null,
          leaseExpiresAt: null,
          cadenceSeconds: null,
          nextEligibleAt: null,
          currentLeaseOwner: null,
        };
      }
      let reclaimedStale = false;
      if (t.status === "running") {
        if (t.leaseExpiresAtMs && t.leaseExpiresAtMs > clockMs) {
          return {
            ok: false,
            code: "ALREADY_RUNNING",
            reclaimedStale: false,
            taskKey: params.taskKey,
            runId: null,
            workerId: null,
            leaseToken: null,
            fenceToken: null,
            leaseExpiresAt: new Date(t.leaseExpiresAtMs).toISOString(),
            cadenceSeconds: t.cadenceSeconds,
            nextEligibleAt: null,
            currentLeaseOwner: t.leaseOwner,
          };
        }
        reclaimedStale = true;
        const prevRun = runs.find((r) => r.id === t.currentRunId);
        if (prevRun && prevRun.status === "running") {
          prevRun.status = "failed";
          prevRun.failureClass = "lease_expired";
          prevRun.errorCode = "MAINTENANCE_LEASE_EXPIRED";
        }
      }

      if (!params.force && !reclaimedStale && t.nextEligibleAtMs > clockMs) {
        return {
          ok: false,
          code: "NOT_DUE",
          reclaimedStale: false,
          taskKey: params.taskKey,
          runId: null,
          workerId: null,
          leaseToken: null,
          fenceToken: null,
          leaseExpiresAt: null,
          cadenceSeconds: t.cadenceSeconds,
          nextEligibleAt: new Date(t.nextEligibleAtMs).toISOString(),
          currentLeaseOwner: null,
        };
      }

      const idNum = seq++;
      const runId = `run-${idNum}`;
      const leaseToken = `lease-${idNum}`;
      const fenceToken = t.fenceToken + 1;
      const leaseSecs = params.leaseSeconds ?? 180;

      t.status = "running";
      t.fenceToken = fenceToken;
      t.leaseOwner = params.workerId;
      t.leaseToken = leaseToken;
      t.leaseExpiresAtMs = clockMs + leaseSecs * 1000;
      t.currentRunId = runId;

      runs.push({
        id: runId,
        taskKey: params.taskKey,
        status: "running",
        failureClass: null,
        fenceToken,
        errorCode: null,
        metrics: {},
      });

      return {
        ok: true,
        code: null,
        reclaimedStale,
        taskKey: params.taskKey,
        runId,
        workerId: params.workerId,
        leaseToken,
        fenceToken,
        leaseExpiresAt: new Date(t.leaseExpiresAtMs).toISOString(),
        cadenceSeconds: t.cadenceSeconds,
        nextEligibleAt: null,
        currentLeaseOwner: params.workerId,
      };
    },
    async renewLease(params) {
      const t = tasks.get(params.taskKey);
      if (
        !t ||
        t.status !== "running" ||
        t.currentRunId !== params.runId ||
        t.leaseOwner !== params.workerId ||
        t.leaseToken !== params.leaseToken ||
        t.fenceToken !== params.fenceToken ||
        !t.leaseExpiresAtMs ||
        t.leaseExpiresAtMs <= clockMs
      ) {
        return false;
      }
      t.leaseExpiresAtMs = clockMs + (params.leaseSeconds ?? 180) * 1000;
      return true;
    },
    async completeTask(payload) {
      const t = tasks.get(payload.taskKey);
      if (
        !t ||
        t.status !== "running" ||
        t.currentRunId !== payload.runId ||
        t.leaseOwner !== payload.workerId ||
        t.leaseToken !== payload.leaseToken ||
        t.fenceToken !== payload.fenceToken ||
        !t.leaseExpiresAtMs ||
        t.leaseExpiresAtMs <= clockMs
      ) {
        return {
          ok: false,
          code: "STALE_WORKER_COMMIT",
          taskKey: payload.taskKey,
          runId: payload.runId,
          status: t?.status ?? null,
          durationMs: null,
          consecutiveFailures: t?.consecutiveFailures ?? null,
          nextEligibleAt: null,
        };
      }

      const run = runs.find((r) => r.id === payload.runId);
      if (run) {
        run.status = payload.status;
        run.failureClass = payload.failureClass ?? null;
        run.errorCode = payload.errorCode ?? null;
        run.metrics = payload.metrics ?? {};
      }

      t.status = payload.status;
      t.leaseOwner = null;
      t.leaseToken = null;
      t.leaseExpiresAtMs = null;
      t.currentRunId = null;
      if (payload.status === "succeeded") {
        t.lastSucceededAtMs = clockMs;
        t.consecutiveFailures = 0;
      } else if (payload.status === "failed" || payload.status === "partial_failure") {
        t.consecutiveFailures += 1;
      }
      const delaySecs =
        payload.nextEligibleDelaySeconds ??
        calculateMaintenanceRetryDelaySeconds(
          payload.failureClass ?? null,
          t.consecutiveFailures,
          t.cadenceSeconds
        );
      t.nextEligibleAtMs = clockMs + delaySecs * 1000;

      return {
        ok: true,
        code: null,
        taskKey: payload.taskKey,
        runId: payload.runId,
        status: payload.status,
        durationMs: 25,
        consecutiveFailures: t.consecutiveFailures,
        nextEligibleAt: new Date(t.nextEligibleAtMs).toISOString(),
      };
    },
  };
}

test("Stage 9.1 enumerates 11 canonical tasks & sanitizes secrets cleanly", () => {
  assert.equal(MAINTENANCE_TASK_KEYS.length, 11);
  assert.ok(MAINTENANCE_TASK_KEYS.includes("instagram_token_refresh"));
  assert.ok(MAINTENANCE_TASK_KEYS.includes("credential_encryption_rotation"));
  assert.ok(MAINTENANCE_TASK_KEYS.includes("worker_lease_recovery"));
  assert.ok(MAINTENANCE_TASK_KEYS.includes("meta_data_deletion_reconciliation"));
  assert.ok(MAINTENANCE_TASK_KEYS.includes("abandoned_instadm_asset_cleanup"));

  const sanitized = sanitizeMaintenanceSummary(
    new Error("HTTP 401 Bearer secret_token_123456789?access_token=abc123&code=xyz")
  );
  assert.doesNotMatch(sanitized, /secret_token_123456789/);
  assert.doesNotMatch(sanitized, /abc123/);
  assert.doesNotMatch(sanitized, /xyz/);
});

test("Stage 9.1 concurrent claim conflicts, duplicate NOT_DUE guard & expired lease takeover", async () => {
  const deps = createInMemoryMaintDeps();

  // First worker holds lease; second concurrent claim fails safely with ALREADY_RUNNING
  let secondClaimDuringExecution = null;
  const firstRun = await runMaintenanceTaskCore(
    {
      taskKey: "worker_lease_recovery",
      workerId: "worker-a",
      triggerSource: "cron_reconcile",
      leaseSeconds: 60,
      handler: async () => {
        secondClaimDuringExecution = await runMaintenanceTaskCore(
          {
            taskKey: "worker_lease_recovery",
            workerId: "worker-b",
            triggerSource: "worker_iteration",
            handler: async () => ({ status: "succeeded" }),
          },
          deps
        );
        return { status: "succeeded", itemsScanned: 3, itemsProcessed: 3 };
      },
    },
    deps
  );

  assert.equal(firstRun.claimed, true);
  assert.equal(firstRun.status, "succeeded");
  assert.equal(secondClaimDuringExecution?.claimed, false);
  assert.equal(secondClaimDuringExecution?.claimCode, "ALREADY_RUNNING");

  // Immediate repeat without force respects NOT_DUE cadence guard
  const dupRun = await runMaintenanceTaskCore(
    {
      taskKey: "worker_lease_recovery",
      workerId: "worker-a",
      triggerSource: "system_reap",
      handler: async () => {
        throw new Error("Should not run when not due");
      },
    },
    deps
  );
  assert.equal(dupRun.claimed, false);
  assert.equal(dupRun.claimCode, "NOT_DUE");

  // Simulated worker crash -> expired lease is reclaimed cleanly and old worker commit rejected as STALE_WORKER_COMMIT
  let innerTakeoverResult = null;
  const crashedWorkerResult = await runMaintenanceTaskCore(
    {
      taskKey: "next_post_scope_reconciliation",
      workerId: "worker-crashed",
      triggerSource: "cron_reconcile",
      leaseSeconds: 30,
      handler: async () => {
        deps.advanceMs(35_000);
        innerTakeoverResult = await runMaintenanceTaskCore(
          {
            taskKey: "next_post_scope_reconciliation",
            workerId: "worker-recovery",
            triggerSource: "system_reap",
            handler: async () => ({
              status: "succeeded",
              itemsScanned: 2,
              itemsProcessed: 2,
            }),
          },
          deps
        );
        return { status: "succeeded", itemsScanned: 1, itemsProcessed: 1 };
      },
    },
    deps
  );

  assert.equal(innerTakeoverResult?.claimed, true);
  assert.equal(innerTakeoverResult?.reclaimedStale, true);
  assert.equal(innerTakeoverResult?.status, "succeeded");
  assert.equal(crashedWorkerResult.staleCommit, true);
  assert.equal(crashedWorkerResult.status, "failed");
  assert.equal(crashedWorkerResult.errorCode, "STALE_WORKER_COMMIT");
  assert.equal(deps.runs.find((r) => r.id === crashedWorkerResult.runId)?.status, "failed");
});

test("Stage 9.1 partial failure classification, retry backoff & suite deadline enforcement", async () => {
  const deps = createInMemoryMaintDeps();
  const initialSuccess = await runMaintenanceTaskCore(
    {
      taskKey: "buffer_post_reconciliation",
      workerId: "worker-1",
      triggerSource: "cron_reconcile",
      handler: async () => ({ status: "succeeded", itemsScanned: 5, itemsProcessed: 5 }),
    },
    deps
  );
  assert.equal(initialSuccess.status, "succeeded");
  const prevSuccessAt = deps.getTask("buffer_post_reconciliation").lastSucceededAtMs;
  assert.ok(prevSuccessAt !== null);

  // Mixed outcome normalizes automatically to partial_failure and preserves prior lastSucceededAtMs
  const partialRes = await runMaintenanceTaskCore(
    {
      taskKey: "buffer_post_reconciliation",
      workerId: "worker-1",
      triggerSource: "cron_reconcile",
      force: true,
      handler: async () => ({
        status: "succeeded",
        itemsScanned: 4,
        itemsProcessed: 2,
        itemsFailed: 2,
      }),
    },
    deps
  );
  assert.equal(partialRes.status, "partial_failure");
  assert.equal(partialRes.failureClass, "partial");
  assert.equal(deps.getTask("buffer_post_reconciliation").lastSucceededAtMs, prevSuccessAt);
  assert.equal(deps.getTask("buffer_post_reconciliation").consecutiveFailures, 1);

  assert.equal(classifyMaintenanceFailure(new Error("429 RATE_LIMIT")).failureClass, "rate_limited");
  assert.equal(classifyMaintenanceFailure({ code: "FEATURE_PAUSED", message: "Paused" }).failureClass, "paused_by_policy");
  assert.equal(
    normalizeMaintenanceOutcome({ status: "succeeded", itemsScanned: 3, itemsProcessed: 0, itemsFailed: 3 }).status,
    "failed"
  );

  // Suite enforces shared time budget and defers remaining tasks cleanly
  const suite = await runMaintenanceSuiteCore(
    {
      taskKeys: [
        "account_deletion_reconciliation",
        "mfa_recovery_reconciliation",
        "meta_data_deletion_reconciliation",
      ],
      workerId: "suite-worker",
      triggerSource: "cron_reconcile",
      force: true,
      budgetMs: 2_000,
      handlers: {
        account_deletion_reconciliation: async () => {
          deps.advanceMs(2_500);
          return { status: "succeeded", itemsScanned: 1, itemsProcessed: 1 };
        },
        mfa_recovery_reconciliation: async () => {
          throw new Error("Should not invoke after deadline exceeded");
        },
        meta_data_deletion_reconciliation: async () => {
          throw new Error("Should not invoke after deadline exceeded");
        },
      },
    },
    deps
  );

  assert.equal(suite.budgetExceeded, true);
  assert.equal(suite.completedTasks, 1);
  assert.equal(suite.skippedTasks, 2);
  assert.equal(suite.results.mfa_recovery_reconciliation?.errorCode, "BUDGET_EXCEEDED");
});

test("Stage 9.1 routes wire maintenance orchestrator while preserving vercel.json crons", () => {
  const vercelJson = JSON.parse(fs.readFileSync(path.join(WEB_ROOT, "vercel.json"), "utf8"));
  assert.equal(vercelJson.crons.length, 2);
  assert.deepEqual(
    vercelJson.crons.map((c) => c.path),
    ["/api/jobs/reconcile", "/api/jobs/purge"]
  );

  const reconcileRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/jobs/reconcile/route.ts"),
    "utf8"
  );
  assert.match(reconcileRoute, /runMaintenanceSuite/);
  assert.match(reconcileRoute, /account_deletion_reconciliation/);
  assert.match(reconcileRoute, /meta_data_deletion_reconciliation/);
  assert.match(reconcileRoute, /worker_lease_recovery/);

  const purgeRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/jobs/purge/route.ts"),
    "utf8"
  );
  assert.match(purgeRoute, /runMaintenanceSuite/);
  assert.match(purgeRoute, /privacy_retention_cleanup/);
  assert.match(purgeRoute, /expired_invite_oauth_cleanup/);

  const refreshRoute = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/jobs/refresh-tokens/route.ts"),
    "utf8"
  );
  assert.match(refreshRoute, /runMaintenanceTask/);
  assert.match(refreshRoute, /instagram_token_refresh/);
});
