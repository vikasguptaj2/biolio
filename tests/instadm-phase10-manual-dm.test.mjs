import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  evaluateInboundMessagingWindow,
  executeDurableManualMessageSend,
  InboxOperationError,
  validateManualMessageSendInput,
} from "../lib/server/instadm/inbox/core.ts";

function sha256Hex(s) {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

function createHarness(overrides = {}) {
  const now = Date.parse("2026-12-19T06:00:00.000Z");
  const intents = new Map();
  let dispatchCalls = 0;
  let lastRecipient = null;
  let rateSlotsTaken = 0;
  let rateSlotsReleased = 0;
  let authFailures = 0;
  let rateLimitedEvents = 0;
  let seq = 0;

  const baseDeps = {
    workspaceId: "ws-1",
    connectionId: "conn-1",
    providerMode: "sandbox",
    isPaused: false,
    status: "connected",
    cooldownUntilIso: null,
    nowMs: () => now,
    sha256Hex,
    resolveConversation: async (convId) => {
      if (convId !== "conv-ok") return null;
      return {
        conversationId: "conv-ok",
        participantId: "authoritative-ig-user-1",
        latestInboundAt: "2026-12-19T05:00:00.000Z",
      };
    },
    claimSend: async ({ conversationId, recipientId, idempotencyKey, requestDigest, text }) => {
      const existing = intents.get(idempotencyKey);
      if (!existing) {
        seq += 1;
        const rec = {
          id: `send-${seq}`,
          status: "sending",
          attemptCount: 1,
          providerMessageId: null,
          sentAt: null,
          errorCode: null,
          errorSummary: null,
          createdAt: new Date(now).toISOString(),
          requestDigest,
          conversationId,
          recipientId,
          text,
        };
        intents.set(idempotencyKey, rec);
        return { ok: true, action: "dispatch", send: rec };
      }
      if (existing.requestDigest !== requestDigest) {
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_KEY_REUSED",
          message: "Reused key with different payload.",
        };
      }
      if (existing.status === "sent") return { ok: true, action: "replay_sent", send: existing };
      if (existing.status === "outcome_unknown")
        return { ok: true, action: "replay_unknown", send: existing };
      if (existing.status === "sending") return { ok: true, action: "in_flight", send: existing };
      existing.status = "sending";
      existing.attemptCount += 1;
      return { ok: true, action: "dispatch", send: existing };
    },
    finalizeSend: async (u) => {
      for (const rec of intents.values()) {
        if (rec.id !== u.sendId) continue;
        rec.status = u.status;
        rec.providerMessageId = u.providerMessageId ?? rec.providerMessageId;
        rec.errorCode = u.errorCode ?? null;
        rec.errorSummary = u.errorSummary ?? null;
        if (u.status === "sent") rec.sentAt = new Date(now).toISOString();
        return { ok: true, send: rec };
      }
      return { ok: false, message: "not found" };
    },
    takeRateSlot: async () => {
      rateSlotsTaken += 1;
      return { allowed: true, code: null, slotId: `slot-${rateSlotsTaken}` };
    },
    releaseRateSlot: async () => {
      rateSlotsReleased += 1;
    },
    dispatchOutbound: async ({ recipientId }) => {
      dispatchCalls += 1;
      lastRecipient = recipientId;
      return {
        ok: true,
        outcome: "confirmed_acceptance",
        providerMode: "sandbox",
        confirmationSemantics: "provider_accepted_not_read_receipt",
        providerMessageId: `prov_msg_${dispatchCalls}`,
        httpStatus: 200,
        errorCode: null,
        errorSubcode: null,
        sanitizedSummary: "ok",
        retryAfterSeconds: null,
        cooldownSeconds: null,
        definitivelyUnsent: false,
      };
    },
    onAuthFailure: async () => {
      authFailures += 1;
    },
    onRateLimited: async () => {
      rateLimitedEvents += 1;
    },
  };

  return {
    deps: { ...baseDeps, ...overrides },
    getStats: () => ({
      dispatchCalls,
      lastRecipient,
      rateSlotsTaken,
      rateSlotsReleased,
      authFailures,
      rateLimitedEvents,
      intents,
    }),
  };
}

test("Phase 10.2 validates idempotency key and messaging window boundaries", () => {
  const missingKey = validateManualMessageSendInput({
    conversationId: "conv-ok",
    text: "Hi",
  });
  assert.equal(missingKey.ok, false);
  if (!missingKey.ok) assert.equal(missingKey.code, "IDEMPOTENCY_KEY_REQUIRED");

  const validNoClientRecip = validateManualMessageSendInput({
    conversationId: "conv-ok",
    idempotencyKey: "draft_key_0001",
    text: "Hello!",
  });
  assert.equal(validNoClientRecip.ok, true);

  const now = Date.parse("2026-12-19T12:00:00.000Z");
  assert.equal(evaluateInboundMessagingWindow(null, now).open, false);
  assert.equal(
    evaluateInboundMessagingWindow("2026-12-18T11:59:59.000Z", now).open,
    false
  );
  assert.equal(
    evaluateInboundMessagingWindow("2026-12-18T12:00:00.000Z", now).open,
    true
  );
});

test("Phase 10.2 rejects forged recipient, cross-workspace conv, closed window, disconnected & disabled live", async () => {
  const h = createHarness();
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(h.deps, {
        conversationId: "conv-ok",
        recipientId: "forged-victim-id",
        idempotencyKey: "key_forged_1",
        text: "Spoof",
      }),
    (err) => err instanceof InboxOperationError && err.status === 403 && err.code === "RECIPIENT_MISMATCH"
  );
  assert.equal(h.getStats().dispatchCalls, 0);

  await assert.rejects(
    () =>
      executeDurableManualMessageSend(h.deps, {
        conversationId: "conv-other-workspace",
        idempotencyKey: "key_other_ws",
        text: "Cross tenant",
      }),
    (err) => err instanceof InboxOperationError && err.status === 404 && err.code === "CONVERSATION_NOT_FOUND"
  );

  const expired = createHarness({
    resolveConversation: async () => ({
      conversationId: "conv-ok",
      participantId: "u1",
      latestInboundAt: "2026-12-17T00:00:00.000Z",
    }),
  });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(expired.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_expired_1",
        text: "Too late",
      }),
    (err) => err instanceof InboxOperationError && err.status === 409 && err.code === "MESSAGING_WINDOW_CLOSED"
  );
  assert.equal(expired.getStats().rateSlotsTaken, 0);

  const disconnected = createHarness({ status: "needs_reauth" });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(disconnected.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_disc_001",
        text: "Hello",
      }),
    (err) => err instanceof InboxOperationError && err.code === "CHANNEL_NEEDS_REAUTH"
  );

  const disabledLive = createHarness({
    takeRateSlot: async () => ({ allowed: false, code: "AUTOMATION_DISABLED" }),
  });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(disabledLive.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_live_off",
        text: "Blocked",
      }),
    (err) => err instanceof InboxOperationError && err.status === 423 && err.code === "AUTOMATION_DISABLED"
  );
  assert.equal(disabledLive.getStats().intents.get("key_live_off").status, "failed_unsent");
});

test("Phase 10.2 deduplicates double-click/duplicate/concurrent sends and resolves recipient server-side", async () => {
  const h = createHarness();
  const first = await executeDurableManualMessageSend(h.deps, {
    conversationId: "conv-ok",
    idempotencyKey: "key_same_001",
    text: "Thanks!",
  });
  assert.equal(first.replayed, false);
  assert.equal(first.providerMessageId, "prov_msg_1");
  assert.equal(h.getStats().lastRecipient, "authoritative-ig-user-1");

  const dup = await executeDurableManualMessageSend(h.deps, {
    conversationId: "conv-ok",
    idempotencyKey: "key_same_001",
    text: "Thanks!",
  });
  assert.equal(dup.replayed, true);
  assert.equal(dup.providerMessageId, "prov_msg_1");
  assert.equal(h.getStats().dispatchCalls, 1);
  assert.equal(h.getStats().rateSlotsTaken, 1);

  await assert.rejects(
    () =>
      executeDurableManualMessageSend(h.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_same_001",
        text: "Tampered text",
      }),
    (err) => err instanceof InboxOperationError && err.status === 409 && err.code === "IDEMPOTENCY_KEY_REUSED"
  );

  // Concurrent double-submit race
  let releaseProvider;
  const slow = createHarness({
    dispatchOutbound: () =>
      new Promise((resolve) => {
        releaseProvider = () =>
          resolve({
            ok: true,
            outcome: "confirmed_acceptance",
            providerMode: "sandbox",
            confirmationSemantics: "provider_accepted_not_read_receipt",
            providerMessageId: "prov_race_1",
            httpStatus: 200,
            errorCode: null,
            errorSubcode: null,
            sanitizedSummary: "ok",
            retryAfterSeconds: null,
            cooldownSeconds: null,
            definitivelyUnsent: false,
          });
      }),
  });
  const p1 = executeDurableManualMessageSend(slow.deps, {
    conversationId: "conv-ok",
    idempotencyKey: "key_race_001",
    text: "One send only",
  });
  const p2 = executeDurableManualMessageSend(slow.deps, {
    conversationId: "conv-ok",
    idempotencyKey: "key_race_001",
    text: "One send only",
  });
  await assert.rejects(
    () => p2,
    (err) => err instanceof InboxOperationError && err.status === 409 && err.code === "MESSAGE_SEND_IN_FLIGHT"
  );
  releaseProvider();
  const r1 = await p1;
  assert.equal(r1.providerMessageId, "prov_race_1");
});

test("Phase 10.2 handles timeout, 429, missing provider message ID, and DB failure after provider success", async () => {
  const timeoutH = createHarness({
    dispatchOutbound: async () => ({
      ok: false,
      outcome: "outcome_unknown",
      providerMode: "live",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: null,
      httpStatus: 504,
      errorCode: "TIMEOUT",
      errorSubcode: null,
      sanitizedSummary: "Gateway timeout",
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: false,
    }),
  });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(timeoutH.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_timeout_1",
        text: "Hello",
      }),
    (err) => err instanceof InboxOperationError && err.status === 504
  );
  assert.equal(timeoutH.getStats().rateSlotsReleased, 0);
  // Retrying same idempotency key must stay replay_unknown (no blind resend)
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(timeoutH.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_timeout_1",
        text: "Hello",
      }),
    (err) => err instanceof InboxOperationError && err.status === 504
  );

  const rateH = createHarness({
    dispatchOutbound: async () => ({
      ok: false,
      outcome: "rate_limited",
      providerMode: "live",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: null,
      httpStatus: 429,
      errorCode: "RATE_LIMITED",
      errorSubcode: null,
      sanitizedSummary: "429",
      retryAfterSeconds: 60,
      cooldownSeconds: 60,
      definitivelyUnsent: true,
    }),
  });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(rateH.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_429_0001",
        text: "Hello",
      }),
    (err) => err instanceof InboxOperationError && err.status === 429
  );
  assert.equal(rateH.getStats().rateSlotsReleased, 1);
  assert.equal(rateH.getStats().rateLimitedEvents, 1);
  assert.equal(rateH.getStats().intents.get("key_429_0001").status, "failed_unsent");

  const missingIdH = createHarness({
    dispatchOutbound: async () => ({
      ok: true,
      outcome: "confirmed_acceptance",
      providerMode: "live",
      confirmationSemantics: "provider_accepted_not_read_receipt",
      providerMessageId: "   ",
      httpStatus: 200,
      errorCode: null,
      errorSubcode: null,
      sanitizedSummary: "empty id",
      retryAfterSeconds: null,
      cooldownSeconds: null,
      definitivelyUnsent: false,
    }),
  });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(missingIdH.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_empty_id",
        text: "Hello",
      }),
    (err) => err instanceof InboxOperationError && err.status === 504 && err.code === "OUTCOME_UNKNOWN"
  );
  assert.equal(missingIdH.getStats().intents.get("key_empty_id").status, "outcome_unknown");

  const dbFailAfterOk = createHarness({
    finalizeSend: async (u) => {
      if (u.status === "sent") return { ok: false, message: "db unavailable" };
      return { ok: true, send: { id: u.sendId, status: u.status, attemptCount: 1, providerMessageId: null, sentAt: null, errorCode: null, errorSummary: null, createdAt: "2026-12-19T06:00:00.000Z" } };
    },
  });
  await assert.rejects(
    () =>
      executeDurableManualMessageSend(dbFailAfterOk.deps, {
        conversationId: "conv-ok",
        idempotencyKey: "key_dbfail_1",
        text: "Hello",
      }),
    (err) =>
      err instanceof InboxOperationError &&
      err.status === 503 &&
      err.code === "MESSAGE_PERSISTENCE_FAILED" &&
      err.message.includes("prov_msg_1")
  );
});

test("Phase 10.2 both Inbox UI clients send Idempotency-Key and never send client recipientId", () => {
  const root = process.cwd();
  for (const rel of [
    "components/instadm/inbox-client.tsx",
    "components/instadm/accounts-client.tsx",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const sendFnStart = src.indexOf("async function handleSendReply");
    assert.ok(sendFnStart !== -1, `${rel} must define handleSendReply`);
    const sendFnSlice = src.slice(sendFnStart, sendFnStart + 1800);
    assert.match(
      sendFnSlice,
      /"Idempotency-Key"\s*:/,
      `${rel} handleSendReply must send Idempotency-Key header`
    );
    assert.doesNotMatch(
      sendFnSlice,
      /\brecipientId\b/,
      `${rel} handleSendReply must never send client recipientId`
    );
  }
});
