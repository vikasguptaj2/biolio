import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

test("Stage 6.13 automation routes set instant=false and expose full workspace navigation", () => {
  const pageFiles = [
    "app/dashboard/automation/page.tsx",
    "app/dashboard/automation/automations/page.tsx",
    "app/dashboard/automation/automations/new/page.tsx",
    "app/dashboard/automation/automations/[id]/page.tsx",
    "app/dashboard/automation/contacts/page.tsx",
    "app/dashboard/automation/activity/page.tsx",
    "app/dashboard/automation/integrations/page.tsx",
  ];

  for (const relPath of pageFiles) {
    const src = readSource(relPath);
    assert.match(
      src,
      /export const instant\s*=\s*false\s*;/,
      `${relPath} must export instant = false`
    );
  }

  const layoutSrc = readSource("app/dashboard/automation/layout.tsx");
  for (const expectedRoute of [
    "/dashboard/automation",
    "/dashboard/automation/automations",
    "/dashboard/automation/contacts",
    "/dashboard/automation/activity",
    "/dashboard/automation/accounts",
    "/dashboard/automation/integrations",
    "/dashboard/automation/workspaces",
    "/dashboard/automation/team",
    "/dashboard/bio",
  ]) {
    assert.ok(
      layoutSrc.includes(`"${expectedRoute}"`),
      `automation layout must navigate to ${expectedRoute}`
    );
  }
});

test("Stage 6.13 client components guard hydration and format dates strictly in UTC", () => {
  const helpersSrc = readSource("components/instadm/ui-helpers.ts");
  assert.ok(
    helpersSrc.includes('"en-US"') && helpersSrc.includes('timeZone: "UTC"'),
    "ui-helpers.ts must format dates using en-US UTC timezone"
  );
  assert.equal(
    /\.toLocale(?:String|DateString|TimeString)\(\s*(?:undefined\s*,|\))/.test(
      helpersSrc
    ),
    false,
    "ui-helpers.ts must never use locale-ambiguous date formatting"
  );

  const clientFiles = [
    "components/instadm/overview-client.tsx",
    "components/instadm/automations-client.tsx",
    "components/instadm/automation-builder-client.tsx",
    "components/instadm/contacts-client.tsx",
    "components/instadm/activity-client.tsx",
    "components/instadm/integrations-client.tsx",
  ];

  for (const relPath of clientFiles) {
    const src = readSource(relPath);
    assert.match(
      src,
      /useIsHydrated\(\)/,
      `${relPath} must guard interactive buttons with useIsHydrated()`
    );
    assert.equal(
      /\.toLocale(?:String|DateString|TimeString)\(/.test(src),
      false,
      `${relPath} must delegate date formatting to ui-helpers UTC formatters`
    );
    assert.ok(
      src.includes("formatUtcDateTime") || src.includes("formatUtcShortDate"),
      `${relPath} must use deterministic UTC date helpers`
    );
  }
});

test("Stage 6.13 Contacts, Activity, Buffer Integrations, and Sandbox Simulator wire full API flows", () => {
  const contactsSrc = readSource("components/instadm/contacts-client.tsx");
  assert.ok(contactsSrc.includes("/api/instadm/contacts?"));
  assert.ok(contactsSrc.includes("Following"));
  assert.ok(contactsSrc.includes("Not following"));
  assert.ok(contactsSrc.includes("Unknown"));

  const activitySrc = readSource("components/instadm/activity-client.tsx");
  for (const expectedStatus of [
    '"PENDING"',
    '"AWAITING_TAP"',
    '"AWAITING_FOLLOW"',
    '"SENT"',
    '"FAILED"',
    '"SKIPPED"',
  ]) {
    assert.ok(
      activitySrc.includes(expectedStatus),
      `activity-client.tsx must support ${expectedStatus} filter`
    );
  }
  assert.ok(activitySrc.includes("/api/instadm/activity?"));
  assert.ok(activitySrc.includes("/api/instadm/activity/"));
  assert.ok(activitySrc.includes("/api/instadm/sandbox/accounts/"));
  assert.ok(activitySrc.includes("/taps"));
  assert.ok(activitySrc.includes("/api/instadm/sandbox/workers/run"));

  const integrationsSrc = readSource(
    "components/instadm/integrations-client.tsx"
  );
  assert.ok(integrationsSrc.includes("/api/instadm/integrations/buffer"));
  assert.ok(
    integrationsSrc.includes("/api/instadm/integrations/buffer/organizations")
  );
  assert.ok(
    integrationsSrc.includes("/api/instadm/integrations/buffer/channels")
  );
  assert.ok(
    integrationsSrc.includes("/api/instadm/integrations/buffer/posts")
  );
  assert.ok(
    integrationsSrc.includes("/dashboard/automation/automations/new?bufferPostId=")
  );

  const accountsSrc = readSource("components/instadm/accounts-client.tsx");
  assert.ok(accountsSrc.includes("/api/instadm/sandbox/workers/run"));
  assert.ok(accountsSrc.includes('data-testid="sim-run-workers-btn"'));
  assert.ok(accountsSrc.includes('href="/dashboard/automation/activity"'));
  assert.ok(accountsSrc.includes('href="/dashboard/automation/contacts"'));
});
