import test from "node:test";
import assert from "node:assert/strict";
import {
  EXPORT_LIMITS,
  fetchBoundedExportPages,
  POSTGREST_EXPORT_PAGE_SIZE,
  redactManualMessageSendExportRow,
} from "../lib/server/account/export-core.ts";

/** Simulates PostgREST enforcing `[api] max_rows = 1000`. */
function makePostgrestPageFetcher(totalRows, opts = {}) {
  const maxRows = opts.maxRows ?? 1000;
  const rows = Array.from({ length: totalRows }, (_, idx) => ({ id: `row-${idx}` }));
  const calls = [];
  return {
    calls,
    fetchPage: async (from, to, wantCount) => {
      calls.push({ from, to, wantCount });
      if (opts.failOnCall === calls.length) {
        return { data: null, error: { code: "PGRST_ERR", message: "db error" } };
      }
      const requestedEnd = Math.min(to, from + maxRows - 1);
      const slice = rows.slice(from, requestedEnd + 1);
      return {
        data: slice,
        error: null,
        count: opts.omitCount ? null : wantCount ? rows.length : null,
      };
    },
  };
}

test("Step 1 export pagination enforces pageSize < PostgREST max_rows=1000 for 999, 1000, 1001, and 1500 rows", async () => {
  assert.ok(POSTGREST_EXPORT_PAGE_SIZE < 1000);
  assert.equal(EXPORT_LIMITS.instadm_link_clicks, 1000);
  assert.equal(EXPORT_LIMITS.instadm_manual_message_sends, 500);

  for (const [total, expectedLen, expectedTruncated] of [
    [999, 999, false],
    [1000, 1000, false],
    [1001, 1000, true],
    [1500, 1000, true],
  ]) {
    const mock = makePostgrestPageFetcher(total);
    const res = await fetchBoundedExportPages({
      cap: 1000,
      fetchPage: mock.fetchPage,
    });
    assert.equal(res.error, null);
    assert.equal(res.data.length, expectedLen, `total=${total}`);
    assert.equal(res.truncated, expectedTruncated, `total=${total}`);
    assert.equal(res.totalCount, total, `total=${total}`);
    assert.equal(new Set(res.data.map((r) => r.id)).size, expectedLen, `dedup total=${total}`);
    for (const c of mock.calls) {
      assert.ok(c.to - c.from + 1 <= POSTGREST_EXPORT_PAGE_SIZE, "page request must stay <= 500");
    }
  }
});

test("Step 1 export falls back to overflow probe when count header is absent and fails closed on probe/page error", async () => {
  const exactNoCount = makePostgrestPageFetcher(1000, { omitCount: true });
  const rExact = await fetchBoundedExportPages({ cap: 1000, fetchPage: exactNoCount.fetchPage });
  assert.equal(rExact.error, null);
  assert.equal(rExact.data.length, 1000);
  assert.equal(rExact.truncated, false);

  const overNoCount = makePostgrestPageFetcher(1001, { omitCount: true });
  const rOver = await fetchBoundedExportPages({ cap: 1000, fetchPage: overNoCount.fetchPage });
  assert.equal(rOver.error, null);
  assert.equal(rOver.data.length, 1000);
  assert.equal(rOver.truncated, true);

  const probeFail = makePostgrestPageFetcher(1001, { omitCount: true, failOnCall: 3 });
  const rProbeFail = await fetchBoundedExportPages({ cap: 1000, fetchPage: probeFail.fetchPage });
  assert.ok(rProbeFail.error, "probe error must fail closed");
  assert.equal(rProbeFail.data.length, 0);

  const page2Fail = makePostgrestPageFetcher(1200, { failOnCall: 2 });
  const rPage2Fail = await fetchBoundedExportPages({ cap: 1000, fetchPage: page2Fail.fetchPage });
  assert.ok(rPage2Fail.error, "page 2 error must fail closed");
  assert.equal(rPage2Fail.data.length, 0);
});

test("Step 1 manual message ledger export redactor strips secrets and internal keys", () => {
  const out = redactManualMessageSendExportRow({
    id: "send-1",
    connection_id: "conn-1",
    actor_user_id: "user-1",
    provider_mode: "sandbox",
    conversation_id: "conv-1",
    message_text: "Hello there",
    status: "sent",
    attempt_count: 1,
    provider_message_id: "pm-1",
    http_status: 200,
    error_code: null,
    definitively_unsent: false,
    sent_at: "2026-12-19T10:00:00.000Z",
    created_at: "2026-12-19T09:59:59.000Z",
    updated_at: "2026-12-19T10:00:00.000Z",
    idempotency_key: "SECRET_KEY_12345",
    request_digest: "deadbeef".repeat(8),
    recipient_external_id: "ig_user_private_999",
    error_summary: "raw provider error text",
  });
  assert.ok(out);
  assert.equal(out.id, "send-1");
  assert.equal("idempotency_key" in out, false);
  assert.equal("request_digest" in out, false);
  assert.equal("recipient_external_id" in out, false);
  assert.equal("error_summary" in out, false);
});
