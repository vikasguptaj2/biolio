import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  filterPendingNextPostAutomations,
  findFirstMediaPublishedAfterArm,
  isMediaPublishedAfterArm,
} from "../lib/server/instadm/engine/scope-resolver-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.5 scope-resolver selects earliest post >= armedAt and rejects pre-arm or invalid dates", () => {
  const armedAt = "2026-12-17T10:00:00.000Z";
  const media = [
    {
      id: "newest-11",
      caption: "Latest",
      mediaType: "IMAGE",
      thumbnailUrl: null,
      mediaUrl: null,
      permalink: null,
      publishedAt: "2026-12-17T11:00:00.000Z",
    },
    {
      id: "old-09",
      caption: "Before arm",
      mediaType: "IMAGE",
      thumbnailUrl: null,
      mediaUrl: null,
      permalink: null,
      publishedAt: "2026-12-17T09:00:00.000Z",
    },
    {
      id: "exact-10-05",
      caption: "First after arm",
      mediaType: "VIDEO",
      thumbnailUrl: null,
      mediaUrl: null,
      permalink: null,
      publishedAt: "2026-12-17T10:05:00.000Z",
    },
    {
      id: "bad-date",
      caption: "No timestamp",
      mediaType: "IMAGE",
      thumbnailUrl: null,
      mediaUrl: null,
      permalink: null,
      publishedAt: null,
    },
  ];

  // Reverse API order must still pick oldest qualifying post after arm (exact-10-05)
  const chosen = findFirstMediaPublishedAfterArm(media, armedAt);
  assert.equal(chosen?.id, "exact-10-05");

  // Boundary equality: publishedAt === armedAt qualifies
  assert.equal(
    isMediaPublishedAfterArm(
      { publishedAt: "2026-12-17T10:00:00.000Z" },
      armedAt
    ),
    true
  );
  assert.equal(
    isMediaPublishedAfterArm(
      { publishedAt: "2026-12-17T09:59:59.999Z" },
      armedAt
    ),
    false
  );
  assert.equal(isMediaPublishedAfterArm({ publishedAt: null }, armedAt), false);
});

test("Stage 6.5 pending NEXT_POST filter ignores already resolved, ANY, or unarmed rules", () => {
  const pending = filterPendingNextPostAutomations([
    { id: "r1", postScope: "NEXT_POST", scopeResolvedAt: null, armedAt: "2026-12-17T10:00:00Z" },
    { id: "r2", postScope: "NEXT_POST", scopeResolvedAt: "2026-12-17T10:05:00Z", armedAt: "2026-12-17T10:00:00Z" },
    { id: "r3", postScope: "NEXT_POST", scopeResolvedAt: null, armedAt: null },
    { id: "r4", postScope: "ANY", scopeResolvedAt: null, armedAt: null },
  ]);
  assert.deepEqual(
    pending.map((r) => r.id),
    ["r1"]
  );
});

test("Stage 6.5 scope-resolver service uses atomic PG scope RPC and defaults allowedModes safely to sandbox", () => {
  const src = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/engine/scope-resolver.ts"),
    "utf8"
  );
  assert.match(src, /import "server-only"/);
  assert.match(src, /instadm_resolve_automation_scope/);
  assert.match(src, /allowedModes \?\? \["sandbox"\]/);
  assert.match(src, /markConnectionNeedsReauth/);
});
