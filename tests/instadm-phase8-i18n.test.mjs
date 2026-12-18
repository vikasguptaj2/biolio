import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function flattenStrings(obj, prefix = "") {
  const out = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [subK, subV] of flattenStrings(v, key)) {
        out.set(subK, subV);
      }
    } else {
      out.set(key, String(v));
    }
  }
  return out;
}

function extractPlaceholders(str) {
  return [...str.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
}

test("Stage 8.9 full recursive EN & ES dictionary parity, non-empty strings, and placeholders match 100%", () => {
  const enFlat = flattenStrings(INSTADM_MESSAGES_EN);
  const esFlat = flattenStrings(INSTADM_MESSAGES_ES);

  assert.deepEqual([...enFlat.keys()].sort(), [...esFlat.keys()].sort());
  assert.ok(enFlat.size >= 250, `Expected full dictionary coverage, got ${enFlat.size} keys`);

  for (const [key, enVal] of enFlat.entries()) {
    const esVal = esFlat.get(key);
    assert.ok(enVal.trim().length > 0, `Empty EN string for ${key}`);
    assert.ok(esVal && esVal.trim().length > 0, `Empty ES string for ${key}`);
    assert.deepEqual(
      extractPlaceholders(enVal),
      extractPlaceholders(esVal),
      `Placeholder mismatch between EN and ES for key "${key}"`
    );
  }
});

test("Stage 8.9 every InstaDM client surface consumes i18n, hydration guard, and UTC helpers cleanly", () => {
  const clientFiles = [
    "components/instadm/overview-client.tsx",
    "components/instadm/automations-client.tsx",
    "components/instadm/automation-builder-client.tsx",
    "components/instadm/inbox-client.tsx",
    "components/instadm/content-client.tsx",
    "components/instadm/accounts-client.tsx",
    "components/instadm/contacts-client.tsx",
    "components/instadm/activity-client.tsx",
    "components/instadm/analytics-client.tsx",
    "components/instadm/workspaces-client.tsx",
    "components/instadm/team-client.tsx",
    "components/instadm/integrations-client.tsx",
    "components/instadm/workspace-settings-client.tsx",
  ];

  for (const rel of clientFiles) {
    const src = fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");
    assert.match(src, /useInstadmI18n/, `${rel} must consume useInstadmI18n`);
    assert.match(src, /useIsHydrated/, `${rel} must guard hydration with useIsHydrated`);
    assert.equal(
      /\.toLocale\w*\s*\(/.test(src),
      false,
      `${rel} must avoid locale-unsafe .toLocale* calls`
    );
  }

  const sidebarSrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/dashboard/creator-sidebar.tsx"),
    "utf8"
  );
  assert.match(sidebarSrc, /getInstadmMessages/);

  const topNavSrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/instadm/top-nav-bar.tsx"),
    "utf8"
  );
  assert.match(topNavSrc, /useInstadmI18n/);

  const licensePath = path.join(
    WEB_ROOT,
    "lib/server/instagram/CONVERSA-LICENSE.txt"
  );
  assert.equal(fs.existsSync(licensePath), true);
  assert.match(fs.readFileSync(licensePath, "utf8"), /Demóstenes García/);
});
