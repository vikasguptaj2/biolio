import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  filterInboxConversations,
  getActiveAccountCooldownSeconds,
  INBOX_REPLY_TEXT_MAX,
  mapInboxDispatchFailure,
  sortMessagesOldestFirst,
  validateInboxReplyInput,
} from "../lib/server/instadm/inbox/core.ts";
import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

test("Stage 8.3 inbox core validates reply bounds, cooldowns, thread sorting, and Phase 7 error taxonomy", () => {
  assert.equal(INBOX_REPLY_TEXT_MAX, 640);

  const badEmpty = validateInboxReplyInput({
    conversationId: "",
    recipientId: "",
    text: "   ",
  });
  assert.equal(badEmpty.ok, false);
  if (!badEmpty.ok) {
    assert.ok(badEmpty.fields.conversationId?.length);
    assert.ok(badEmpty.fields.recipientId?.length);
    assert.ok(badEmpty.fields.text?.length);
  }

  const badTooLong = validateInboxReplyInput({
    conversationId: "conv_1",
    recipientId: "user_1",
    text: "x".repeat(INBOX_REPLY_TEXT_MAX + 1),
  });
  assert.equal(badTooLong.ok, false);

  const good = validateInboxReplyInput({
    conversationId: " conv_1 ",
    recipientId: " user_1 ",
    text: "  Hello back!  ",
  });
  assert.deepEqual(good, {
    ok: true,
    conversationId: "conv_1",
    recipientId: "user_1",
    text: "Hello back!",
  });

  const nowMs = Date.parse("2026-12-18T10:00:00.000Z");
  assert.equal(getActiveAccountCooldownSeconds(null, nowMs), null);
  assert.equal(
    getActiveAccountCooldownSeconds("2026-12-18T09:59:59.000Z", nowMs),
    null
  );
  assert.equal(
    getActiveAccountCooldownSeconds("2026-12-18T10:02:00.000Z", nowMs),
    120
  );

  const winErr = mapInboxDispatchFailure({
    ok: false,
    outcome: "window_closed",
    providerMode: "sandbox",
    confirmationSemantics: "provider_accepted_not_read_receipt",
    providerMessageId: null,
    httpStatus: 400,
    errorCode: "MESSAGING_WINDOW_CLOSED",
    errorSubcode: "2534022",
    sanitizedSummary: "24h window closed",
    retryAfterSeconds: null,
    cooldownSeconds: null,
    definitivelyUnsent: true,
  });
  assert.equal(winErr.status, 409);
  assert.equal(winErr.code, "MESSAGING_WINDOW_CLOSED");

  const unknownErr = mapInboxDispatchFailure({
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
  });
  assert.equal(unknownErr.status, 504);

  const convs = [
    {
      id: "c1",
      participant: { id: "u1", username: "ana.rios" },
      lastMessage: "Need the prompt pack",
      updatedAt: "2026-12-18T09:00:00.000Z",
    },
    {
      id: "c2",
      participant: { id: "u2", username: "studio_leo" },
      lastMessage: "Thanks!",
      updatedAt: "2026-12-18T08:00:00.000Z",
    },
  ];
  assert.deepEqual(
    filterInboxConversations(convs, "@ana").map((c) => c.id),
    ["c1"]
  );
  assert.deepEqual(
    filterInboxConversations(convs, "thanks").map((c) => c.id),
    ["c2"]
  );

  const sorted = sortMessagesOldestFirst([
    { id: "m2", text: "Second", fromSelf: true, createdAt: "2026-12-18T10:05:00.000Z" },
    { id: "m1", text: "First", fromSelf: false, createdAt: "2026-12-18T10:00:00.000Z" },
  ]);
  assert.deepEqual(
    sorted.map((m) => m.id),
    ["m1", "m2"]
  );
});

test("Stage 8.3 inbox backend enforces Phase 7 dispatch & rate limits, and standalone UI satisfies UX/i18n rules", () => {
  assert.deepEqual(
    Object.keys(INSTADM_MESSAGES_EN.inbox).sort(),
    Object.keys(INSTADM_MESSAGES_ES.inbox).sort()
  );

  const serviceSrc = readSource("lib/server/instadm/accounts/service.ts");
  assert.ok(serviceSrc.includes("takeOutboundRateSlotV2"));
  assert.ok(serviceSrc.includes("releaseOutboundRateSlotV2"));
  assert.ok(serviceSrc.includes("dispatchOutboundViaProvider"));
  assert.ok(serviceSrc.includes("markConnectionNeedsReauth"));

  const pageSrc = readSource("app/dashboard/automation/inbox/page.tsx");
  assert.match(pageSrc, /export const instant\s*=\s*false\s*;/);
  assert.ok(pageSrc.includes('redirect("/signin")'));

  const inboxSrc = readSource("components/instadm/inbox-client.tsx");
  assert.match(inboxSrc, /useIsHydrated\(\)/);
  assert.equal(/\.toLocale(?:String|DateString|TimeString)\(/.test(inboxSrc), false);
  assert.ok(inboxSrc.includes("formatUtcDateTime"));
  assert.ok(inboxSrc.includes('data-testid="inbox-workspace"'));
  assert.ok(inboxSrc.includes('data-testid="inbox-conversation-item"'));
  assert.ok(inboxSrc.includes('data-testid="inbox-message-item"'));
  assert.ok(inboxSrc.includes('data-testid="inbox-reply-input"'));
  assert.ok(inboxSrc.includes('data-testid="inbox-reply-send"'));
  assert.ok(inboxSrc.includes('data-testid="inbox-window-closed-alert"'));

  const sidebarSrc = readSource("components/dashboard/creator-sidebar.tsx");
  assert.equal(/\/admin/.test(sidebarSrc), false);
});
