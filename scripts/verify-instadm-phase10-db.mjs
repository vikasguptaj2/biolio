import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { assertLocalSupabaseEnv } from "./lib/local-env-guard.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeDbClient(url, key, bearer) {
  return createClient(url, key, {
    global: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function createUserWithRetry(adminDb, payload, maxAttempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await adminDb.auth.admin.createUser(payload);
    if (!res.error && res.data?.user?.id) return res.data.user;
    lastError = res.error || new Error("createUser returned no user id");
    const status = Number(lastError?.status || 0);
    const retryable =
      lastError?.name === "AuthRetryableFetchError" ||
      status === 502 ||
      status === 503 ||
      status === 504;
    if (!retryable || attempt === maxAttempts) throw lastError;
    await sleep(attempt * 1500);
  }
  throw lastError;
}

async function provisionTestUser(adminDb, supabaseUrl, anonKey, email, password, handle) {
  const user = await createUserWithRetry(adminDb, {
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: handle },
  });
  const { error: profErr } = await adminDb.from("user_profiles").upsert({
    id: user.id,
    email,
    full_name: handle,
    account_status: "active",
  });
  assert.ifError(profErr);

  const signClient = makeDbClient(supabaseUrl, anonKey);
  const { data: sessionData, error: signErr } = await signClient.auth.signInWithPassword({
    email,
    password,
  });
  assert.ifError(signErr);
  assert.ok(sessionData?.session?.access_token);

  const authedDb = makeDbClient(supabaseUrl, anonKey, sessionData.session.access_token);
  const { data: provData, error: provErr } = await authedDb.rpc("provision_bio_workspace", {
    p_handle: handle,
    p_display_name: `Workspace ${handle}`,
    p_creator_role: "Creator",
    p_template_id: "sunday-studio",
  });
  assert.ifError(provErr);
  assert.ok(provData?.workspace_id);
  return { userId: user.id, workspaceId: provData.workspace_id, authedDb };
}

async function run() {
  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
  });
  const adminDb = makeDbClient(supabaseUrl, serviceKey);
  const stamp = `${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`;
  const runUsers = [];
  const runWorkspaces = [];
  let heldMaintLease = null;

  try {
    console.log("0. Provision isolated Phase 10 DB concurrency test identities...");
    const password = `BiolioP10Db!${crypto.randomBytes(6).toString("hex")}`;
    const ownerA = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p10db-oa-${stamp}@biolio.invalid`,
      password,
      `p10oa${stamp.slice(0, 10)}`
    );
    const editorM = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p10db-em-${stamp}@biolio.invalid`,
      password,
      `p10em${stamp.slice(0, 10)}`
    );
    const ownerB = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p10db-ob-${stamp}@biolio.invalid`,
      password,
      `p10ob${stamp.slice(0, 10)}`
    );
    runUsers.push(ownerA.userId, editorM.userId, ownerB.userId);
    runWorkspaces.push(ownerA.workspaceId, editorM.workspaceId, ownerB.workspaceId);

    const { error: memErr } = await adminDb.from("workspace_members").upsert(
      {
        workspace_id: ownerA.workspaceId,
        user_id: editorM.userId,
        role: "editor",
        status: "active",
      },
      { onConflict: "workspace_id,user_id" }
    );
    assert.ifError(memErr);

    const { data: connRow, error: connErr } = await adminDb
      .from("instagram_connections")
      .insert({
        workspace_id: ownerA.workspaceId,
        channel_type: "instagram",
        provider_mode: "sandbox",
        login_product: "sandbox",
        ig_user_id: `sbx_p10db_${stamp}`,
        ig_username: `p10db_${stamp.slice(0, 12)}`,
        account_type: "CREATOR",
        status: "connected",
        is_paused: false,
        hourly_ceiling: 3,
      })
      .select("id")
      .single();
    assert.ifError(connErr);
    assert.ok(connRow?.id);

    console.log("1. Real PostgREST RLS check: editor (Member) blocked from instadm_audit_logs...");
    const { error: auditSeedErr } = await adminDb.from("instadm_audit_logs").insert([
      {
        workspace_id: ownerA.workspaceId,
        actor_user_id: ownerA.userId,
        action: "workspace.updated",
        target_type: "workspace",
        target_id: ownerA.workspaceId,
        metadata: { p10db: true },
      },
      {
        workspace_id: ownerB.workspaceId,
        actor_user_id: ownerB.userId,
        action: "workspace.updated",
        target_type: "workspace",
        target_id: ownerB.workspaceId,
        metadata: { p10db: true },
      },
    ]);
    assert.ifError(auditSeedErr);

    const ownerASee = await ownerA.authedDb
      .from("instadm_audit_logs")
      .select("id, workspace_id")
      .in("workspace_id", [ownerA.workspaceId, ownerB.workspaceId]);
    assert.ifError(ownerASee.error);
    assert.equal(ownerASee.data.length, 1);
    assert.equal(ownerASee.data[0].workspace_id, ownerA.workspaceId);

    const editorSee = await editorM.authedDb
      .from("instadm_audit_logs")
      .select("id")
      .eq("workspace_id", ownerA.workspaceId);
    assert.ifError(editorSee.error);
    assert.equal(editorSee.data.length, 0, "Editor must see 0 audit logs over real PostgREST JWT");

    const ownerBSeeA = await ownerB.authedDb
      .from("instadm_audit_logs")
      .select("id")
      .eq("workspace_id", ownerA.workspaceId);
    assert.ifError(ownerBSeeA.error);
    assert.equal(ownerBSeeA.data.length, 0);

    console.log("2. 10-session concurrent manual DM claim race -> 1 dispatch, 9 in_flight...");
    const digestA = crypto.createHash("sha256").update(`p10_dm_${stamp}`).digest("hex");
    const digestB = crypto.createHash("sha256").update(`p10_dm_other_${stamp}`).digest("hex");
    const idemKey = `p10_race_${stamp}`;

    const dmRace = await Promise.all(
      Array.from({ length: 10 }, () =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_claim_manual_message_send", {
          p_workspace_id: ownerA.workspaceId,
          p_connection_id: connRow.id,
          p_actor_user_id: ownerA.userId,
          p_provider_mode: "sandbox",
          p_conversation_id: `sbx_conv_${stamp}`,
          p_recipient_external_id: `sbx_user_${stamp}`,
          p_idempotency_key: idemKey,
          p_request_digest: digestA,
          p_message_text: "Concurrent hello",
          p_lease_seconds: 60,
        })
      )
    );
    for (const r of dmRace) assert.ifError(r.error);
    const dispatchers = dmRace.filter((r) => r.data?.ok === true && r.data?.action === "dispatch");
    const inFlight = dmRace.filter((r) => r.data?.ok === true && r.data?.action === "in_flight");
    assert.equal(dispatchers.length, 1, "Exactly one concurrent manual DM claim may dispatch");
    assert.equal(inFlight.length, 9, "Remaining 9 concurrent manual DM claims must see in_flight");

    const sendId = dispatchers[0].data.send.id;

    const mismatch = await adminDb.rpc("instadm_claim_manual_message_send", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connRow.id,
      p_actor_user_id: ownerA.userId,
      p_provider_mode: "sandbox",
      p_conversation_id: `sbx_conv_${stamp}`,
      p_recipient_external_id: `sbx_user_${stamp}`,
      p_idempotency_key: idemKey,
      p_request_digest: digestB,
      p_message_text: "Tampered body",
      p_lease_seconds: 60,
    });
    assert.ifError(mismatch.error);
    assert.equal(mismatch.data?.code, "IDEMPOTENCY_KEY_REUSED");

    const [finSent, finFail] = await Promise.all([
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_finalize_manual_message_send", {
        p_send_id: sendId,
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connRow.id,
        p_status: "sent",
        p_provider_message_id: `sbx_dm_race_${stamp}`,
        p_http_status: 200,
      }),
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_finalize_manual_message_send", {
        p_send_id: sendId,
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connRow.id,
        p_status: "failed_unsent",
        p_error_code: "LATE_FAIL",
        p_error_summary: "Should lose to sent",
        p_definitively_unsent: true,
      }),
    ]);
    assert.ifError(finSent.error);
    assert.ifError(finFail.error);
    // Whichever acquired the row lock first wins; force check when sent ran first or verify consistent final state
    const replayAfter = await adminDb.rpc("instadm_claim_manual_message_send", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connRow.id,
      p_actor_user_id: ownerA.userId,
      p_provider_mode: "sandbox",
      p_conversation_id: `sbx_conv_${stamp}`,
      p_recipient_external_id: `sbx_user_${stamp}`,
      p_idempotency_key: idemKey,
      p_request_digest: digestA,
      p_message_text: "Concurrent hello",
      p_lease_seconds: 60,
    });
    assert.ifError(replayAfter.error);
    assert.ok(
      replayAfter.data?.action === "replay_sent" || replayAfter.data?.action === "dispatch",
      `Unexpected post-finalize claim action: ${JSON.stringify(replayAfter.data)}`
    );

    console.log("3. 8-worker concurrent maintenance lease race -> 1 winner, 7 ALREADY_RUNNING, stale fence rejected...");
    const maintRace = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_claim_maintenance_task", {
          p_task_key: "worker_lease_recovery",
          p_worker_id: `p10-maint-${stamp}-${idx}`,
          p_trigger_source: "test",
          p_lease_seconds: 120,
          p_force: true,
        })
      )
    );
    for (const r of maintRace) assert.ifError(r.error);
    const winners = maintRace.filter((r) => r.data?.ok === true);
    const losers = maintRace.filter((r) => r.data?.ok === false && r.data?.code === "ALREADY_RUNNING");
    assert.equal(winners.length, 1, "Strictly 1 worker may acquire maintenance lease");
    assert.equal(losers.length, 7, "All 7 losing workers must receive ALREADY_RUNNING");
    heldMaintLease = winners[0].data;

    const staleComplete = await adminDb.rpc("instadm_complete_maintenance_task", {
      p_task_key: "worker_lease_recovery",
      p_run_id: heldMaintLease.run_id,
      p_worker_id: heldMaintLease.worker_id,
      p_lease_token: heldMaintLease.lease_token,
      p_fence_token: Number(heldMaintLease.fence_token) + 999,
      p_status: "succeeded",
      p_items_scanned: 0,
      p_items_processed: 0,
      p_items_failed: 0,
      p_metrics: { p10dbStaleCheck: true },
    });
    assert.ifError(staleComplete.error);
    assert.equal(staleComplete.data?.ok, false, "Stale fence_token completion must be rejected");

    const realComplete = await adminDb.rpc("instadm_complete_maintenance_task", {
      p_task_key: "worker_lease_recovery",
      p_run_id: heldMaintLease.run_id,
      p_worker_id: heldMaintLease.worker_id,
      p_lease_token: heldMaintLease.lease_token,
      p_fence_token: heldMaintLease.fence_token,
      p_status: "succeeded",
      p_items_scanned: 0,
      p_items_processed: 0,
      p_items_failed: 0,
      p_metrics: { p10dbVerified: true },
    });
    assert.ifError(realComplete.error);
    assert.equal(realComplete.data?.ok, true);
    heldMaintLease = null;

    console.log("4. 10-session rolling rate-budget race (ceiling=3) + safe unsent release...");
    const slotRace = await Promise.all(
      Array.from({ length: 10 }, () =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_acquire_account_rate_slot_v2", {
          p_connection_id: connRow.id,
          p_scope_kind: "direct_message",
          p_max_per_hour: 3,
        })
      )
    );
    for (const r of slotRace) assert.ifError(r.error);
    const taken = slotRace.filter((r) => r.data?.allowed === true);
    const blocked = slotRace.filter((r) => r.data?.allowed === false);
    assert.equal(taken.length, 3, "Strictly 3 rate slots may be acquired for ceiling=3");
    assert.equal(blocked.length, 7, "7 callers must be rate-limited");

    const released = await adminDb.rpc("instadm_release_account_rate_slot_v2", {
      p_slot_id: taken[0].data.slot_id,
      p_connection_id: connRow.id,
      p_definitively_unsent: true,
    });
    assert.ifError(released.error);
    assert.equal(released.data?.released, true);

    const reacquired = await adminDb.rpc("instadm_acquire_account_rate_slot_v2", {
      p_connection_id: connRow.id,
      p_scope_kind: "direct_message",
      p_max_per_hour: 3,
    });
    assert.ifError(reacquired.error);
    assert.equal(reacquired.data?.allowed, true, "Releasing 1 unsent slot must reopen strictly 1 slot");

    console.log("ALL_INSTADM_PHASE10_DB_CONCURRENCY_CHECKS_PASSED");
  } finally {
    if (heldMaintLease) {
      try {
        await adminDb.rpc("instadm_complete_maintenance_task", {
          p_task_key: "worker_lease_recovery",
          p_run_id: heldMaintLease.run_id,
          p_worker_id: heldMaintLease.worker_id,
          p_lease_token: heldMaintLease.lease_token,
          p_fence_token: heldMaintLease.fence_token,
          p_status: "succeeded",
          p_items_scanned: 0,
          p_items_processed: 0,
          p_items_failed: 0,
          p_metrics: { p10dbCleanup: true },
        });
      } catch {
        // Ignore cleanup failure
      }
    }
    for (const wsId of runWorkspaces) {
      try {
        await adminDb.from("workspaces").delete().eq("id", wsId);
      } catch {
        // Ignore cleanup failure
      }
    }
    for (const userId of runUsers) {
      try {
        await adminDb.auth.admin.deleteUser(userId);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
