import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildWorkerInstanceId,
  computeWorkerPollDelayMs,
  parseWorkerCliArgs,
  validateWorkerRuntimeConfig,
} from "../workers/instadm/runtime-core.ts";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

test("Stage 7.9 parseWorkerCliArgs and buildWorkerInstanceId parse flags and defaults safely", () => {
  const opts = parseWorkerCliArgs(
    [
      "--mode=live",
      "--once",
      "--batch-size",
      "25",
      "--lease-seconds=90",
      "--poll-ms=1500",
      "--worker-id=custom-w1",
      "--base-url=http://127.0.0.1:3000/",
    ],
    {}
  );
  assert.equal(opts.mode, "live");
  assert.equal(opts.once, true);
  assert.equal(opts.maxCycles, 1);
  assert.equal(opts.batchSize, 25);
  assert.equal(opts.leaseSeconds, 90);
  assert.equal(opts.pollMs, 1500);
  assert.equal(opts.workerId, "custom-w1");
  assert.equal(opts.baseUrl, "http://127.0.0.1:3000");

  const wid = buildWorkerInstanceId({
    mode: "sandbox",
    hostname: "Dev.Host_01",
    pid: 4321,
  });
  assert.equal(wid, "instadm-sandbox-dev-host-01-4321");
});

test("Stage 7.9 validateWorkerRuntimeConfig fails closed for live paused and production sandbox", () => {
  const prodSbx = validateWorkerRuntimeConfig({
    targetMode: "sandbox",
    nodeEnv: "production",
    instadmModeRaw: "sandbox",
    automationPaused: true,
    liveAutomationEnabled: false,
    policyAllowed: true,
    policyCode: "ALLOWED",
    policyReason: "ok",
  });
  assert.equal(prodSbx.allowed, false);
  assert.equal(prodSbx.code, "SANDBOX_FORBIDDEN_IN_PRODUCTION");

  const livePaused = validateWorkerRuntimeConfig({
    targetMode: "live",
    nodeEnv: "production",
    instadmModeRaw: "live",
    automationPaused: true,
    liveAutomationEnabled: true,
    policyAllowed: false,
    policyCode: "AUTOMATION_PAUSED",
    policyReason: "paused",
  });
  assert.equal(livePaused.allowed, false);
  assert.equal(livePaused.code, "LIVE_AUTOMATION_PAUSED");

  const mismatch = validateWorkerRuntimeConfig({
    targetMode: "live",
    nodeEnv: "development",
    instadmModeRaw: "sandbox",
    automationPaused: false,
    liveAutomationEnabled: true,
    policyAllowed: true,
    policyCode: "ALLOWED",
    policyReason: "ok",
  });
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.code, "MODE_MISMATCH");

  const sbxOk = validateWorkerRuntimeConfig({
    targetMode: "sandbox",
    nodeEnv: "development",
    instadmModeRaw: "sandbox",
    automationPaused: true,
    liveAutomationEnabled: false,
    policyAllowed: true,
    policyCode: "ALLOWED",
    policyReason: "ok",
  });
  assert.equal(sbxOk.allowed, true);
});

test("Stage 7.9 computeWorkerPollDelayMs accelerates busy drains and jitters idle waits", () => {
  assert.equal(
    computeWorkerPollDelayMs({ claimedTotal: 10, batchSize: 10, pollMs: 3000 }),
    150
  );
  assert.equal(
    computeWorkerPollDelayMs({
      claimedTotal: 2,
      batchSize: 10,
      pollMs: 3000,
      randomValue: 0.5,
    }),
    3000
  );
  assert.equal(
    computeWorkerPollDelayMs({
      claimedTotal: 0,
      batchSize: 10,
      pollMs: 3000,
      randomValue: 0,
    }),
    2700
  );
});

test("Stage 7.9 standalone worker CLI, endpoint, and legacy drain guard uphold fail-closed operational contracts", () => {
  const runnerSrc = readSource("workers/instadm/outbound-runner.ts");
  assert.match(runnerSrc, /stopQueueWorkerLease/);
  assert.match(runnerSrc, /reclaimExpiredWorkerLeases/);
  assert.match(runnerSrc, /runOutboundEngineBatch/);
  assert.match(runnerSrc, /validateWorkerRuntimeConfig/);

  const routeSrc = readSource("app/api/jobs/instadm-worker/route.ts");
  assert.match(routeSrc, /verifyCronAuth/);
  assert.match(routeSrc, /pausedFeature\("automation"\)/);
  assert.match(routeSrc, /runWorkerIteration/);
  assert.match(routeSrc, /"Cache-Control":\s*"no-store"/);

  const cliSrc = readSource("workers/instadm/run-worker.mjs");
  assert.match(cliSrc, /SIGINT/);
  assert.match(cliSrc, /SIGTERM/);
  assert.match(cliSrc, /\/api\/jobs\/instadm-worker/);

  const drainSrc = readSource("app/api/jobs/drain/route.ts");
  assert.match(drainSrc, /OUTBOUND_WORKER_REQUIRED/);
  assert.match(drainSrc, /status:\s*501/);
});
