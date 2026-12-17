import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { assertLocalSupabaseEnv } from "./lib/local-env-guard.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

function makeDbClient(url, key, bearer) {
  return createClient(url, key, {
    global: bearer ? { headers: { Authorization: `Bearer ${bearer}` } } : undefined,
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function provisionTestUser(adminDb, supabaseUrl, anonKey, email, password, handle) {
  const created = await adminDb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: handle },
  });
  assert.ok(created.data?.user?.id, created.error?.message || "createUser failed");
  const userId = created.data.user.id;

  await adminDb.from("user_profiles").upsert({
    id: userId,
    email,
    full_name: handle,
    account_status: "active",
  });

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
  const workspaceId = provData?.workspace_id;
  assert.ok(workspaceId);

  return { userId, workspaceId, authedDb };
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

  try {
    console.log("0. Provision isolated Phase 5 DB test workspaces and connections...");
    const password = `BiolioP5Db!${crypto.randomBytes(6).toString("hex")}`;
    const ownerA = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p5db-a-${stamp}@biolio.invalid`,
      password,
      `p5dba${stamp.replace(/[^a-z0-9]/gi, "").slice(0, 12)}`
    );
    const ownerB = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p5db-b-${stamp}@biolio.invalid`,
      password,
      `p5dbb${stamp.replace(/[^a-z0-9]/gi, "").slice(0, 12)}`
    );
    runUsers.push(ownerA.userId, ownerB.userId);
    runWorkspaces.push(ownerA.workspaceId, ownerB.workspaceId);

    const extLiveA = `p5db_live_a_${stamp}`;
    const extSbxA = `p5db_sbx_a_${stamp}`;
    const extSbxB = `p5db_sbx_b_${stamp}`;

    const { data: insertedConns, error: connErr } = await adminDb
      .from("instagram_connections")
      .insert([
        {
          workspace_id: ownerA.workspaceId,
          channel_type: "instagram",
          provider_mode: "live",
          login_product: "instagram_login",
          ig_user_id: extLiveA,
          ig_username: `live_a_${stamp}`,
          status: "connected",
          is_paused: false,
        },
        {
          workspace_id: ownerA.workspaceId,
          channel_type: "instagram",
          provider_mode: "sandbox",
          login_product: "sandbox",
          ig_user_id: extSbxA,
          ig_username: `sbx_a_${stamp}`,
          status: "connected",
          is_paused: false,
        },
        {
          workspace_id: ownerB.workspaceId,
          channel_type: "instagram",
          provider_mode: "sandbox",
          login_product: "sandbox",
          ig_user_id: extSbxB,
          ig_username: `sbx_b_${stamp}`,
          status: "connected",
          is_paused: false,
        },
      ])
      .select("id, workspace_id, provider_mode, ig_user_id");
    assert.ifError(connErr);
    assert.equal(insertedConns.length, 3);

    const connLiveA = insertedConns.find((c) => c.ig_user_id === extLiveA);
    const connSbxA = insertedConns.find((c) => c.ig_user_id === extSbxA);
    const connSbxB = insertedConns.find((c) => c.ig_user_id === extSbxB);

    console.log("1. 20-session concurrent duplicate webhook race -> strictly 1 enqueued, 19 duplicates...");
    const raceDedup = `instagram:live:${connLiveA.id}:comment:race_${stamp}`;
    const raceCalls = Array.from({ length: 20 }, (_, i) =>
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_enqueue_inbound_event_v2", {
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connLiveA.id,
        p_channel_type: "instagram",
        p_provider_mode: "live",
        p_event_kind: "comment",
        p_external_account_id: extLiveA,
        p_external_event_id: `race_${stamp}`,
        p_dedup_key: raceDedup,
        p_payload: { text: "pricing", delivery: i },
        p_payload_summary: { kind: "comment", preview: "pricing" },
        p_signature_verified: true,
        p_correlation_id: `corr_race_${i}`,
        p_enqueue_job: true,
        p_max_attempts: 5,
        p_priority: 100,
      })
    );
    const raceResults = await Promise.all(raceCalls);
    for (const r of raceResults) assert.ifError(r.error);

    const firsts = raceResults.filter((r) => r.data?.duplicate === false && r.data?.enqueued === true);
    const dups = raceResults.filter((r) => r.data?.duplicate === true && r.data?.enqueued === false);
    assert.equal(firsts.length, 1, `Expected 1 non-duplicate winner, got ${firsts.length}`);
    assert.equal(dups.length, 19, `Expected 19 suppressed duplicates, got ${dups.length}`);

    const { data: evRow } = await adminDb
      .from("instadm_inbound_events")
      .select("id, duplicate_count, status")
      .eq("dedup_key", raceDedup)
      .single();
    assert.equal(evRow.duplicate_count, 19);
    assert.equal(evRow.status, "queued");

    const { data: connCounters } = await adminDb
      .from("instagram_connections")
      .select("webhook_events_received, webhook_events_enqueued, webhook_duplicates_suppressed")
      .eq("id", connLiveA.id)
      .single();
    assert.equal(connCounters.webhook_events_received, 1);
    assert.equal(connCounters.webhook_events_enqueued, 1);
    assert.equal(connCounters.webhook_duplicates_suppressed, 19);

    console.log("2. Verify transaction rollback on invalid queue insert & live/sandbox isolation...");
    const rollbackKey = `instagram:sandbox:${connSbxA.id}:comment:rb_${stamp}`;
    const rbRes = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "comment",
      p_external_account_id: extSbxA,
      p_external_event_id: `rb_${stamp}`,
      p_dedup_key: rollbackKey,
      p_payload: { text: "rollback" },
      p_payload_summary: { kind: "comment" },
      p_signature_verified: true,
      p_enqueue_job: true,
      p_max_attempts: 0,
      p_priority: 100,
    });
    assert.ok(rbRes.error, "Invalid max_attempts=0 must abort transaction");
    const { data: orphanCheck } = await adminDb
      .from("instadm_inbound_events")
      .select("id")
      .eq("dedup_key", rollbackKey);
    assert.equal(orphanCheck.length, 0, "Failed queue enqueue must roll back inbound event row");

    // Seed an event in WS B as well so RLS isolation has cross-tenant rows
    await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
      p_workspace_id: ownerB.workspaceId,
      p_connection_id: connSbxB.id,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "postback",
      p_external_account_id: extSbxB,
      p_external_event_id: `b_ev_${stamp}`,
      p_dedup_key: `instagram:sandbox:${connSbxB.id}:postback:b_ev_${stamp}`,
      p_payload: { secretWsB: "do_not_leak" },
      p_payload_summary: { kind: "postback" },
      p_signature_verified: true,
      p_enqueue_job: true,
      p_max_attempts: 5,
      p_priority: 200,
    });

    console.log("3. Verify authenticated RLS isolation, column-level payload hiding, and RPC denial...");
    const sanitizedRead = await ownerA.authedDb
      .from("instadm_inbound_events")
      .select("id, workspace_id, event_kind, status, duplicate_count, payload_summary, correlation_id")
      .eq("workspace_id", ownerA.workspaceId);
    assert.ifError(sanitizedRead.error);
    assert.ok(sanitizedRead.data.length >= 1);

    const crossTenantRead = await ownerA.authedDb
      .from("instadm_inbound_events")
      .select("id")
      .eq("workspace_id", ownerB.workspaceId);
    assert.ifError(crossTenantRead.error);
    assert.equal(crossTenantRead.data.length, 0);

    const rawPayloadRead = await ownerA.authedDb
      .from("instadm_inbound_events")
      .select("id, payload")
      .eq("workspace_id", ownerA.workspaceId);
    assert.ok(rawPayloadRead.error, "Authenticated client MUST fail closed when selecting raw payload column");

    const rogueRpc = await ownerA.authedDb.rpc("instadm_get_workspace_queue_summary", {
      p_workspace_id: ownerA.workspaceId,
    });
    assert.ok(rogueRpc.error, "Authenticated client MUST NOT execute service_role queue summary RPC");

    console.log("4. Multi-worker concurrent SKIP LOCKED claiming, lease renewal, fencing, retry & DLQ replay...");
    const batchJobs = [];
    for (let i = 0; i < 6; i += 1) {
      const enq = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connSbxA.id,
        p_channel_type: "instagram",
        p_provider_mode: "sandbox",
        p_event_kind: i % 2 === 0 ? "story_reply" : "message",
        p_external_account_id: extSbxA,
        p_external_event_id: `skip_${stamp}_${i}`,
        p_dedup_key: `instagram:sandbox:${connSbxA.id}:msg:skip_${stamp}_${i}`,
        p_payload: { idx: i },
        p_payload_summary: { idx: i },
        p_signature_verified: true,
        p_enqueue_job: true,
        p_max_attempts: 3,
        p_priority: 1,
      });
      assert.ifError(enq.error);
      batchJobs.push(enq.data.job_id);
    }

    const [c1, c2, c3] = await Promise.all([
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_claim_inbound_jobs_v3", {
        p_worker_id: `wkr1-${stamp}`,
        p_provider_mode: "sandbox",
        p_batch_size: 2,
        p_lease_seconds: 60,
      }),
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_claim_inbound_jobs_v3", {
        p_worker_id: `wkr2-${stamp}`,
        p_provider_mode: "sandbox",
        p_batch_size: 2,
        p_lease_seconds: 60,
      }),
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_claim_inbound_jobs_v3", {
        p_worker_id: `wkr3-${stamp}`,
        p_provider_mode: "sandbox",
        p_batch_size: 2,
        p_lease_seconds: 60,
      }),
    ]);
    assert.ifError(c1.error);
    assert.ifError(c2.error);
    assert.ifError(c3.error);

    const allClaimed = [...c1.data, ...c2.data, ...c3.data];
    const uniqueClaimIds = new Set(allClaimed.map((j) => j.id));
    assert.equal(batchJobs.length, 6);
    assert.equal(allClaimed.length, 6, "3 workers x batch 2 should claim 6 distinct jobs");
    assert.equal(uniqueClaimIds.size, 6, "SKIP LOCKED must prevent overlapping claims");

    const jFirst = allClaimed[0];
    const renewOk = await adminDb.rpc("instadm_renew_inbound_lease", {
      p_job_id: jFirst.id,
      p_worker_id: jFirst.lease_owner,
      p_lease_token: jFirst.lease_token,
      p_fence_token: jFirst.fence_token,
      p_extend_seconds: 120,
    });
    assert.equal(renewOk.data?.ok, true);

    const renewStale = await adminDb.rpc("instadm_renew_inbound_lease", {
      p_job_id: jFirst.id,
      p_worker_id: jFirst.lease_owner,
      p_lease_token: jFirst.lease_token,
      p_fence_token: jFirst.fence_token + 5,
      p_extend_seconds: 120,
    });
    assert.equal(renewStale.data?.code, "LEASE_FENCE_LOST");

    // Complete first job, fail second permanently -> replay -> complete
    const compOk = await adminDb.rpc("instadm_complete_inbound_job_v2", {
      p_job_id: jFirst.id,
      p_worker_id: jFirst.lease_owner,
      p_lease_token: jFirst.lease_token,
      p_fence_token: jFirst.fence_token,
      p_event_status: "processed",
    });
    assert.equal(compOk.data?.ok, true);

    const jSecond = allClaimed[1];
    const permFail = await adminDb.rpc("instadm_fail_inbound_job_v2", {
      p_job_id: jSecond.id,
      p_worker_id: jSecond.lease_owner,
      p_lease_token: jSecond.lease_token,
      p_fence_token: jSecond.fence_token,
      p_error_code: "TEST_PERM_ERR",
      p_error_message: "Permanent error test",
      p_retryable: false,
      p_backoff_seconds: 30,
    });
    assert.equal(permFail.data?.status, "dead_letter");

    // Stale completion after job failed/released MUST fail fence
    const staleAck = await adminDb.rpc("instadm_complete_inbound_job_v2", {
      p_job_id: jSecond.id,
      p_worker_id: jSecond.lease_owner,
      p_lease_token: jSecond.lease_token,
      p_fence_token: jSecond.fence_token,
      p_event_status: "processed",
    });
    assert.equal(staleAck.data?.code, "LEASE_FENCE_LOST");

    const replayed = await adminDb.rpc("instadm_replay_dead_letter_jobs_v2", {
      p_queue: "inbound",
      p_job_ids: [jSecond.id],
      p_max_jobs: 5,
    });
    assert.equal(replayed.data?.replayed, 1);

    // Retryable failure transitions event back to 'queued' cleanly before completion cleanup
    const jThird = allClaimed[2];
    const retryFail = await adminDb.rpc("instadm_fail_inbound_job_v2", {
      p_job_id: jThird.id,
      p_worker_id: jThird.lease_owner,
      p_lease_token: jThird.lease_token,
      p_fence_token: jThird.fence_token,
      p_error_code: "TEST_TRANSIENT_ERR",
      p_error_message: "Temporary timeout",
      p_retryable: true,
      p_backoff_seconds: 120,
    });
    assert.equal(retryFail.data?.status, "delayed");
    assert.equal(retryFail.data?.dead_lettered, false);
    const { data: retryEv } = await adminDb
      .from("instadm_inbound_events")
      .select("status")
      .eq("id", jThird.inbound_event_id)
      .single();
    assert.equal(retryEv.status, "queued");

    // Cleanly resolve remaining claimed jobs in test workspace
    for (const jRemaining of allClaimed.slice(3)) {
      await adminDb.rpc("instadm_complete_inbound_job_v2", {
        p_job_id: jRemaining.id,
        p_worker_id: jRemaining.lease_owner,
        p_lease_token: jRemaining.lease_token,
        p_fence_token: jRemaining.fence_token,
        p_event_status: "ignored",
        p_ignore_reason: "test_cleanup",
      });
    }

    const summaryRes = await adminDb.rpc("instadm_get_workspace_queue_summary", {
      p_workspace_id: ownerA.workspaceId,
      p_provider_mode: "sandbox",
    });
    assert.ifError(summaryRes.error);
    assert.ok(summaryRes.data?.inbound_queue?.completed >= 1);

    console.log("5. Verify Phase 5.1 mode-filtered claiming, non-attempt-burning deferral, OAuth session-binding race & two-phase MFA recovery...");
    // Sandbox v3 claimer MUST NEVER touch pending 'live' job (evRow from Section 1)
    const { data: evBeforeLiveClaim, error: evBeforeErr } = await adminDb
      .from("instadm_inbound_events")
      .select("status")
      .eq("id", evRow.id)
      .single();
    assert.ifError(evBeforeErr);
    assert.equal(evBeforeLiveClaim.status, "queued", "Live event must remain queued after sandbox claiming");

    const sbxIdleClaim = await adminDb.rpc("instadm_claim_inbound_jobs_v3", {
      p_worker_id: `wkr-sbx-idle-${stamp}`,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(sbxIdleClaim.error);
    const wsSbxClaims = (sbxIdleClaim.data || []).filter(
      (j) => j.workspace_id === ownerA.workspaceId
    );
    assert.equal(
      wsSbxClaims.filter((j) => j.provider_mode === "live").length,
      0,
      "Sandbox worker must NEVER claim live jobs"
    );
    assert.equal(
      wsSbxClaims.length,
      1,
      "Expected only the 1 replayed sandbox job jSecond to be claimable"
    );
    assert.equal(wsSbxClaims[0].id, jSecond.id);
    assert.equal(wsSbxClaims[0].provider_mode, "sandbox");

    // Complete the replayed sandbox job, then verify a sandbox worker claims 0 while live job stays ready
    const completeReplayed = await adminDb.rpc("instadm_complete_inbound_job_v2", {
      p_job_id: wsSbxClaims[0].id,
      p_worker_id: wsSbxClaims[0].lease_owner,
      p_lease_token: wsSbxClaims[0].lease_token,
      p_fence_token: wsSbxClaims[0].fence_token,
      p_event_status: "processed",
    });
    assert.equal(completeReplayed.data?.ok, true);

    const sbxIdleClaim2 = await adminDb.rpc("instadm_claim_inbound_jobs_v3", {
      p_worker_id: `wkr-sbx-idle2-${stamp}`,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(sbxIdleClaim2.error);
    assert.equal(
      (sbxIdleClaim2.data || []).filter((j) => j.workspace_id === ownerA.workspaceId).length,
      0,
      "Sandbox worker must claim 0 jobs when only live jobs remain ready"
    );

    // Enqueue a live event with max_attempts = 1 so deferral refunds attempt_count cleanly instead of dead-lettering
    const liveOneAttempt = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connLiveA.id,
      p_channel_type: "instagram",
      p_provider_mode: "live",
      p_event_kind: "comment",
      p_external_account_id: extLiveA,
      p_external_event_id: `live_defer_${stamp}`,
      p_dedup_key: `instagram:live:${connLiveA.id}:comment:live_defer_${stamp}`,
      p_payload: { text: "paused live webhook" },
      p_payload_summary: { kind: "comment" },
      p_signature_verified: true,
      p_enqueue_job: true,
      p_max_attempts: 1,
      p_priority: 10,
    });
    assert.ifError(liveOneAttempt.error);

    const liveClaim = await adminDb.rpc("instadm_claim_inbound_jobs_v3", {
      p_worker_id: `wkr-live-${stamp}`,
      p_provider_mode: "live",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(liveClaim.error);
    const liveClaimed = (liveClaim.data || []).filter((j) => j.workspace_id === ownerA.workspaceId);
    assert.ok(liveClaimed.length >= 2, "Live v3 claim must claim pending live jobs for workspace A");
    for (const lj of liveClaimed) {
      assert.equal(lj.provider_mode, "live");
      assert.equal(lj.attempt_count, 1);
      const deferred = await adminDb.rpc("instadm_defer_inbound_job", {
        p_job_id: lj.id,
        p_worker_id: lj.lease_owner,
        p_lease_token: lj.lease_token,
        p_fence_token: lj.fence_token,
        p_reason_code: "LIVE_AUTOMATION_PAUSED",
        p_reason_message: "Paused during Phase 5.1 DB verification",
        p_delay_seconds: 10,
      });
      assert.ifError(deferred.error);
      assert.equal(deferred.data?.ok, true);
      assert.equal(deferred.data?.deferred, true);
      assert.equal(deferred.data?.attempt_count, 0, "Deferral must refund claim attempt_count");
      assert.equal(deferred.data?.dead_lettered, false, "Deferral must never dead-letter max_attempts=1 job");
    }

    const liveSummary = await adminDb.rpc("instadm_get_workspace_queue_summary", {
      p_workspace_id: ownerA.workspaceId,
      p_provider_mode: "live",
    });
    assert.ifError(liveSummary.error);
    assert.equal(liveSummary.data?.inbound_queue?.dead_letter, 0);
    assert.ok(liveSummary.data?.inbound_queue?.delayed >= 2);

    const invalidOutClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v2", {
      p_worker_id: `out-bad-${stamp}`,
      p_provider_mode: "invalid_mode",
      p_batch_size: 5,
      p_lease_seconds: 60,
    });
    assert.ok(invalidOutClaim.error, "Invalid provider mode on outbound v2 claim must fail closed");

    const okOutClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v2", {
      p_worker_id: `out-sbx-${stamp}`,
      p_provider_mode: "sandbox",
      p_batch_size: 5,
      p_lease_seconds: 60,
    });
    assert.ifError(okOutClaim.error);

    // 12-session OAuth nonce session-binding race: wrong-session same-user rejected without consuming nonce
    const nonceHashRace = crypto.createHash("sha256").update(`nonce_${stamp}`).digest("hex");
    const sessGoodHash = crypto.createHash("sha256").update(`sess_good_${stamp}`).digest("hex");
    const sessWrongHash = crypto.createHash("sha256").update(`sess_wrong_${stamp}`).digest("hex");

    const badRedirectNonce = await adminDb.rpc("instadm_issue_oauth_nonce_v3", {
      p_nonce_hash: crypto.createHash("sha256").update(`bad_redir_${stamp}`).digest("hex"),
      p_workspace_id: ownerA.workspaceId,
      p_user_id: ownerA.userId,
      p_session_id_hash: sessGoodHash,
      p_channel_type: "instagram",
      p_login_product: "sandbox",
      p_operation: "connect",
      p_redirect_to: "//evil.com",
      p_ttl_seconds: 300,
    });
    assert.ok(badRedirectNonce.error, "Unsafe OAuth redirect_to must fail in instadm_issue_oauth_nonce_v3");

    const issuedNonce = await adminDb.rpc("instadm_issue_oauth_nonce_v3", {
      p_nonce_hash: nonceHashRace,
      p_workspace_id: ownerA.workspaceId,
      p_user_id: ownerA.userId,
      p_session_id_hash: sessGoodHash,
      p_channel_type: "instagram",
      p_login_product: "sandbox",
      p_operation: "connect",
      p_redirect_to: "/dashboard/automation/accounts",
      p_ttl_seconds: 300,
    });
    assert.ifError(issuedNonce.error);
    assert.equal(issuedNonce.data?.ok, true);

    const wrongSessionRes = await makeDbClient(supabaseUrl, serviceKey).rpc(
      "instadm_consume_oauth_nonce_v2",
      {
        p_nonce_hash: nonceHashRace,
        p_workspace_id: ownerA.workspaceId,
        p_user_id: ownerA.userId,
        p_session_id_hash: sessWrongHash,
        p_channel_type: "instagram",
        p_login_product: "sandbox",
        p_operation: "connect",
      }
    );
    assert.ifError(wrongSessionRes.error);
    assert.equal(wrongSessionRes.data?.ok, false);
    assert.equal(wrongSessionRes.data?.code, "OAUTH_SESSION_MISMATCH");

    const nonceRaceResults = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_consume_oauth_nonce_v2", {
          p_nonce_hash: nonceHashRace,
          p_workspace_id: ownerA.workspaceId,
          p_user_id: ownerA.userId,
          p_session_id_hash: idx % 2 === 0 ? sessGoodHash : sessWrongHash,
          p_channel_type: "instagram",
          p_login_product: "sandbox",
          p_operation: "connect",
        })
      )
    );
    for (const r of nonceRaceResults) assert.ifError(r.error);
    const nonceWinners = nonceRaceResults.filter((r) => r.data?.ok === true);
    const nonceWrongRej = nonceRaceResults.filter((r) => r.data?.code === "OAUTH_SESSION_MISMATCH");
    const nonceReplays = nonceRaceResults.filter((r) => r.data?.code === "NONCE_ALREADY_CONSUMED");
    assert.equal(nonceWinners.length, 1, "Exactly one initiating-session caller must win nonce race");
    assert.equal(nonceWrongRej.length, 6, "All wrong-session callers must fail with OAUTH_SESSION_MISMATCH");
    assert.equal(nonceReplays.length, 5, "Remaining same-session racers must fail with NONCE_ALREADY_CONSUMED");

    // Two-phase MFA recovery lock race + abort code preservation
    const mfaHash1 = crypto.createHash("sha256").update(`mfa1_${stamp}`).digest("hex");
    const mfaHash2 = crypto.createHash("sha256").update(`mfa2_${stamp}`).digest("hex");
    const activateRes = await adminDb.rpc("instadm_activate_mfa", {
      p_user_id: ownerA.userId,
      p_recovery_code_hashes: [mfaHash1, mfaHash2],
    });
    assert.ifError(activateRes.error);
    assert.equal(activateRes.data?.ok, true);

    const lease1 = crypto.randomUUID();
    const lease2 = crypto.randomUUID();
    const [mfaBegin1, mfaBegin2] = await Promise.all([
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_begin_mfa_recovery", {
        p_user_id: ownerA.userId,
        p_code_hashes: [mfaHash1],
        p_lease_id: lease1,
        p_ttl_seconds: 30,
      }),
      makeDbClient(supabaseUrl, serviceKey).rpc("instadm_begin_mfa_recovery", {
        p_user_id: ownerA.userId,
        p_code_hashes: [mfaHash2],
        p_lease_id: lease2,
        p_ttl_seconds: 30,
      }),
    ]);
    assert.ifError(mfaBegin1.error);
    assert.ifError(mfaBegin2.error);
    const mfaBegins = [
      { lease: lease1, hash: mfaHash1, data: mfaBegin1.data },
      { lease: lease2, hash: mfaHash2, data: mfaBegin2.data },
    ];
    const beginWinner = mfaBegins.find((x) => x.data?.ok === true);
    const beginLoser = mfaBegins.find((x) => x.data?.code === "MFA_RECOVERY_IN_PROGRESS");
    assert.ok(beginWinner, "One MFA recovery lease must succeed");
    assert.ok(beginLoser, "Competing concurrent MFA recovery lease must fail with MFA_RECOVERY_IN_PROGRESS");

    const abortRes = await adminDb.rpc("instadm_abort_mfa_recovery", {
      p_user_id: ownerA.userId,
      p_lease_id: beginWinner.lease,
    });
    assert.ifError(abortRes.error);
    assert.equal(abortRes.data?.ok, true);

    const retryLease = crypto.randomUUID();
    const retryBegin = await adminDb.rpc("instadm_begin_mfa_recovery", {
      p_user_id: ownerA.userId,
      p_code_hashes: [beginWinner.hash],
      p_lease_id: retryLease,
      p_ttl_seconds: 30,
    });
    assert.ifError(retryBegin.error);
    assert.equal(retryBegin.data?.ok, true, "Aborted recovery must preserve recovery code for retry");

    const finalizeRes = await adminDb.rpc("instadm_finalize_mfa_recovery", {
      p_user_id: ownerA.userId,
      p_lease_id: retryLease,
      p_code_hash: beginWinner.hash,
    });
    assert.ifError(finalizeRes.error);
    assert.equal(finalizeRes.data?.ok, true);
    assert.equal(finalizeRes.data?.mfa_enabled, false);

    console.log("ALL_INSTADM_PHASE5_DB_CONCURRENCY_CHECKS_PASSED");
  } finally {
    if (runWorkspaces.length > 0) {
      await adminDb.from("instadm_inbound_events").delete().in("workspace_id", runWorkspaces);
      await adminDb.from("workspaces").delete().in("id", runWorkspaces);
    }
    for (const uid of runUsers) {
      await adminDb.auth.admin.deleteUser(uid);
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE5_DB_FAILED:", err);
  process.exit(1);
});
