import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  classifyQueueFailure,
  computeRetryBackoffSeconds,
  shouldDeadLetterOnFailure,
} from "../lib/server/instadm/queue/retry-policy.ts";

test("Queue failure classifier distinguishes retryable, permanent, and outcome_unknown cleanly", () => {
  const rateLimit = classifyQueueFailure({
    kind: "rate_limit",
    code: "META_RATE_LIMITED",
    message: "Too many calls",
    retryAfterSeconds: 90,
  });
  assert.equal(rateLimit.retryable, true);
  assert.equal(rateLimit.outcomeUnknown, false);
  assert.equal(rateLimit.suggestedDelaySeconds, 90);

  const transient = classifyQueueFailure({
    kind: "transient",
    code: "META_NETWORK_TRANSIENT",
    message: "Socket timeout",
  });
  assert.equal(transient.retryable, true);
  assert.equal(transient.outcomeUnknown, false);

  const outcomeUnknown = classifyQueueFailure({
    kind: "outcome_unknown",
    code: "META_OUTCOME_UNKNOWN",
    message: "POST socket closed after write",
  });
  assert.equal(outcomeUnknown.retryable, false);
  assert.equal(outcomeUnknown.outcomeUnknown, true);

  for (const permanentKind of [
    "auth",
    "permission",
    "rejected",
    "window_closed",
    "private_reply_used",
    "comment_ineligible",
    "unsupported_account",
  ]) {
    const res = classifyQueueFailure({
      kind: permanentKind,
      code: `CODE_${permanentKind}`,
      message: "Non-retryable",
    });
    assert.equal(res.retryable, false, `${permanentKind} must not retry`);
    assert.equal(res.outcomeUnknown, false);
  }

  // Raw tokens are redacted from persisted queue failure messages
  const withSecret = classifyQueueFailure(
    new Error("Upstream failure with Bearer top_secret_bearer_token_999 and EAAabcdef123456789")
  );
  assert.equal(withSecret.message.includes("top_secret_bearer_token_999"), false);
  assert.equal(withSecret.message.includes("EAAabcdef123456789"), false);
  assert.ok(withSecret.message.includes("[REDACTED]") || withSecret.message.includes("[TOKEN_REDACTED]"));

  const pgSerialization = classifyQueueFailure({ code: "40001", message: "could not serialize" });
  assert.equal(pgSerialization.retryable, true);

  const validationErr = classifyQueueFailure(new TypeError("Malformed event validation"));
  assert.equal(validationErr.retryable, false);
});

test("Exponential retry backoff respects bounds, Retry-After floor, and jitter", () => {
  const attempt1Mid = computeRetryBackoffSeconds({
    attemptCount: 1,
    baseDelaySeconds: 10,
    jitterRatio: 0.2,
    randomValue: 0.5,
  });
  assert.equal(attempt1Mid, 10);

  const attempt3Mid = computeRetryBackoffSeconds({
    attemptCount: 3,
    baseDelaySeconds: 10,
    jitterRatio: 0.2,
    randomValue: 0.5,
  });
  assert.equal(attempt3Mid, 40);

  const withRetryAfter = computeRetryBackoffSeconds({
    attemptCount: 1,
    baseDelaySeconds: 10,
    retryAfterSeconds: 120,
    jitterRatio: 0,
  });
  assert.equal(withRetryAfter, 120);

  const capped = computeRetryBackoffSeconds({
    attemptCount: 10,
    baseDelaySeconds: 60,
    maxDelaySeconds: 300,
    jitterRatio: 0.2,
    randomValue: 1,
  });
  assert.equal(capped, 300);

  assert.equal(shouldDeadLetterOnFailure(1, 5, false), true);
  assert.equal(shouldDeadLetterOnFailure(4, 5, true), false);
  assert.equal(shouldDeadLetterOnFailure(5, 5, true), true);
});

test("Phase 5 Queue Architecture Contract: private PG RPCs, live paused deferral, smoke isolation, and zero Redis/BullMQ", () => {
  const root = process.cwd();
  for (const rel of [
    "lib/server/instadm/queue/repository.ts",
    "lib/server/instadm/queue/inbound-queue.ts",
    "lib/server/instadm/queue/outbound-queue.ts",
    "lib/server/instadm/queue/lease-manager.ts",
    "lib/server/instadm/queue/dead-letter.ts",
    "lib/server/instadm/queue/health.ts",
    "workers/instadm/queue-smoke-test.ts",
  ]) {
    const full = path.join(root, rel);
    assert.ok(fs.existsSync(full), `Missing Phase 5 queue module: ${rel}`);
    const src = fs.readFileSync(full, "utf8");
    assert.doesNotMatch(
      src,
      /(?:import|from|require)\s*(?:\(\s*)?["'](?:bullmq|ioredis|redis|@nestjs|@prisma)/i,
      `${rel} must not introduce Redis, BullMQ, NestJS, or Prisma`
    );
  }

  const inboundSrc = fs.readFileSync(
    path.join(root, "lib/server/instadm/queue/inbound-queue.ts"),
    "utf8"
  );
  assert.match(inboundSrc, /LIVE_AUTOMATION_PAUSED/);
  assert.match(inboundSrc, /resolveWebhookConnection/);

  const smokeSrc = fs.readFileSync(
    path.join(root, "workers/instadm/queue-smoke-test.ts"),
    "utf8"
  );
  assert.match(smokeSrc, /provider_mode !== "sandbox"/);
  assert.match(smokeSrc, /SMOKE_WORKER_SKIP/);
});
