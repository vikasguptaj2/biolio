import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  INSTADM_NOTIFICATION_KINDS,
  buildNotificationDedupKey,
  buildOperationalNotificationEmail,
  isNotificationEnabledForKind,
  parseNotificationPreferencePatch,
  utcNotificationDayBucket,
} from "../lib/server/instadm/notifications/core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function read(rel) {
  return fs.readFileSync(path.join(WEB_ROOT, rel), "utf8");
}

test("Stage 9.9 validates preference patches, notification kind toggles, and deterministic dedup keys", () => {
  assert.equal(parseNotificationPreferencePatch(null).ok, false);
  assert.equal(parseNotificationPreferencePatch({}).ok, false);
  assert.equal(parseNotificationPreferencePatch({ locale: "fr" }).ok, false);
  assert.equal(
    parseNotificationPreferencePatch({ tokenExpiringEnabled: "yes" }).ok,
    false
  );

  const valid = parseNotificationPreferencePatch({
    locale: "es",
    tokenExpiringEnabled: true,
    channelDisconnectedEnabled: false,
    weeklyDigestEnabled: true,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.patch.locale, "es");
    assert.equal(valid.patch.channelDisconnectedEnabled, false);
    assert.equal(valid.patch.weeklyDigestEnabled, true);
  }

  const prefs = {
    tokenExpiringEnabled: true,
    channelDisconnectedEnabled: false,
    criticalFailureEnabled: true,
    weeklyDigestEnabled: false,
  };
  assert.equal(isNotificationEnabledForKind(prefs, "token_expiring"), true);
  assert.equal(isNotificationEnabledForKind(prefs, "reauth_required"), true);
  assert.equal(isNotificationEnabledForKind(prefs, "channel_disconnected"), false);
  assert.equal(isNotificationEnabledForKind(prefs, "critical_delivery_failure"), true);
  assert.equal(isNotificationEnabledForKind(prefs, "weekly_digest"), false);

  const bucket = utcNotificationDayBucket(new Date("2026-12-18T14:22:00.000Z"));
  assert.equal(bucket, "2026-12-18");

  const keyA = buildNotificationDedupKey({
    kind: "token_expiring",
    workspaceId: "ws-1",
    connectionId: "conn-9",
    userId: "user-2",
    bucket,
  });
  const keyB = buildNotificationDedupKey({
    kind: "token_expiring",
    workspaceId: "ws-1",
    connectionId: "conn-9",
    userId: "user-2",
    bucket,
  });
  const keyC = buildNotificationDedupKey({
    kind: "token_expiring",
    workspaceId: "ws-1",
    connectionId: "conn-10",
    userId: "user-2",
    bucket,
  });
  assert.equal(keyA, keyB);
  assert.notEqual(keyA, keyC);
});

test("Stage 9.9 builds bilingual EN/ES operational email templates with HTML escaping and secret redaction", () => {
  for (const kind of INSTADM_NOTIFICATION_KINDS) {
    for (const locale of ["en", "es"]) {
      const email = buildOperationalNotificationEmail({
        locale,
        kind,
        workspaceName: 'Studio <script>alert("xss")</script> & Co',
        handle: "creator_handle",
        reason: "Auth error EAAsuperSecretToken12345 and v1.01234567.secretpayload",
        expiresAtIso: "2026-12-28T00:00:00Z",
        actionUrl: "javascript:alert(1)",
      });

      assert.ok(email.subject.length > 10, `${locale}/${kind} subject missing`);
      assert.ok(email.text.length > 25, `${locale}/${kind} text missing`);
      assert.ok(email.html.length > 50, `${locale}/${kind} html missing`);

      assert.equal(email.html.includes("<script>"), false);
      assert.match(email.html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt; &amp; Co/);
      assert.equal(email.text.includes("EAAsuperSecretToken12345"), false);
      assert.equal(email.text.includes("v1.01234567.secretpayload"), false);
      assert.equal(email.html.includes("javascript:alert"), false);
      assert.match(email.html, /https:\/\/biolio\.site\/dashboard\/automation\/accounts/);
    }
  }
});

test("Stage 9.9 notifications API, SSR settings, service ledger, runner & privacy pages honor contracts", () => {
  const routeSrc = read("app/api/instadm/settings/notifications/route.ts");
  assert.match(routeSrc, /verifySameOrigin/);
  assert.match(routeSrc, /requireInstadmWorkspaceAccess/);
  assert.match(routeSrc, /permission:\s*"workspace\.read"/);
  assert.match(routeSrc, /private,\s*no-store/);
  assert.match(routeSrc, /mailConfigured/);

  const serviceSrc = read("lib/server/instadm/notifications/service.ts");
  assert.match(serviceSrc, /sendTransactionalMail/);
  assert.match(serviceSrc, /skipped_unconfigured/);
  assert.match(serviceSrc, /instadm_claim_notification_delivery/);
  assert.match(serviceSrc, /instadm_finalize_notification_delivery/);
  assert.match(serviceSrc, /hashRecipientEmail/);

  const runnerSrc = read("lib/server/instadm/maintenance/runner.ts");
  assert.match(runnerSrc, /instadm_purge_old_notification_deliveries/);

  const settingsPageSrc = read("app/dashboard/automation/settings/page.tsx");
  assert.match(settingsPageSrc, /getWorkspaceNotificationPreferences/);
  assert.match(settingsPageSrc, /isOperationalMailConfigured/);

  const privacySrc = read("app/privacy/page.tsx");
  assert.match(privacySrc, /Purpose-Isolated Media Storage/);
  assert.match(privacySrc, /SHA-256/);

  const dataDelSrc = read("app/privacy/data-deletion/page.tsx");
  assert.match(dataDelSrc, /idempotent confirmation code/i);
});
