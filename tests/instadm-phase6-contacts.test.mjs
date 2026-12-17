import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildContactCursorFilter,
  normalizeContactSearchQuery,
  parseContactRowToDto,
} from "../lib/server/instadm/contacts/core.ts";
import { encodeCursor, decodeCursor } from "../lib/instadm/automation-schemas.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.4 contact search normalizes leading @ and escapes LIKE wildcards safely", () => {
  assert.equal(normalizeContactSearchQuery(null), null);
  assert.equal(normalizeContactSearchQuery("   "), null);
  assert.equal(normalizeContactSearchQuery("  @@alice_dev  "), "alice\\_dev");
  assert.equal(normalizeContactSearchQuery("100%real\\user"), "100\\%real\\\\user");
  assert.equal(normalizeContactSearchQuery("a".repeat(80))?.length, 60);
});

test("Stage 6.4 keyset contact cursor validates strict UUID + timestamp and formats compound filter", () => {
  const cursorStr = encodeCursor(
    "2026-12-17T12:34:56.789Z",
    "77777777-7777-4777-8777-777777777777"
  );
  const decoded = decodeCursor(cursorStr);
  assert.ok(decoded);
  const filter = buildContactCursorFilter(decoded);
  assert.equal(
    filter,
    "last_seen_at.lt.2026-12-17T12:34:56.789Z,and(last_seen_at.eq.2026-12-17T12:34:56.789Z,id.lt.77777777-7777-4777-8777-777777777777)"
  );

  assert.throws(
    () => buildContactCursorFilter({ sortAt: "2026-12-17T12:00:00Z", id: "not-a-uuid" }),
    /INVALID_CONTACT_CURSOR_ID/
  );
});

test("Stage 6.4 contact DTO mapper preserves tri-state isFollower and falls back lastInteractionAt safely", () => {
  const dto = parseContactRowToDto(
    {
      id: "c-1",
      workspace_id: "ws-1",
      connection_id: "conn-1",
      external_user_id: "ext-123",
      username: "maria",
      display_name: "Maria",
      avatar_url: null,
      is_follower: null,
      first_seen_at: "2026-12-17T01:00:00.000Z",
      last_seen_at: "2026-12-17T02:00:00.000Z",
      last_interaction_at: null,
      interaction_count: 3,
    },
    { username: "creator_studio", providerMode: "sandbox" }
  );
  assert.equal(dto.isFollower, null);
  assert.equal(dto.lastInteractionAt, "2026-12-17T02:00:00.000Z");
  assert.equal(dto.channelUsername, "creator_studio");
  assert.equal(dto.providerMode, "sandbox");
  assert.equal(dto.interactions, 3);
});

test("Stage 6.4 contacts service enforces server-only, mode isolation, and preserves follower null via undefined", () => {
  const src = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/contacts/service.ts"),
    "utf8"
  );
  assert.match(src, /import "server-only"/);
  assert.match(src, /instadm_touch_contact/);
  assert.match(src, /operatingModeToProviderModeStrict/);
  assert.match(src, /typeof input\.isFollower === "boolean" \? input\.isFollower : undefined/);
});
