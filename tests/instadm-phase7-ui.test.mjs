import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

test("Stage 7.8 Activity UI renders send attempts, reconciliation, unsent cancel, and versioned links with UTC & hydration safety", () => {
  const activitySrc = readSource("components/instadm/activity-client.tsx");

  assert.match(activitySrc, /useIsHydrated\(\)/);
  assert.equal(
    /\.toLocale(?:String|DateString|TimeString)\(/.test(activitySrc),
    false,
    "activity-client.tsx must use ui-helpers UTC formatters exclusively"
  );
  assert.ok(activitySrc.includes("formatUtcDateTime"));
  assert.ok(activitySrc.includes('"OUTCOME_UNKNOWN"'));
  assert.ok(activitySrc.includes("activity-send-attempts"));
  assert.ok(activitySrc.includes("activity-send-attempt-row"));
  assert.ok(activitySrc.includes("reconcile-panel-"));
  assert.ok(activitySrc.includes("reconcile-accept-"));
  assert.ok(activitySrc.includes("reconcile-not-sent-"));
  assert.ok(activitySrc.includes("activity-cancel-action-"));
  assert.ok(activitySrc.includes("activity-version-links"));
  assert.ok(activitySrc.includes("activity-recovery-audit"));
  assert.ok(activitySrc.includes("handleReconcileAttempt"));
  assert.ok(activitySrc.includes("handleCancelUnsentAction"));
  assert.ok(activitySrc.includes("inboundProcessed"));

  const accountsSrc = readSource("components/instadm/accounts-client.tsx");
  assert.ok(accountsSrc.includes("cooldownUntil"));
  assert.ok(accountsSrc.includes("queueSummary.outboundQueue.outcomeUnknown"));
  assert.ok(accountsSrc.includes("inboundProcessed"));
});
