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
    if (!res.error && res.data?.user?.id) {
      return res.data.user;
    }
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
  await adminDb.from("user_profiles").upsert({
    id: user.id,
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

  try {
    console.log("0. Provision isolated Phase 7 DB concurrency test workspaces...");
    const password = `BiolioP7Db!${crypto.randomBytes(6).toString("hex")}`;
    const ownerA = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p7db-a-${stamp}@biolio.invalid`,
      password,
      `p7dba${stamp.slice(0, 10)}`
    );
    const ownerB = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p7db-b-${stamp}@biolio.invalid`,
      password,
      `p7dbb${stamp.slice(0, 10)}`
    );
    runUsers.push(ownerA.userId, ownerB.userId);
    runWorkspaces.push(ownerA.workspaceId, ownerB.workspaceId);

    const extLiveA = `178414_p7live_${stamp}`;
    const extSbxA = `sbx_p7a_${stamp}`;
    const { data: insertedConns, error: connErr } = await adminDb
      .from("instagram_connections")
      .insert([
        {
          workspace_id: ownerA.workspaceId,
          channel_type: "instagram",
          provider_mode: "live",
          login_product: "instagram_login",
          ig_user_id: extLiveA,
          ig_username: `live_p7_${stamp}`,
          account_type: "CREATOR",
          status: "connected",
          is_paused: false,
          hourly_ceiling: 200,
        },
        {
          workspace_id: ownerA.workspaceId,
          channel_type: "instagram",
          provider_mode: "sandbox",
          login_product: "instagram_login",
          ig_user_id: extSbxA,
          ig_username: `sbx_p7_${stamp}`,
          account_type: "CREATOR",
          status: "connected",
          is_paused: false,
          hourly_ceiling: 100,
        },
      ])
      .select("id, provider_mode, ig_user_id");
    assert.ifError(connErr);
    const connLiveA = insertedConns.find((c) => c.ig_user_id === extLiveA);
    const connSbxA = insertedConns.find((c) => c.ig_user_id === extSbxA);

    const seedEv = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "comment",
      p_external_account_id: extSbxA,
      p_external_event_id: `p7_seed_${stamp}`,
      p_dedup_key: `instagram:sandbox:${connSbxA.id}:comment:p7_seed_${stamp}`,
      p_payload: { text: "p7" },
      p_payload_summary: { kind: "comment", preview: "p7" },
      p_signature_verified: true,
      p_enqueue_job: false,
    });
    assert.ifError(seedEv.error);
    const inboundEventId = seedEv.data.inbound_event_id;

    const linkSlug = `p7${crypto.randomBytes(4).toString("hex")}`;
    const saveRule = await adminDb.rpc("instadm_save_automation_rule", {
      p_workspace_id: ownerA.workspaceId,
      p_actor_user_id: ownerA.userId,
      p_connection_id: connSbxA.id,
      p_name: `Phase7 DB Rule ${stamp}`,
      p_status: "ACTIVE",
      p_trigger_type: "COMMENT",
      p_post_scope: "ANY",
      p_media_ids: [],
      p_match_mode: "KEYWORDS",
      p_keywords: ["p7"],
      p_whole_word: true,
      p_once_per_contact: false,
      p_response_config: {
        publicReply: { enabled: true, variants: ["DMed you @{username}!"] },
        opening: { enabled: true, text: "Tap below", buttonLabel: "Send link" },
        followGate: { enabled: false, text: "", buttonLabel: "" },
        message: {
          text: "Your Phase 7 link:",
          buttons: [{ label: "Open Link", url: "https://example.com/p7-pack" }],
        },
      },
      p_tracked_links: [
        {
          position: 0,
          slug: linkSlug,
          label: "Open Link",
          destination_url: "https://example.com/p7-pack",
        },
      ],
    });
    assert.ifError(saveRule.error);
    const rule = saveRule.data.rule;
    const verId = rule.current_version_id;

    console.log("1. Concurrent v4 SKIP LOCKED claims, mode isolation, and pre-send single-in-flight reservation...");
    const deliveries = [];
    for (let i = 0; i < 4; i += 1) {
      const tc = await adminDb.rpc("instadm_touch_contact", {
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connSbxA.id,
        p_external_user_id: `p7fan_${stamp}_${i}`,
        p_username: `p7fan_${i}`,
        p_interaction_type: "comment",
      });
      const plan = await adminDb.rpc("instadm_plan_delivery_with_actions", {
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connSbxA.id,
        p_rule_id: rule.id,
        p_rule_version_id: verId,
        p_inbound_event_id: inboundEventId,
        p_contact_id: tc.data.contact.id,
        p_contact_external_id: `p7fan_${stamp}_${i}`,
        p_trigger_kind: "comment",
        p_external_event_id: `cmt_${stamp}_${i}`,
        p_dedup_key: `sandbox:${rule.id}:comment:cmt_${stamp}_${i}`,
        p_once_per_contact: false,
        p_matched_keyword: "p7",
        p_trigger_text: "p7",
        p_primary_action_kind: "opening_dm",
        p_primary_step_tag: "opening",
        p_primary_payload: { text: "Tap below" },
        p_has_gate: true,
        p_has_follow_gate: false,
        p_final_payload: { text: "Your Phase 7 link:" },
        p_planned_public_reply_text: `DMed you @p7fan_${i}!`,
        p_planned_public_reply_variant_index: 0,
      });
      assert.ifError(plan.error);
      assert.equal(plan.data?.ok, true);
      deliveries.push(plan.data);
    }

    // Live connection job must stay completely isolated from sandbox workers
    const liveFan = await adminDb.rpc("instadm_touch_contact", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connLiveA.id,
      p_external_user_id: `p7livefan_${stamp}`,
      p_username: "livefan",
      p_interaction_type: "comment",
    });
    const livePlan = await adminDb.rpc("instadm_plan_delivery_with_actions", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connLiveA.id,
      p_rule_id: rule.id,
      p_rule_version_id: verId,
      p_inbound_event_id: inboundEventId,
      p_contact_id: liveFan.data.contact.id,
      p_contact_external_id: `p7livefan_${stamp}`,
      p_trigger_kind: "comment",
      p_external_event_id: `cmt_live_${stamp}`,
      p_dedup_key: `live:${rule.id}:comment:cmt_live_${stamp}`,
      p_once_per_contact: false,
      p_primary_action_kind: "content_dm",
      p_primary_step_tag: "content",
      p_primary_payload: { text: "Should never run in sbx" },
      p_has_gate: false,
    });
    assert.equal(livePlan.data?.ok, true);

    const w1 = `p7-w1-${stamp}`;
    const w2 = `p7-w2-${stamp}`;
    const [c1, c2] = await Promise.all([
      adminDb.rpc("instadm_claim_outbound_jobs_v4", {
        p_worker_id: w1,
        p_provider_mode: "sandbox",
        p_batch_size: 2,
        p_lease_seconds: 5,
      }),
      adminDb.rpc("instadm_claim_outbound_jobs_v4", {
        p_worker_id: w2,
        p_provider_mode: "sandbox",
        p_batch_size: 2,
        p_lease_seconds: 5,
      }),
    ]);
    assert.ifError(c1.error);
    assert.ifError(c2.error);
    const jobs1 = c1.data || [];
    const jobs2 = c2.data || [];
    const ids1 = new Set(jobs1.map((j) => j.id));
    for (const j of jobs2) {
      assert.equal(ids1.has(j.id), false, "SKIP LOCKED claimed overlapping v4 job");
    }
    assert.equal(jobs1.length + jobs2.length, 4);
    for (const j of [...jobs1, ...jobs2]) {
      assert.equal(j.provider_mode, "sandbox");
      assert.notEqual(j.delivery_id, livePlan.data.delivery_id);
    }

    const jobA = jobs1[0];
    const workerA = w1;
    const jobB = jobs1[1];
    const workerB = w1;

    // Job A: Reserve -> reject wrong fence -> mark dispatching -> simulate lease crash!
    const resA = await adminDb.rpc("instadm_reserve_outbound_dispatch", {
      p_job_id: jobA.id,
      p_worker_id: workerA,
      p_lease_token: jobA.lease_token,
      p_fence_token: jobA.fence_token,
      p_action_kind: "opening_dm",
      p_step_tag: "opening",
      p_action_payload: { text: "Tap below" },
      p_request_digest: `sha_${stamp}_a`,
      p_scope_kind: "private_reply",
      p_max_per_hour: 100,
      p_require_rate_slot: true,
    });
    assert.ifError(resA.error);
    assert.equal(resA.data?.reserved, true);

    const wrongFenceStart = await adminDb.rpc("instadm_mark_dispatch_started", {
      p_attempt_id: resA.data.attempt_id,
      p_worker_id: workerA,
      p_lease_token: jobA.lease_token,
      p_fence_token: jobA.fence_token + 99,
    });
    assert.equal(wrongFenceStart.data?.started, false);
    assert.equal(wrongFenceStart.data?.code, "LEASE_FENCE_LOST");

    const startA = await adminDb.rpc("instadm_mark_dispatch_started", {
      p_attempt_id: resA.data.attempt_id,
      p_worker_id: workerA,
      p_lease_token: jobA.lease_token,
      p_fence_token: jobA.fence_token,
    });
    assert.equal(startA.data?.started, true);

    // Job B: Only reserved (never called mark_dispatch_started) -> safe pre-send recovery!
    const resB = await adminDb.rpc("instadm_reserve_outbound_dispatch", {
      p_job_id: jobB.id,
      p_worker_id: workerB,
      p_lease_token: jobB.lease_token,
      p_fence_token: jobB.fence_token,
      p_action_kind: "opening_dm",
      p_step_tag: "opening",
      p_action_payload: { text: "Tap below" },
      p_request_digest: `sha_${stamp}_b`,
      p_scope_kind: "private_reply",
      p_max_per_hour: 100,
      p_require_rate_slot: true,
    });
    assert.equal(resB.data?.reserved, true);

    console.log("2. Expire 5s leases -> safe reaper v3 isolates dispatching (Job A) and requeues reserved (Job B)...");
    // Extend Job C & D from w2 so only A and B expire!
    for (const jc of jobs2) {
      await adminDb.rpc("instadm_renew_outbound_lease", {
        p_job_id: jc.id,
        p_worker_id: w2,
        p_lease_token: jc.lease_token,
        p_fence_token: jc.fence_token,
        p_lease_seconds: 60,
      });
    }

    await sleep(5500);
    const reap = await adminDb.rpc("instadm_reclaim_expired_leases_v3");
    assert.ifError(reap.error);
    assert.ok(reap.data?.unknown_isolated_outbound >= 1, "Dispatching crashed lease must isolate to OUTCOME_UNKNOWN");
    assert.ok(reap.data?.requeued_outbound >= 1, "Reserved-only crashed lease must requeue safely");

    const { data: delAStatus } = await adminDb
      .from("instadm_deliveries")
      .select("status")
      .eq("id", jobA.delivery_id)
      .single();
    assert.equal(delAStatus.status, "OUTCOME_UNKNOWN");

    console.log("3. Late confirmed acceptance save on Job A + dependent public_reply unblock + early tap promotion...");
    // First hold an early postback on Job C while it's dispatching
    const jobC = jobs2[0];
    const delCPlan = deliveries.find((d) => d.delivery_id === jobC.delivery_id);
    const resC = await adminDb.rpc("instadm_reserve_outbound_dispatch", {
      p_job_id: jobC.id,
      p_worker_id: w2,
      p_lease_token: jobC.lease_token,
      p_fence_token: jobC.fence_token,
      p_action_kind: "opening_dm",
      p_step_tag: "opening",
      p_action_payload: { text: "Tap below" },
      p_scope_kind: "private_reply",
      p_require_rate_slot: false,
    });
    assert.equal(resC.data?.reserved, true);
    await adminDb.rpc("instadm_mark_dispatch_started", {
      p_attempt_id: resC.data.attempt_id,
      p_worker_id: w2,
      p_lease_token: jobC.lease_token,
      p_fence_token: jobC.fence_token,
    });

    // Simulate fan tapping button while opening_dm HTTP response is still committing
    const earlyTap = await adminDb.rpc("instadm_record_postback_continuation_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_delivery_id: jobC.delivery_id,
      p_sender_external_id: `p7fan_${stamp}_${deliveries.indexOf(delCPlan)}`,
      p_expected_generation: 0,
    });
    assert.ifError(earlyTap.error);
    assert.equal(earlyTap.data?.held_early_interaction, true);

    // Late acceptance save promotes Job A from outcome_unknown -> AWAITING_RESPONSE + unblocks public_reply
    const lateSave = await adminDb.rpc("instadm_record_dispatch_outcome", {
      p_attempt_id: resA.data.attempt_id,
      p_worker_id: workerA,
      p_lease_token: jobA.lease_token,
      p_fence_token: jobA.fence_token,
      p_provider_outcome: "confirmed_acceptance",
      p_next_delivery_status: "AWAITING_RESPONSE",
      p_next_delivery_stage: "AWAITING_OPENING",
      p_provider_message_id: `late_mid_${stamp}`,
      p_http_status: 200,
      p_allow_late_acceptance_save: true,
    });
    assert.ifError(lateSave.error);
    assert.equal(lateSave.data?.ok, true);
    assert.ok(lateSave.data?.public_reply_job_id, "Confirmed opening accept must enqueue independent public_reply");

    // Normal outcome on Job C promotes buffered early tap!
    const confirmC = await adminDb.rpc("instadm_record_dispatch_outcome", {
      p_attempt_id: resC.data.attempt_id,
      p_worker_id: w2,
      p_lease_token: jobC.lease_token,
      p_fence_token: jobC.fence_token,
      p_provider_outcome: "confirmed_acceptance",
      p_next_delivery_status: "AWAITING_RESPONSE",
      p_next_delivery_stage: "AWAITING_OPENING",
      p_provider_message_id: `mid_c_${stamp}`,
      p_http_status: 200,
      p_allow_late_acceptance_save: false,
    });
    assert.ifError(confirmC.error);
    assert.ok(confirmC.data?.promoted_early_postback_job_id, "Held early tap must auto-promote upon acceptance commit");

    console.log("4. Verify cooldown gating, operator recovery RPCs, bot-filtered clicks & RLS isolation...");
    await adminDb
      .from("instagram_connections")
      .update({ cooldown_until: new Date(Date.now() + 60_000).toISOString(), cooldown_reason: "META_RATE_LIMITED" })
      .eq("id", connSbxA.id);

    const cooldownClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v4", {
      p_worker_id: `p7-cd-${stamp}`,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.equal((cooldownClaim.data || []).length, 0, "Connections in cooldown must not be claimed");

    await adminDb
      .from("instagram_connections")
      .update({ cooldown_until: null, cooldown_reason: null })
      .eq("id", connSbxA.id);

    // Cancel unsent final BLOCKED action cleanly on Job D
    const jobD = jobs2[1];
    const delDPlan = deliveries.find((d) => d.delivery_id === jobD.delivery_id);
    const cancelRes = await adminDb.rpc("instadm_cancel_unsent_action", {
      p_action_id: delDPlan.final_action_id,
      p_actor_user_id: ownerA.userId,
      p_actor_surface: "workspace_api",
      p_reason: "Phase 7 concurrency cancel check",
    });
    assert.ifError(cancelRes.error);
    assert.equal(cancelRes.data?.ok, true);

    // Bot vs Human tracked clicks & outbound diagnostics RPC
    const visitor = crypto.createHash("sha256").update(`v7_${stamp}`).digest("hex");
    await adminDb.rpc("instadm_register_tracked_link_click", {
      p_slug: linkSlug,
      p_delivery_id: jobA.delivery_id,
      p_visitor_hash: visitor,
      p_is_bot_suspected: false,
    });
    await adminDb.rpc("instadm_register_tracked_link_click", {
      p_slug: linkSlug,
      p_delivery_id: jobA.delivery_id,
      p_visitor_hash: visitor,
      p_is_bot_suspected: true,
    });

    const diag = await adminDb.rpc("instadm_get_outbound_diagnostics", {
      p_workspace_id: ownerA.workspaceId,
      p_provider_mode: "sandbox",
    });
    assert.ifError(diag.error);
    assert.equal(diag.data?.clicks_total, 2);
    assert.equal(diag.data?.clicks_human_suspected, 1);
    assert.equal(diag.data?.clicks_deduplicated, 1);

    // Cross-tenant RLS isolation
    const [bVerLinks, bActions] = await Promise.all([
      ownerB.authedDb.from("instadm_rule_version_links").select("id").eq("workspace_id", ownerA.workspaceId),
      ownerB.authedDb.from("instadm_delivery_actions").select("id").eq("workspace_id", ownerA.workspaceId),
    ]);
    assert.equal((bVerLinks.data || []).length, 0);
    assert.equal((bActions.data || []).length, 0);

    console.log("ALL_INSTADM_PHASE7_DB_CONCURRENCY_CHECKS_PASSED");
  } finally {
    if (runWorkspaces.length > 0) {
      await adminDb.from("instadm_deliveries").delete().in("workspace_id", runWorkspaces);
      await adminDb.from("instadm_inbound_events").delete().in("workspace_id", runWorkspaces);
      await adminDb.from("workspaces").delete().in("id", runWorkspaces);
    }
    for (const uid of runUsers) {
      await adminDb.auth.admin.deleteUser(uid).catch(() => {});
    }
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE7_DB_FAILED:", err);
  process.exitCode = 1;
});
