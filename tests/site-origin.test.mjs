import assert from "node:assert/strict";
import test from "node:test";
import { publicSiteOrigin } from "../lib/server/bio/site-origin.ts";

test("published links behind a self-hosted production proxy use the public domain", () => {
  const env = { NODE_ENV: "production", NEXT_PUBLIC_APP_URL: "https://portfolio.example/" };
  assert.equal(publicSiteOrigin("http://localhost:3000", env), "https://portfolio.example");
  assert.equal(publicSiteOrigin("https://external.example", env), "https://portfolio.example");
  assert.throws(() => publicSiteOrigin("http://localhost:3000", { NODE_ENV: "production" }));
});

test("development uses the current loopback port and previews use their own domain", () => {
  assert.equal(publicSiteOrigin("http://localhost:3100", { NODE_ENV: "development" }), "http://localhost:3100");
  const env = { NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL_URL: "preview.example", NEXT_PUBLIC_APP_URL: "https://portfolio.example" };
  assert.equal(publicSiteOrigin("http://localhost:3000", env), "https://preview.example");
});
