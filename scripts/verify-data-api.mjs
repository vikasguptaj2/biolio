import assert from "node:assert/strict";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(path.join(process.cwd(), "package.json"));
const { createClient } = require("@supabase/supabase-js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const anonKey = (
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    ""
  ).trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  assert.ok(url, "NEXT_PUBLIC_SUPABASE_URL is required");
  assert.ok(anonKey, "Anon/publishable key is required");
  assert.ok(serviceKey, "SUPABASE_SERVICE_ROLE_KEY is required");

  const adminDb = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const authEmail = `p2-data-api-${runId}@biolio.invalid`;
  const authPassword = "DataApiUser!2026";
  let createdUserId = null;

  try {
    // Provision an ordinary confirmed creator user to obtain a real authenticated JWT.
    const { data: created, error: createErr } = await adminDb.auth.admin.createUser({
      email: authEmail,
      password: authPassword,
      email_confirm: true,
    });
    assert.ifError(createErr);
    createdUserId = created?.user?.id || null;
    assert.ok(createdUserId, "Temporary Data API user must be created");

    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: signedIn, error: signInErr } = await authClient.auth.signInWithPassword({
      email: authEmail,
      password: authPassword,
    });
    assert.ifError(signInErr);
    const authToken = signedIn?.session?.access_token;
    assert.ok(authToken, "Expected authenticated JWT for Data API tests");

    // 1. Task 01: consume_rate_limit via Data API (allowed, exceeded, expired, concurrent burst, unauthorized rejection)
    const bucket = `data_api:${runId}`;
    const rpcCall = async (jwtKey, payload) =>
      fetch(`${url}/rest/v1/rpc/consume_rate_limit`, {
        method: "POST",
        headers: {
          apikey: jwtKey === anonKey ? anonKey : serviceKey,
          Authorization: `Bearer ${jwtKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

    // Unauthorized callers (`anon` & `authenticated`) MUST fail closed.
    const anonRpcRes = await fetch(`${url}/rest/v1/rpc/consume_rate_limit`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_bucket_key: bucket, p_window_seconds: 60, p_max_hits: 5 }),
    });
    assert.ok([401, 403].includes(anonRpcRes.status), `Expected anon RPC 401/403, got ${anonRpcRes.status}`);

    const authRpcRes = await fetch(`${url}/rest/v1/rpc/consume_rate_limit`, {
      method: "POST",
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ p_bucket_key: bucket, p_window_seconds: 60, p_max_hits: 5 }),
    });
    assert.ok([401, 403].includes(authRpcRes.status), `Expected authenticated RPC 401/403, got ${authRpcRes.status}`);

    // Direct rate_limits table reads MUST be rejected for anon and authenticated.
    for (const [label, bearer] of [
      ["anon", anonKey],
      ["authenticated", authToken],
    ]) {
      const tblRes = await fetch(`${url}/rest/v1/rate_limits?select=*`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${bearer}` },
      });
      assert.ok([401, 403].includes(tblRes.status), `Expected ${label} rate_limits SELECT 401/403, got ${tblRes.status}`);
    }

    // Service-role sequential allowance -> exceedance -> expiry reset.
    const call1 = await adminDb.rpc("consume_rate_limit", { p_bucket_key: `${bucket}:seq`, p_window_seconds: 1, p_max_hits: 2 });
    assert.ifError(call1.error);
    assert.equal(call1.data, true);

    const call2 = await adminDb.rpc("consume_rate_limit", { p_bucket_key: `${bucket}:seq`, p_window_seconds: 1, p_max_hits: 2 });
    assert.ifError(call2.error);
    assert.equal(call2.data, true);

    const call3 = await adminDb.rpc("consume_rate_limit", { p_bucket_key: `${bucket}:seq`, p_window_seconds: 1, p_max_hits: 2 });
    assert.ifError(call3.error);
    assert.equal(call3.data, false, "3rd hit within window must return false");

    await sleep(1200);
    const callAfterExpiry = await adminDb.rpc("consume_rate_limit", { p_bucket_key: `${bucket}:seq`, p_window_seconds: 1, p_max_hits: 2 });
    assert.ifError(callAfterExpiry.error);
    assert.equal(callAfterExpiry.data, true, "Hit after 1s expiry must reset window and return true");

    // Concurrent HTTP RPC burst: exactly max_hits (=3) of 8 parallel requests allowed.
    const burstBucket = `${bucket}:burst`;
    const burstResponses = await Promise.all(
      Array.from({ length: 8 }, () =>
        rpcCall(serviceKey, { p_bucket_key: burstBucket, p_window_seconds: 60, p_max_hits: 3 })
      )
    );
    const burstValues = await Promise.all(
      burstResponses.map(async (r) => {
        assert.equal(r.status, 200, `Expected service_role RPC 200, got ${r.status}`);
        return await r.json();
      })
    );
    const allowedCount = burstValues.filter((v) => v === true).length;
    const deniedCount = burstValues.filter((v) => v === false).length;
    assert.equal(allowedCount, 3, `Expected exactly 3 allowed in concurrent burst, got ${JSON.stringify(burstValues)}`);
    assert.equal(deniedCount, 5, `Expected exactly 5 denied in concurrent burst, got ${JSON.stringify(burstValues)}`);

    // Invalid bounds rejected cleanly with 400 (SQLSTATE 22023).
    const invalidRes = await rpcCall(serviceKey, { p_bucket_key: "", p_window_seconds: 60, p_max_hits: 1 });
    assert.equal(invalidRes.status, 400, `Expected empty bucket_key 400, got ${invalidRes.status}`);

    // 2. Task 03: billing_plans & platform_settings Data API RLS checks across anon, authenticated, service_role
    const anonPlansStar = await fetch(`${url}/rest/v1/billing_plans?select=*`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
    });
    assert.equal(anonPlansStar.status, 200, `Expected anon billing_plans select=* 200, got ${anonPlansStar.status}`);
    const anonPlansRows = await anonPlansStar.json();
    assert.ok(Array.isArray(anonPlansRows) && anonPlansRows.length >= 1, "Expected active billing_plans rows for anon");
    for (const row of anonPlansRows) {
      assert.equal(row.is_active_for_sale, true, `Anon must only see active billing_plans rows, saw ${row.id}`);
    }

    const authPlansRes = await fetch(`${url}/rest/v1/billing_plans?select=id,is_active_for_sale`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${authToken}` },
    });
    assert.equal(authPlansRes.status, 200, `Expected authenticated billing_plans 200, got ${authPlansRes.status}`);
    const authPlansRows = await authPlansRes.json();
    assert.ok(Array.isArray(authPlansRows) && authPlansRows.length >= 1);
    for (const row of authPlansRows) {
      assert.equal(row.is_active_for_sale, true, `Creator must not see inactive billing_plans rows, saw ${row.id}`);
    }

    const servicePlansRes = await fetch(`${url}/rest/v1/billing_plans?select=id,is_active_for_sale`, {
      headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    });
    assert.equal(servicePlansRes.status, 200, `Expected service_role billing_plans 200, got ${servicePlansRes.status}`);
    const servicePlansRows = await servicePlansRes.json();
    assert.ok(Array.isArray(servicePlansRows) && servicePlansRows.length >= 7, "Expected all 7+ plans for service_role");

    const anonSettingsRes = await fetch(`${url}/rest/v1/platform_settings?select=key,is_public_readable`, {
      headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
    });
    assert.equal(anonSettingsRes.status, 200, `Expected anon platform_settings 200, got ${anonSettingsRes.status}`);

    // 3. Task 06: deletion lease RPCs are callable by service_role only and rejected for anon/authenticated
    const leaseRpcArgs = {
      claim_or_create_account_deletion: {
        p_user_id: "00000000-0000-0000-0000-000000000000",
        p_workspace_id: "00000000-0000-0000-0000-000000000000",
        p_requester_email: "unauth@biolio.invalid",
        p_lease_owner: "unauth-check",
      },
      release_account_deletion_lease: {
        p_request_id: "00000000-0000-0000-0000-000000000000",
        p_lease_owner: "unauth-check",
      },
      update_account_deletion_progress: {
        p_request_id: "00000000-0000-0000-0000-000000000000",
        p_lease_owner: "unauth-check",
        p_summary: "biolio_erasure_state:{}",
      },
      complete_account_deletion: {
        p_request_id: "00000000-0000-0000-0000-000000000000",
        p_lease_owner: "unauth-check",
        p_requester_email: "unauth@biolio.invalid",
        p_summary: "final",
        p_completed_at: "2026-12-05T00:00:00Z",
      },
    };
    for (const [fn, payload] of Object.entries(leaseRpcArgs)) {
      for (const [label, bearer] of [
        ["anon", anonKey],
        ["authenticated", authToken],
      ]) {
        const res = await fetch(`${url}/rest/v1/rpc/${fn}`, {
          method: "POST",
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        });
        assert.ok(
          [401, 403, 404].includes(res.status),
          `Expected ${label} RPC ${fn} 401/403/404, got ${res.status}`
        );
      }
    }

    for (const [fn, badPayload] of [
      [
        "claim_or_create_account_deletion",
        {
          p_user_id: null,
          p_workspace_id: null,
          p_requester_email: "x@biolio.invalid",
          p_lease_owner: "schema-check",
        },
      ],
      [
        "update_account_deletion_progress",
        {
          p_request_id: null,
          p_lease_owner: "schema-check",
          p_summary: "biolio_erasure_state:{}",
        },
      ],
      [
        "complete_account_deletion",
        {
          p_request_id: null,
          p_lease_owner: "schema-check",
          p_requester_email: "x@biolio.invalid",
          p_summary: "final",
          p_completed_at: "2026-12-05T00:00:00Z",
        },
      ],
    ]) {
      const svcCheck = await fetch(`${url}/rest/v1/rpc/${fn}`, {
        method: "POST",
        headers: {
          apikey: serviceKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(badPayload),
      });
      assert.equal(
        svcCheck.status,
        400,
        `Expected service_role RPC ${fn} to be exposed and validate nulls with 400, got ${svcCheck.status}`
      );
    }

    const paymentsExportCols = await adminDb
      .from("payments")
      .select("id,subscription_id,currency,amount_minor,refunded_amount_minor,status,receipt_number,created_at")
      .limit(1);
    assert.ifError(paymentsExportCols.error);

    console.log(
      `ALL_DATA_API_CHECKS_PASSED (anon_active_plans=${anonPlansRows.length}, service_total_plans=${servicePlansRows.length}, burst=${allowedCount}/${burstValues.length})`
    );
  } finally {
    if (createdUserId) {
      await adminDb.auth.admin.deleteUser(createdUserId).catch(() => undefined);
    }
  }
}

run().catch((err) => {
  console.error("DATA_API_VERIFICATION_FAILED:", err);
  process.exit(1);
});
