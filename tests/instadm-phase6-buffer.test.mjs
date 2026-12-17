import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { instagramShortcode } from "../lib/server/instadm/buffer/permalink.ts";
import {
  BufferError,
  BufferGraphqlClient,
} from "../lib/server/instadm/buffer/client.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

test("Stage 6.6 instagramShortcode extracts p/reel/reels/tv codes and ignores unrelated URLs", () => {
  assert.equal(instagramShortcode("https://www.instagram.com/p/CxY9_12abC/"), "CxY9_12abC");
  assert.equal(instagramShortcode("https://instagram.com/creator.studio/reel/DR_99xyz/?utm_source=ig"), "DR_99xyz");
  assert.equal(instagramShortcode("https://instagram.com/reels/ReEl123-_/"), "ReEl123-_");
  assert.equal(instagramShortcode("https://instagram.com/tv/TvCode77/"), "TvCode77");
  assert.equal(instagramShortcode("https://biolio.site/p/NotIg"), null);
  assert.equal(instagramShortcode(null), null);
});

test("Stage 6.6 BufferGraphqlClient handles GraphQL success, 200 GraphQL error extensions, 401/429, and null not_found", async () => {
  let capturedAuth = "";
  let capturedBody = "";

  const okClient = new BufferGraphqlClient({
    fetchImpl: async (_url, init) => {
      capturedAuth = String(init?.headers?.Authorization || "");
      capturedBody = String(init?.body || "");
      return new Response(
        JSON.stringify({
          data: {
            account: {
              organizations: [{ id: "org-1", name: "Creator Lab" }],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    },
  });

  const orgs = await okClient.organizations("buf_live_secret_123456");
  assert.deepEqual(orgs, [{ id: "org-1", name: "Creator Lab" }]);
  assert.equal(capturedAuth, "Bearer buf_live_secret_123456");
  assert.match(capturedBody, /organizations/);

  // GraphQL returns HTTP 200 with extensions.code = UNAUTHORIZED
  const gqlUnauthorized = new BufferGraphqlClient({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          errors: [{ message: "Bad token", extensions: { code: "UNAUTHORIZED" } }],
        }),
        { status: 200 }
      ),
  });
  await assert.rejects(
    () => gqlUnauthorized.organizations("buf_bad_key_123456"),
    (err) => err instanceof BufferError && err.kind === "unauthorized"
  );

  // post() returns null cleanly on NOT_FOUND
  const gqlNotFound = new BufferGraphqlClient({
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          errors: [{ message: "Missing post", extensions: { code: "NOT_FOUND" } }],
        }),
        { status: 200 }
      ),
  });
  assert.equal(await gqlNotFound.post("buf_key_123456", "post-missing"), null);

  // HTTP 429 maps to rate_limited
  const http429 = new BufferGraphqlClient({
    fetchImpl: async () => new Response("Too Many Requests", { status: 429 }),
  });
  await assert.rejects(
    () => http429.channels("buf_key_123456", "org-1"),
    (err) => err instanceof BufferError && err.kind === "rate_limited"
  );
});

test("Stage 6.6 Buffer service encrypts API keys via AEAD, caches only read payloads in PG, and gates live sweeps", () => {
  const src = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/buffer/service.ts"),
    "utf8"
  );
  assert.match(src, /import "server-only"/);
  assert.match(src, /encryptCredentialEnvelope/);
  assert.match(src, /decryptCredentialEnvelope/);
  assert.match(src, /instadm_get_buffer_cache/);
  assert.match(src, /instadm_set_buffer_cache/);
  assert.match(src, /allowedModes \?\? \["sandbox"\]/);
  assert.match(src, /bindAutomationScope/);
});
