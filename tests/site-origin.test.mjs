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

test("canonical production origin resolves https://biolio.site while keeping local development functional", () => {
  const prodEnv = {
    NODE_ENV: "production",
    VERCEL_ENV: "production",
    VERCEL_URL: "biolio-internal-hash.vercel.app",
    NEXT_PUBLIC_SITE_URL: "https://biolio.site/",
    NEXT_PUBLIC_APP_URL: "https://biolio.site/",
  };
  assert.equal(publicSiteOrigin("http://localhost:3000", prodEnv), "https://biolio.site");
  assert.equal(publicSiteOrigin("https://biolio-internal-hash.vercel.app", prodEnv), "https://biolio.site");

  const localDevEnv = {
    NODE_ENV: "development",
    NEXT_PUBLIC_SITE_URL: "http://localhost:3000",
    NEXT_PUBLIC_APP_URL: "http://localhost:3000",
  };
  assert.equal(publicSiteOrigin("http://127.0.0.1:3000", localDevEnv), "http://127.0.0.1:3000");
  assert.equal(publicSiteOrigin(undefined, localDevEnv), "http://localhost:3000");
});

test("production rejects transient .vercel.app fallbacks and honors custom VERCEL_PROJECT_PRODUCTION_URL", () => {
  assert.equal(
    publicSiteOrigin("https://transient.vercel.app", {
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      VERCEL_URL: "transient.vercel.app",
      VERCEL_PROJECT_PRODUCTION_URL: "biolio.site",
    }),
    "https://biolio.site"
  );

  assert.throws(() =>
    publicSiteOrigin("https://transient.vercel.app", {
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      VERCEL_URL: "transient.vercel.app",
      VERCEL_PROJECT_PRODUCTION_URL: "biolio-prod-alias.vercel.app",
    })
  );
});
