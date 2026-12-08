import assert from "node:assert/strict";
import crypto from "node:crypto";

const PRODUCTION_PROJECT_REF = "ainjrwbmsndsypbblqqo";
const FORBIDDEN_REMOTE_PROJECT_REFS = [
  "ainjrwbmsndsypbblqqo",
  "gwemtoyfzhzbkolfggpf",
  "uvqmqruezufgbinzpvgd",
];

function decodeJwtPayload(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function isLocalHostname(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost";
}

export function computeSupabaseTargetFingerprint(supabaseUrl, anonKey) {
  const normalizedUrl = String(supabaseUrl || "").trim().replace(/\/+$/, "");
  const cleanKey = String(anonKey || "").trim();
  return crypto
    .createHash("sha256")
    .update(`${normalizedUrl}|${cleanKey.slice(0, 24)}`)
    .digest("hex")
    .slice(0, 16);
}

export function assertLocalSupabaseEnv(options = {}) {
  const {
    requireServiceRole = true,
    requireAnonKey = false,
    requireMailpit = false,
    checkAppUrl = null,
    env = process.env,
  } = options;

  const supabaseUrl = (env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    ""
  ).trim();
  const serviceKey = (env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  assert.ok(supabaseUrl, "NEXT_PUBLIC_SUPABASE_URL is required for isolated local tests.");
  let parsedSupabaseUrl;
  try {
    parsedSupabaseUrl = new URL(supabaseUrl);
  } catch {
    throw new Error(`Invalid NEXT_PUBLIC_SUPABASE_URL: ${supabaseUrl}`);
  }
  if (parsedSupabaseUrl.protocol !== "http:" || !isLocalHostname(parsedSupabaseUrl.hostname)) {
    throw new Error(
      `SAFETY_ABORT: Refusing non-local Supabase URL "${supabaseUrl}". Destructive verification requires local http://127.0.0.1 or http://localhost.`,
    );
  }
  if (
    supabaseUrl.toLowerCase().includes("supabase.co") ||
    FORBIDDEN_REMOTE_PROJECT_REFS.some((ref) => supabaseUrl.toLowerCase().includes(ref))
  ) {
    throw new Error(`SAFETY_ABORT: Hosted Supabase URL detected ("${supabaseUrl}").`);
  }

  for (const refKey of ["SUPABASE_PROJECT_ID", "SUPABASE_PROJECT_REF"]) {
    const rawRef = (env[refKey] || "").trim().toLowerCase();
    if (rawRef) {
      throw new Error(`SAFETY_ABORT: ${refKey}="${rawRef}" is set during local-only test execution.`);
    }
  }

  for (const keyName of ["SUPABASE_DB_URL", "DATABASE_URL"]) {
    const dbUrl = (env[keyName] || "").trim();
    if (!dbUrl) continue;
    if (
      FORBIDDEN_REMOTE_PROJECT_REFS.some((ref) => dbUrl.toLowerCase().includes(ref)) ||
      dbUrl.toLowerCase().includes("supabase.co")
    ) {
      throw new Error(`SAFETY_ABORT: ${keyName} points to a hosted Supabase database.`);
    }
    let parsedDb;
    try {
      parsedDb = new URL(dbUrl);
    } catch {
      throw new Error(`SAFETY_ABORT: Invalid ${keyName} format.`);
    }
    if (!isLocalHostname(parsedDb.hostname) && parsedDb.hostname !== "host.docker.internal") {
      throw new Error(`SAFETY_ABORT: ${keyName} host "${parsedDb.hostname}" is not local.`);
    }
  }

  if (requireAnonKey) {
    assert.ok(anonKey, "NEXT_PUBLIC_SUPABASE_ANON_KEY (or publishable key) is required.");
  }
  if (requireServiceRole) {
    assert.ok(serviceKey, "SUPABASE_SERVICE_ROLE_KEY is required.");
  }

  for (const [label, token] of [
    ["NEXT_PUBLIC_SUPABASE_ANON_KEY", anonKey],
    ["SUPABASE_SERVICE_ROLE_KEY", serviceKey],
  ]) {
    if (!token) continue;
    if (FORBIDDEN_REMOTE_PROJECT_REFS.some((ref) => token.toLowerCase().includes(ref))) {
      throw new Error(`SAFETY_ABORT: ${label} references a hosted Supabase project.`);
    }
    const claims = decodeJwtPayload(token);
    if (claims) {
      const ref = typeof claims.ref === "string" ? claims.ref : "";
      const iss = typeof claims.iss === "string" ? claims.iss : "";
      if (
        FORBIDDEN_REMOTE_PROJECT_REFS.includes(ref) ||
        iss.includes("supabase.co") ||
        FORBIDDEN_REMOTE_PROJECT_REFS.some((bad) => iss.includes(bad))
      ) {
        throw new Error(`SAFETY_ABORT: ${label} JWT belongs to hosted Supabase project ("${ref || iss}").`);
      }
    }
  }

  if (checkAppUrl) {
    const parsedApp = new URL(checkAppUrl);
    if (parsedApp.protocol !== "http:" || !isLocalHostname(parsedApp.hostname)) {
      throw new Error(
        `SAFETY_ABORT: Refusing destructive E2E execution against non-local app origin "${checkAppUrl}".`,
      );
    }
  }

  if (requireMailpit) {
    const mailpitUrl = (env.E2E_MAILPIT_URL || "http://127.0.0.1:54324").trim();
    const parsedMailpit = new URL(mailpitUrl);
    if (parsedMailpit.protocol !== "http:" || !isLocalHostname(parsedMailpit.hostname)) {
      throw new Error(`SAFETY_ABORT: E2E_MAILPIT_URL "${mailpitUrl}" must target localhost/127.0.0.1.`);
    }
  }

  return { supabaseUrl, anonKey, serviceKey };
}

export async function assertAppTargetsSameLocalSupabase(appUrl, supabaseUrl, anonKey) {
  const readyRes = await fetch(`${appUrl}/api/ready`, { cache: "no-store" });
  if (!readyRes.ok) {
    throw new Error(`SAFETY_ABORT: App readiness endpoint ${appUrl}/api/ready returned HTTP ${readyRes.status}.`);
  }
  const readyJson = await readyRes.json();
  if (readyJson?.status !== "ready") {
    throw new Error(`SAFETY_ABORT: App under test reported status=${readyJson?.status}.`);
  }
  if (readyJson?.isLocalTarget !== true) {
    throw new Error(
      `SAFETY_ABORT: Running app at ${appUrl} is NOT targeting a local Supabase URL (isLocalTarget=${readyJson?.isLocalTarget}). Refusing to mutate hosted backend!`,
    );
  }
  const expectedFingerprint = computeSupabaseTargetFingerprint(supabaseUrl, anonKey);
  if (readyJson?.targetFingerprint !== expectedFingerprint) {
    throw new Error(
      `SAFETY_ABORT: App targetFingerprint (${readyJson?.targetFingerprint}) differs from isolated local test Supabase (${expectedFingerprint}).`,
    );
  }
}

export function assertIsolatedCloudinaryTestNamespace(env = process.env) {
  const prefix = (env.CLOUDINARY_FOLDER_PREFIX || "").trim().replace(/^\/+|\/+$/g, "");
  if (!prefix || prefix === "biolio/workspaces") {
    throw new Error(
      `SAFETY_ABORT: Set CLOUDINARY_FOLDER_PREFIX to an isolated test namespace (e.g. "biolio-e2e-test/workspaces") before running Cloudinary E2E tests so real creator assets are never mixed or deleted.`,
    );
  }
  if (!/(?:test|e2e|staging|dev)/i.test(prefix) || prefix.includes("..")) {
    throw new Error(
      `SAFETY_ABORT: CLOUDINARY_FOLDER_PREFIX "${prefix}" must clearly identify an isolated test namespace.`,
    );
  }
  const cloudName = (env.CLOUDINARY_CLOUD_NAME || env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (env.CLOUDINARY_API_SECRET || "").trim();
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error("CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required for Cloudinary E2E.");
  }
  return prefix;
}

export async function destroyIsolatedCloudinaryTestAsset(publicId, expectedPrefix, env = process.env) {
  const cleanId = String(publicId || "").trim();
  if (!cleanId.startsWith(`${expectedPrefix}/`)) {
    throw new Error(
      `SAFETY_ABORT: Refusing to destroy Cloudinary asset "${cleanId}" outside isolated test prefix "${expectedPrefix}/".`,
    );
  }
  const cloudName = (env.CLOUDINARY_CLOUD_NAME || env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (env.CLOUDINARY_API_SECRET || "").trim();
  if (!cloudName || !apiKey || !apiSecret) return { ok: false, reason: "CLOUDINARY_NOT_CONFIGURED" };

  const timestamp = String(Math.floor(Date.now() / 1000));
  const params = {
    invalidate: "true",
    public_id: cleanId,
    timestamp,
    type: "authenticated",
  };
  const serialized = Object.keys(params).sort().map((k) => `${k}=${params[k]}`).join("&");
  const signature = crypto.createHash("sha1").update(`${serialized}${apiSecret}`).digest("hex");
  const form = new URLSearchParams({ ...params, api_key: apiKey, signature });

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/destroy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    },
  );
  const payload = await response.json().catch(() => null);
  return { ok: response.ok, result: payload?.result };
}
