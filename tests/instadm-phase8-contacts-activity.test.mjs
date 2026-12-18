import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { INSTADM_MESSAGES_EN } from "../lib/instadm/i18n/en.ts";
import { INSTADM_MESSAGES_ES } from "../lib/instadm/i18n/es.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 8.6 contacts & activity EN/ES dictionaries keep exact key parity and Phase 6 defaults", () => {
  assert.deepEqual(
    Object.keys(INSTADM_MESSAGES_EN.contacts).sort(),
    Object.keys(INSTADM_MESSAGES_ES.contacts).sort()
  );
  assert.deepEqual(
    Object.keys(INSTADM_MESSAGES_EN.activity).sort(),
    Object.keys(INSTADM_MESSAGES_ES.activity).sort()
  );

  assert.equal(INSTADM_MESSAGES_EN.contacts.followingBadge, "Following");
  assert.equal(INSTADM_MESSAGES_EN.contacts.notFollowingBadge, "Not following");
  assert.equal(INSTADM_MESSAGES_EN.contacts.unknownFollowBadge, "Unknown");
});

test("Stage 8.6 Activity API/service support strict UUID contactId filter cleanly", () => {
  const serviceSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/activity/service.ts"),
    "utf8"
  );
  assert.match(serviceSrc, /contactId\?:\s*string\s*\|\s*null/);
  assert.match(serviceSrc, /Invalid contactId filter\./);
  assert.match(serviceSrc, /\.eq\("contact_id",\s*filterContactId\)/);

  const routeSrc = fs.readFileSync(
    path.join(WEB_ROOT, "app/api/instadm/activity/route.ts"),
    "utf8"
  );
  assert.match(routeSrc, /sp\.get\("contactId"\)/);
  assert.match(routeSrc, /contactId,/);
});

test("Stage 8.6 Contacts drawer and Activity monitor uphold UTC, hydration, and existing selectors", () => {
  const contactsSrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/instadm/contacts-client.tsx"),
    "utf8"
  );
  assert.match(contactsSrc, /useIsHydrated/);
  assert.match(contactsSrc, /formatUtcDateTime/);
  assert.match(contactsSrc, /useInstadmI18n/);
  assert.equal(/\.toLocale\w*\s*\(/.test(contactsSrc), false);
  for (const id of [
    "contact-row",
    "contacts-search-input",
    "contacts-channel-filter",
    "contact-history-btn",
    "contact-history-drawer",
    "contact-history-item",
    "contact-history-activity-link",
  ]) {
    assert.ok(contactsSrc.includes(id), `Expected contacts-client.tsx to include "${id}"`);
  }

  const activitySrc = fs.readFileSync(
    path.join(WEB_ROOT, "components/instadm/activity-client.tsx"),
    "utf8"
  );
  assert.match(activitySrc, /useIsHydrated/);
  assert.match(activitySrc, /formatUtcDateTime/);
  assert.match(activitySrc, /useInstadmI18n/);
  assert.match(activitySrc, /activity-contact-filter-pill/);
  assert.equal(/\.toLocale\w*\s*\(/.test(activitySrc), false);
});
