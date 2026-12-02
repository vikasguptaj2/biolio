import test from "node:test";
import assert from "node:assert/strict";
import { creatorAuthOriginAllowed, authTemporarilyUnavailable, continuationPath } from "../lib/creator-auth-flow.ts";

test("creator callbacks accept the configured site and local development origins", () => {
  const allowed = [undefined, "https://creator.example.test/", "https://preview.example.test"];
  assert.equal(creatorAuthOriginAllowed("https://creator.example.test", allowed, false), true);
  assert.equal(creatorAuthOriginAllowed("https://preview.example.test", allowed, false), true);
  assert.equal(creatorAuthOriginAllowed("https://other.example.test", allowed, false), false);
  assert.equal(creatorAuthOriginAllowed("http://127.0.0.1:3191", allowed, true), true);
  assert.equal(creatorAuthOriginAllowed("http://127.0.0.1:3191", allowed, false), false);
});

test("an unavailable auth provider is retryable while signed-out sessions remain signed out", () => {
  assert.equal(authTemporarilyUnavailable({ name: "AuthRetryableFetchError" }), true);
  assert.equal(authTemporarilyUnavailable({ status: 503 }), true);
  assert.equal(authTemporarilyUnavailable({ status: 429 }), true);
  assert.equal(authTemporarilyUnavailable({ name: "AuthSessionMissingError" }), false);
  assert.equal(authTemporarilyUnavailable({ status: 401 }), false);
  assert.equal(authTemporarilyUnavailable(null), false);
});

test("a sign-in continuation preserves the creator’s selected template and handle", () => {
  const path = "/onboarding?template=sunday-studio&handle=studio-rain";
  const url = new URL(continuationPath(path), "https://creator.example.test");
  assert.equal(url.pathname, "/auth/continue");
  assert.equal(url.searchParams.get("next"), path);
});
