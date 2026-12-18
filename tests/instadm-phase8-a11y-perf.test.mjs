import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");
}

test("Stage 8.10 InstaDM loading skeleton & layout enforce Suspense fallback and mobile overflow guards", () => {
  const loadingSrc = read("app/dashboard/automation/loading.tsx");
  assert.match(loadingSrc, /role="status"/);
  assert.match(loadingSrc, /aria-busy="true"/);

  const layoutSrc = read("app/dashboard/automation/layout.tsx");
  assert.match(layoutSrc, /min-w-0/);
  assert.match(layoutSrc, /overflow-x-hidden/);
});

test("Stage 8.10 Phase 8 UI components avoid sub-4.5:1 muted text and wrap wide tables safely", () => {
  const auditedClients = [
    "components/instadm/overview-client.tsx",
    "components/instadm/content-client.tsx",
    "components/instadm/inbox-client.tsx",
    "components/instadm/accounts-client.tsx",
    "components/instadm/contacts-client.tsx",
    "components/instadm/analytics-client.tsx",
    "components/instadm/integrations-client.tsx",
    "components/instadm/workspace-settings-client.tsx",
  ];

  for (const rel of auditedClients) {
    const src = read(rel);
    assert.equal(
      src.includes("877c8f"),
      false,
      `${rel} must use WCAG AA >=4.5:1 text contrast (#5e5466/#615767) instead of #877c8f`
    );
  }

  for (const tableFile of [
    "components/instadm/contacts-client.tsx",
    "components/instadm/analytics-client.tsx",
    "components/instadm/workspace-settings-client.tsx",
  ]) {
    assert.match(read(tableFile), /overflow-x-auto/);
  }

  const contactsSrc = read("components/instadm/contacts-client.tsx");
  assert.match(contactsSrc, /closeDrawerRef\.current\?\.focus\(\)/);
  assert.match(contactsSrc, /role="dialog"/);
  assert.match(contactsSrc, /aria-modal="true"/);
  assert.match(contactsSrc, /Escape/);
});

test("Stage 8.11 InstaDM SSR pages guard paused workspaces & catch access errors cleanly", () => {
  const ssrPages = [
    "app/dashboard/automation/automations/page.tsx",
    "app/dashboard/automation/contacts/page.tsx",
    "app/dashboard/automation/activity/page.tsx",
    "app/dashboard/automation/integrations/page.tsx",
    "app/dashboard/automation/content/page.tsx",
    "app/dashboard/automation/analytics/page.tsx",
    "app/dashboard/automation/inbox/page.tsx",
    "app/dashboard/automation/settings/page.tsx",
  ];

  for (const rel of ssrPages) {
    const src = read(rel);
    assert.match(src, /instadmPaused/, `${rel} must guard activeWs.instadmPaused cleanly`);
    assert.match(src, /\btry\s*\{[\s\S]*requireInstadmWorkspaceAccess/, `${rel} must wrap requireInstadmWorkspaceAccess in try/catch`);
  }

  const cloudinarySrc = read("lib/server/media/cloudinary.ts");
  assert.match(cloudinarySrc, /causeCode/);
  assert.match(cloudinarySrc, /errName/);

  const prefsSrc = read("app/api/creator/preferences/route.ts");
  assert.match(prefsSrc, /isHttps/);
});
