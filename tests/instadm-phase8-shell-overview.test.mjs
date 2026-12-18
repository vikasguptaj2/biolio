import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  getIntlLocaleTag,
  INSTADM_LOCALE_COOKIE,
  interpolateMessage,
  normalizeInstadmLocale,
  parseLocaleFromAcceptLanguage,
  parseLocaleFromCookieHeader,
  parseStrictInstadmLocaleInput,
  SUPPORTED_INSTADM_LOCALES,
  translateErrorCode,
} from "../lib/instadm/i18n/core.ts";
import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const WEB_ROOT = process.cwd();

function readSource(relativePath) {
  return fs.readFileSync(path.join(WEB_ROOT, relativePath), "utf8");
}

function collectLeafEntries(obj, prefix = "") {
  const entries = [];
  for (const [k, v] of Object.entries(obj)) {
    const keyPath = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      entries.push(...collectLeafEntries(v, keyPath));
    } else {
      entries.push([keyPath, String(v ?? "")]);
    }
  }
  return entries;
}

function extractPlaceholders(template) {
  const matches = template.match(/\{[a-zA-Z0-9_]+\}/g) || [];
  return [...new Set(matches)].sort();
}

test("Stage 8.1 locale core handles cookie, Accept-Language, strict input, and interpolation cleanly", () => {
  assert.deepEqual([...SUPPORTED_INSTADM_LOCALES], ["en", "es"]);
  assert.equal(INSTADM_LOCALE_COOKIE, "biolio_instadm_locale");

  assert.equal(normalizeInstadmLocale("es-MX"), "es");
  assert.equal(normalizeInstadmLocale("ES_ES"), "es");
  assert.equal(normalizeInstadmLocale("fr"), "en");
  assert.equal(normalizeInstadmLocale(null), "en");

  assert.equal(parseStrictInstadmLocaleInput(" en "), "en");
  assert.equal(parseStrictInstadmLocaleInput("ES"), "es");
  assert.equal(parseStrictInstadmLocaleInput("es-419"), null);
  assert.equal(parseStrictInstadmLocaleInput(""), null);

  assert.equal(parseLocaleFromAcceptLanguage("es-419,es;q=0.9,en;q=0.8"), "es");
  assert.equal(parseLocaleFromAcceptLanguage("en-US,en;q=0.9,es;q=0.5"), "en");
  assert.equal(parseLocaleFromAcceptLanguage("fr-FR;q=0.9,es-AR;q=0.8"), "es");
  assert.equal(parseLocaleFromAcceptLanguage(undefined), "en");

  assert.equal(
    parseLocaleFromCookieHeader(`foo=1; ${INSTADM_LOCALE_COOKIE}=es; bar=2`),
    "es"
  );
  assert.equal(
    parseLocaleFromCookieHeader(`${INSTADM_LOCALE_COOKIE}=invalid`),
    null
  );

  assert.equal(getIntlLocaleTag("en"), "en-US");
  assert.equal(getIntlLocaleTag("es"), "es-419");

  assert.equal(
    interpolateMessage("You belong to {count} workspaces.", { count: 3 }),
    "You belong to 3 workspaces."
  );
  assert.equal(
    translateErrorCode(
      "RATE_LIMITED",
      INSTADM_MESSAGES_ES.errors.codes,
      INSTADM_MESSAGES_ES.errors.generic
    ),
    INSTADM_MESSAGES_ES.errors.codes.RATE_LIMITED
  );
});

test("Stage 8.1 EN and ES dictionaries keep exact key parity and placeholder parity", () => {
  const enLeaves = collectLeafEntries(INSTADM_MESSAGES_EN);
  const esMap = new Map(collectLeafEntries(INSTADM_MESSAGES_ES));

  assert.ok(enLeaves.length > 40, "Expected rich EN Stage 8.1 dictionary");
  for (const [keyPath, enVal] of enLeaves) {
    assert.ok(esMap.has(keyPath), `Spanish dictionary missing key: ${keyPath}`);
    const esVal = esMap.get(keyPath) || "";
    assert.ok(esVal.trim().length > 0, `Spanish dictionary empty at key: ${keyPath}`);
    assert.deepEqual(
      extractPlaceholders(esVal),
      extractPlaceholders(enVal),
      `Placeholder mismatch at ${keyPath}`
    );
  }
});

test("Stage 8.1 preferences API, /signin redirects, sidebar isolation, and Overview UX contracts hold", () => {
  const prefsSrc = readSource("app/api/creator/preferences/route.ts");
  assert.match(prefsSrc, /verifySameOrigin\(request\)/);
  assert.match(prefsSrc, /requireAuthenticatedCreator/);
  assert.match(prefsSrc, /parseStrictInstadmLocaleInput/);
  assert.match(prefsSrc, /from\("user_profiles"\)/);
  assert.match(prefsSrc, /INSTADM_LOCALE_COOKIE/);

  const pagePaths = [
    "app/dashboard/automation/automations/page.tsx",
    "app/dashboard/automation/automations/new/page.tsx",
    "app/dashboard/automation/automations/[id]/page.tsx",
    "app/dashboard/automation/contacts/page.tsx",
    "app/dashboard/automation/activity/page.tsx",
    "app/dashboard/automation/integrations/page.tsx",
  ];
  for (const rel of pagePaths) {
    const src = readSource(rel);
    assert.equal(
      src.includes('redirect("/login")'),
      false,
      `${rel} must redirect to /signin rather than non-existent /login`
    );
    assert.ok(
      src.includes('redirect("/signin")'),
      `${rel} must redirect unauthenticated users to /signin`
    );
  }

  const sidebarSrc = readSource("components/dashboard/creator-sidebar.tsx");
  assert.equal(/\/admin/.test(sidebarSrc), false, "CreatorSidebar must never reference /admin");
  assert.ok(sidebarSrc.includes("initialInstadmLocale"));
  assert.ok(sidebarSrc.includes("instadmGroups"));

  const overviewSrc = readSource("components/instadm/overview-client.tsx");
  assert.ok(overviewSrc.includes("instadm-getting-started"));
  assert.ok(overviewSrc.includes("useIsHydrated()"));
  assert.ok(overviewSrc.includes("formatUtcDateTime"));
  assert.ok(overviewSrc.includes("formatUtcShortDate"));
  assert.ok(overviewSrc.includes("AbortController"));

  const primitivesSrc = readSource("components/instadm/primitives.tsx");
  assert.ok(primitivesSrc.includes("instadm-locale-en"));
  assert.ok(primitivesSrc.includes("instadm-locale-es"));
});
