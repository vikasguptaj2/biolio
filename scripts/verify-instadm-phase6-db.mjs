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
    const msg = String(lastError?.message || "");
    const status = Number(lastError?.status || 0);
    const retryable =
      lastError?.name === "AuthRetryableFetchError" ||
      status === 502 ||
      status === 503 ||
      status === 504 ||
      /timed out|timeout|retry|ECONNRESET|ETIMEDOUT/i.test(msg);
    if (!retryable || attempt === maxAttempts) {
      throw lastError;
    }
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
  const userId = user.id;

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
    console.log("0. Provision isolated Phase 6 DB concurrency test workspaces...");
    const password = `BiolioP6Db!${crypto.randomBytes(6).toString("hex")}`;
    const ownerA = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p6db-a-${stamp}@biolio.invalid`,
      password,
      `p6dba${stamp.replace(/[^a-z0-9]/gi, "").slice(0, 12)}`
    );
    const ownerB = await provisionTestUser(
      adminDb,
      supabaseUrl,
      anonKey,
      `p6db-b-${stamp}@biolio.invalid`,
      password,
      `p6dbb${stamp.replace(/[^a-z0-9]/gi, "").slice(0, 12)}`
    );
    runUsers.push(ownerA.userId, ownerB.userId);
    runWorkspaces.push(ownerA.workspaceId, ownerB.workspaceId);

    const extLiveA = `p6db_live_a_${stamp}`;
    const extSbxA = `p6db_sbx_a_${stamp}`;
    const extSbxB = `p6db_sbx_b_${stamp}`;

    const { data: insertedConns, error: connErr } = await adminDb
      .from("instagram_connections")
      .insert([
        {
          workspace_id: ownerA.workspaceId,
          channel_type: "instagram",
          provider_mode: "live",
          login_product: "instagram_login",
          ig_user_id: extLiveA,
          ig_username: `live_p6_${stamp}`,
          account_type: "CREATOR",
          status: "connected",
          is_paused: false,
          hourly_ceiling: 100,
        },
        {
          workspace_id: ownerA.workspaceId,
          channel_type: "instagram",
          provider_mode: "sandbox",
          login_product: "sandbox",
          ig_user_id: extSbxA,
          ig_username: `sbx_p6a_${stamp}`,
          account_type: "CREATOR",
          status: "connected",
          is_paused: false,
          hourly_ceiling: 4,
        },
        {
          workspace_id: ownerB.workspaceId,
          channel_type: "instagram",
          provider_mode: "sandbox",
          login_product: "sandbox",
          ig_user_id: extSbxB,
          ig_username: `sbx_p6b_${stamp}`,
          account_type: "CREATOR",
          status: "connected",
          is_paused: false,
          hourly_ceiling: 100,
        },
      ])
      .select("id, workspace_id, provider_mode, ig_user_id");
    assert.ifError(connErr);
    assert.equal(insertedConns.length, 3);

    const connLiveA = insertedConns.find((c) => c.ig_user_id === extLiveA);
    const connSbxA = insertedConns.find((c) => c.ig_user_id === extSbxA);

    const seedEvent = await adminDb.rpc("instadm_enqueue_inbound_event_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_channel_type: "instagram",
      p_provider_mode: "sandbox",
      p_event_kind: "comment",
      p_external_account_id: extSbxA,
      p_external_event_id: `seed_ev_${stamp}`,
      p_dedup_key: `instagram:sandbox:${connSbxA.id}:comment:seed_${stamp}`,
      p_payload: { text: "guide" },
      p_payload_summary: { kind: "comment", preview: "guide" },
      p_signature_verified: true,
      p_enqueue_job: false,
    });
    assert.ifError(seedEvent.error);
    const inboundEventId = seedEvent.data.inbound_event_id;
    assert.ok(inboundEventId);

    const linkSlug = `p6${crypto.randomBytes(4).toString("hex")}`;
    const saveRule1 = await adminDb.rpc("instadm_save_automation_rule", {
      p_workspace_id: ownerA.workspaceId,
      p_actor_user_id: ownerA.userId,
      p_connection_id: connSbxA.id,
      p_name: `Phase6 DB Rule 1 ${stamp}`,
      p_status: "ACTIVE",
      p_trigger_type: "COMMENT",
      p_post_scope: "ANY",
      p_media_ids: [],
      p_match_mode: "KEYWORDS",
      p_keywords: ["guide"],
      p_whole_word: true,
      p_once_per_contact: true,
      p_response_config: {
        publicReply: { enabled: true, variants: ["Sent to your DMs!"] },
        opening: { enabled: true, text: "Tap to unlock", buttonLabel: "Send guide" },
        followGate: { enabled: false, text: "", buttonLabel: "" },
        message: {
          text: "Here is your pack {username}",
          buttons: [{ label: "Download", url: "https://example.com/p6-pack" }],
        },
      },
      p_tracked_links: [
        {
          position: 0,
          slug: linkSlug,
          label: "Download",
          destination_url: "https://example.com/p6-pack",
        },
      ],
      p_priority: 100,
    });
    assert.ifError(saveRule1.error);
    assert.equal(saveRule1.data?.ok, true);
    const rule1 = saveRule1.data.rule;
    const rule1VersionId = rule1.current_version_id;
    assert.ok(rule1.id && rule1VersionId);

    console.log("1. Multi-worker SKIP LOCKED outbound v3 start & concurrent postback continuation race...");
    const batchContacts = [];
    for (let i = 0; i < 6; i += 1) {
      const tc = await adminDb.rpc("instadm_touch_contact", {
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connSbxA.id,
        p_external_user_id: `fan_${stamp}_${i}`,
        p_username: `fan_${i}`,
        p_interaction_type: "comment",
        p_count_interaction: true,
      });
      assert.ifError(tc.error);
      assert.equal(tc.data?.ok, true);
      batchContacts.push(tc.data.contact);
    }

    const createdDeliveries = [];
    for (let i = 0; i < 6; i += 1) {
      const enq = await adminDb.rpc("instadm_enqueue_outbound_delivery_v2", {
        p_workspace_id: ownerA.workspaceId,
        p_connection_id: connSbxA.id,
        p_rule_id: rule1.id,
        p_rule_version_id: rule1VersionId,
        p_inbound_event_id: inboundEventId,
        p_contact_id: batchContacts[i].id,
        p_contact_external_id: batchContacts[i].external_user_id,
        p_trigger_kind: "comment",
        p_external_event_id: `evt_batch_${stamp}_${i}`,
        p_dedup_key: `sandbox:${rule1.id}:comment:evt_batch_${stamp}_${i}`,
        p_once_per_contact: true,
        p_matched_keyword: "guide",
        p_trigger_text: "Send guide please",
        p_rendered_payload: {},
        p_stage: "PENDING",
      });
      assert.ifError(enq.error);
      assert.equal(enq.data?.skipped, false);
      createdDeliveries.push({ deliveryId: enq.data.delivery_id, jobId: enq.data.job_id, contact: batchContacts[i] });
    }

    // Also prove live outbound v3 claim returns 0 when live is not claimed / no live deliveries exist
    const liveProbeClaim = await makeDbClient(supabaseUrl, serviceKey).rpc("instadm_claim_outbound_jobs_v3", {
      p_worker_id: `out-live-probe-${stamp}`,
      p_provider_mode: "live",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(liveProbeClaim.error);
    assert.equal(
      (liveProbeClaim.data || []).filter((j) => j.workspace_id === ownerA.workspaceId).length,
      0,
      "Live outbound worker must never claim sandbox jobs"
    );

    const [oc1, oc2, oc3, oc4] = await Promise.all(
      [1, 2, 3, 4].map((w) => {
        const wId = `out-w${w}-${stamp}`;
        return makeDbClient(supabaseUrl, serviceKey)
          .rpc("instadm_claim_outbound_jobs_v3", {
            p_worker_id: wId,
            p_provider_mode: "sandbox",
            p_batch_size: 2,
            p_lease_seconds: 60,
          })
          .then((res) => ({ ...res, _workerId: wId }));
      })
    );
    assert.ifError(oc1.error);
    assert.ifError(oc2.error);
    assert.ifError(oc3.error);
    assert.ifError(oc4.error);

    const expectedJobIds = new Set(createdDeliveries.map((d) => d.jobId));
    const claimedAll = [oc1, oc2, oc3, oc4]
      .flatMap((res) => (res.data || []).map((row) => ({ ...row, _claimedBy: res._workerId })))
      .filter((j) => expectedJobIds.has(j.id));
    const claimedUniqueIds = new Set(claimedAll.map((j) => j.id));
    assert.equal(claimedAll.length, 6, `4 workers should claim 6 distinct start jobs, got ${claimedAll.length}`);
    assert.equal(claimedUniqueIds.size, 6, "SKIP LOCKED must prevent overlapping outbound job claims");

    // Put job[0] into AWAITING_RESPONSE / AWAITING_OPENING, complete jobs[1..5] as SENT
    const jOpen = claimedAll.find((j) => j.delivery_id === createdDeliveries[0].deliveryId);
    const finOpen = await adminDb.rpc("instadm_finish_outbound_job_v2", {
      p_job_id: jOpen.id,
      p_worker_id: jOpen._claimedBy,
      p_lease_token: jOpen.lease_token,
      p_fence_token: jOpen.fence_token,
      p_outcome: "awaiting_response",
      p_delivery_status: "AWAITING_RESPONSE",
      p_delivery_stage: "AWAITING_OPENING",
      p_public_reply_sent_at: new Date().toISOString(),
      p_rendered_payload: { step: "opening", text: "Tap to unlock" },
    });
    assert.ifError(finOpen.error);

    for (const jRest of claimedAll.filter((j) => j.id !== jOpen.id)) {
      const finSent = await adminDb.rpc("instadm_finish_outbound_job_v2", {
        p_job_id: jRest.id,
        p_worker_id: jRest._claimedBy,
        p_lease_token: jRest.lease_token,
        p_fence_token: jRest.fence_token,
        p_outcome: "sent",
        p_delivery_status: "SENT",
        p_delivery_stage: "COMPLETED",
        p_provider_message_id: `mid_init_${jRest.id}`,
      });
      assert.ifError(finSent.error);
    }

    // Wrong sender cannot enqueue postback
    const badSenderPb = await adminDb.rpc("instadm_enqueue_outbound_postback", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_delivery_id: createdDeliveries[0].deliveryId,
      p_sender_external_id: "attacker_999",
    });
    assert.ifError(badSenderPb.error);
    assert.equal(badSenderPb.data?.ok, false, "Mismatched postback sender must fail");

    // 5 concurrent true-sender postback taps -> strictly 1 enqueued + 4 duplicates
    const pbRace = await Promise.all(
      Array.from({ length: 5 }, () =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_enqueue_outbound_postback", {
          p_workspace_id: ownerA.workspaceId,
          p_connection_id: connSbxA.id,
          p_delivery_id: createdDeliveries[0].deliveryId,
          p_sender_external_id: createdDeliveries[0].contact.external_user_id,
        })
      )
    );
    for (const r of pbRace) assert.ifError(r.error);
    const pbWinners = pbRace.filter((r) => r.data?.ok === true && r.data?.enqueued === true);
    const pbDups = pbRace.filter((r) => r.data?.ok === true && r.data?.duplicate === true);
    assert.equal(pbWinners.length, 1, "Concurrent postbacks must enqueue strictly 1 postback job");
    assert.equal(pbDups.length, 4);

    // Claim and complete postback job
    const pbWorkerId = `out-pb-${stamp}`;
    const pbClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v3", {
      p_worker_id: pbWorkerId,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(pbClaim.error);
    const pbJob = (pbClaim.data || []).find((j) => j.id === pbWinners[0].data.job_id);
    assert.ok(pbJob, "Expected postback job to be claimed");
    assert.equal(pbJob.job_kind, "postback");

    const pbFinish = await adminDb.rpc("instadm_finish_outbound_job_v2", {
      p_job_id: pbJob.id,
      p_worker_id: pbWorkerId,
      p_lease_token: pbJob.lease_token,
      p_fence_token: pbJob.fence_token,
      p_outcome: "sent",
      p_delivery_status: "SENT",
      p_delivery_stage: "COMPLETED",
      p_provider_message_id: `mid_pb_${stamp}`,
    });
    assert.ifError(pbFinish.error);

    console.log("2. Concurrent 10-session once_per_contact race...");
    const onceContactRes = await adminDb.rpc("instadm_touch_contact", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_external_user_id: `once_fan_${stamp}`,
      p_username: "once_fan",
      p_interaction_type: "comment",
    });
    const onceContact = onceContactRes.data.contact;

    const onceRace = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_enqueue_outbound_delivery_v2", {
          p_workspace_id: ownerA.workspaceId,
          p_connection_id: connSbxA.id,
          p_rule_id: rule1.id,
          p_rule_version_id: rule1VersionId,
          p_inbound_event_id: inboundEventId,
          p_contact_id: onceContact.id,
          p_contact_external_id: onceContact.external_user_id,
          p_trigger_kind: "comment",
          p_external_event_id: `once_cmt_${stamp}_${idx}`,
          p_dedup_key: `sandbox:${rule1.id}:comment:once_${stamp}_${idx}`,
          p_once_per_contact: true,
          p_matched_keyword: "guide",
          p_trigger_text: "guide",
          p_rendered_payload: {},
          p_stage: "PENDING",
        })
      )
    );
    for (const r of onceRace) assert.ifError(r.error);
    assert.equal(onceRace.filter((r) => r.data?.skipped === false).length, 1);
    assert.equal(onceRace.filter((r) => r.data?.skipped === true && r.data?.reason === "ONCE_PER_CONTACT").length, 9);

    const onceCleanWorkerId = `out-once-clean-${stamp}`;
    const onceWinClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v3", {
      p_worker_id: onceCleanWorkerId,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    const onceJob = (onceWinClaim.data || []).find(
      (j) => j.id === onceRace.find((r) => r.data?.skipped === false)?.data?.job_id
    );
    if (onceJob) {
      await adminDb.rpc("instadm_finish_outbound_job_v2", {
        p_job_id: onceJob.id,
        p_worker_id: onceCleanWorkerId,
        p_lease_token: onceJob.lease_token,
        p_fence_token: onceJob.fence_token,
        p_outcome: "sent",
        p_delivery_status: "SENT",
        p_delivery_stage: "COMPLETED",
        p_provider_message_id: `mid_once_${stamp}`,
      });
    }

    console.log("3. Concurrent 10-session NEXT_POST single-winner scope binding race...");
    const saveNextRule = await adminDb.rpc("instadm_save_automation_rule", {
      p_workspace_id: ownerA.workspaceId,
      p_actor_user_id: ownerA.userId,
      p_connection_id: connSbxA.id,
      p_name: `NextPost Race Rule ${stamp}`,
      p_status: "ACTIVE",
      p_trigger_type: "COMMENT",
      p_post_scope: "NEXT_POST",
      p_media_ids: [],
      p_match_mode: "ANYTHING",
      p_keywords: [],
      p_whole_word: true,
      p_once_per_contact: false,
      p_response_config: {
        publicReply: { enabled: false, variants: [] },
        opening: { enabled: false, text: "", buttonLabel: "" },
        followGate: { enabled: false, text: "", buttonLabel: "" },
        message: { text: "Next post DM", buttons: [] },
      },
      p_tracked_links: [],
      p_priority: 90,
    });
    assert.ifError(saveNextRule.error);
    const nextRuleId = saveNextRule.data.rule.id;

    const scopeRace = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_resolve_automation_scope", {
          p_rule_id: nextRuleId,
          p_workspace_id: ownerA.workspaceId,
          p_media_id: `media_race_${stamp}_${idx}`,
          p_actor_user_id: ownerA.userId,
        })
      )
    );
    for (const r of scopeRace) assert.ifError(r.error);
    const scopeWinners = scopeRace.filter((r) => r.data?.bound === true);
    const scopeLosers = scopeRace.filter((r) => r.data?.bound === false);
    assert.equal(scopeWinners.length, 1, "Strictly one NEXT_POST bind may succeed concurrently");
    assert.equal(scopeLosers.length, 9);

    console.log("4. Rolling hourly rate-budget race, slot release & deferral-cap SKIP preserving once_per_contact...");
    const liveRate = await adminDb.rpc("instadm_acquire_account_rate_slot", {
      p_connection_id: connLiveA.id,
      p_max_per_hour: 750,
    });
    assert.equal(liveRate.data?.allowed, false);
    assert.equal(liveRate.data?.code, "AUTOMATION_DISABLED");

    const rateRace = await Promise.all(
      Array.from({ length: 10 }, () =>
        makeDbClient(supabaseUrl, serviceKey).rpc("instadm_acquire_account_rate_slot", {
          p_connection_id: connSbxA.id,
          p_max_per_hour: 4,
        })
      )
    );
    for (const r of rateRace) assert.ifError(r.error);
    assert.equal(rateRace.filter((r) => r.data?.allowed === true).length, 4);
    assert.equal(rateRace.filter((r) => r.data?.allowed === false && r.data?.code === "HOURLY_RATE_LIMIT_REACHED").length, 6);

    const released = await adminDb.rpc("instadm_release_account_rate_slot", {
      p_connection_id: connSbxA.id,
    });
    assert.equal(released.data?.released, true);
    const reacquired = await adminDb.rpc("instadm_acquire_account_rate_slot", {
      p_connection_id: connSbxA.id,
      p_max_per_hour: 4,
    });
    assert.equal(reacquired.data?.allowed, true);

    // Enqueue cRate on rule1 (once_per_contact = true), defer past max_deferrals=2 -> SKIPPED -> re-enqueue allowed!
    const rateFanRes = await adminDb.rpc("instadm_touch_contact", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_external_user_id: `rate_fan_${stamp}`,
      p_username: "rate_fan",
      p_interaction_type: "comment",
    });
    const rateFan = rateFanRes.data.contact;

    const rateEnq = await adminDb.rpc("instadm_enqueue_outbound_delivery_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_rule_id: rule1.id,
      p_rule_version_id: rule1VersionId,
      p_inbound_event_id: inboundEventId,
      p_contact_id: rateFan.id,
      p_contact_external_id: rateFan.external_user_id,
      p_trigger_kind: "comment",
      p_external_event_id: `rate_defer_${stamp}_1`,
      p_dedup_key: `sandbox:${rule1.id}:comment:rate_defer_${stamp}_1`,
      p_once_per_contact: true,
      p_matched_keyword: "guide",
      p_trigger_text: "guide",
      p_rendered_payload: {},
      p_stage: "PENDING",
    });
    assert.equal(rateEnq.data?.skipped, false);
    const deferredDeliveryId = rateEnq.data.delivery_id;

    let skippedAtCap = false;
    for (let step = 1; step <= 3; step += 1) {
      const deferWorkerId = `out-defer-${stamp}-${step}`;
      const claimRes = await adminDb.rpc("instadm_claim_outbound_jobs_v3", {
        p_worker_id: deferWorkerId,
        p_provider_mode: "sandbox",
        p_batch_size: 10,
        p_lease_seconds: 60,
      });
      const targetJob = (claimRes.data || []).find((j) => j.delivery_id === deferredDeliveryId);
      assert.ok(targetJob, `Expected deferred job on iteration ${step}`);
      const resched = await adminDb.rpc("instadm_reschedule_outbound_rate_limited_v2", {
        p_job_id: targetJob.id,
        p_worker_id: deferWorkerId,
        p_lease_token: targetJob.lease_token,
        p_fence_token: targetJob.fence_token,
        p_next_available_at: new Date(Date.now() - 1000).toISOString(),
        p_max_deferrals: 2,
      });
      assert.ifError(resched.error);
      if (resched.data?.skipped === true) {
        skippedAtCap = true;
        break;
      }
      // Postgres instadm_reschedule_outbound_rate_limited_v2 enforces at least +1s before reclaim
      await sleep(1150);
    }
    assert.equal(skippedAtCap, true, "Rate-limit deferral past cap must finish job as skipped");

    const { data: skippedDelRow } = await adminDb
      .from("instadm_deliveries")
      .select("status")
      .eq("id", deferredDeliveryId)
      .single();
    assert.equal(skippedDelRow.status, "SKIPPED");

    // Re-enqueuing rateFan under the SAME once_per_contact rule MUST succeed after SKIPPED
    const reEnqAfterSkip = await adminDb.rpc("instadm_enqueue_outbound_delivery_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_rule_id: rule1.id,
      p_rule_version_id: rule1VersionId,
      p_inbound_event_id: inboundEventId,
      p_contact_id: rateFan.id,
      p_contact_external_id: rateFan.external_user_id,
      p_trigger_kind: "comment",
      p_external_event_id: `rate_defer_${stamp}_2`,
      p_dedup_key: `sandbox:${rule1.id}:comment:rate_defer_${stamp}_2`,
      p_once_per_contact: true,
      p_matched_keyword: "guide",
      p_trigger_text: "guide retry after skip",
      p_rendered_payload: {},
      p_stage: "PENDING",
    });
    assert.equal(reEnqAfterSkip.data?.skipped, false, "SKIPPED delivery must not lock once_per_contact");

    // Cleanly finish this retry job
    const deferCleanWorkerId = `out-defer-clean-${stamp}`;
    const cleanRetryClaim = await adminDb.rpc("instadm_claim_outbound_jobs_v3", {
      p_worker_id: deferCleanWorkerId,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    const retryJob = (cleanRetryClaim.data || []).find((j) => j.delivery_id === reEnqAfterSkip.data.delivery_id);
    if (retryJob) {
      await adminDb.rpc("instadm_finish_outbound_job_v2", {
        p_job_id: retryJob.id,
        p_worker_id: deferCleanWorkerId,
        p_lease_token: retryJob.lease_token,
        p_fence_token: retryJob.fence_token,
        p_outcome: "sent",
        p_delivery_status: "SENT",
        p_delivery_stage: "COMPLETED",
        p_provider_message_id: `mid_rate_retry_${stamp}`,
      });
    }

    console.log("5. Verify outcome_unknown non-replay + tracked click attribution + cross-tenant RLS...");
    const unkFanRes = await adminDb.rpc("instadm_touch_contact", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_external_user_id: `unk_fan_${stamp}`,
      p_username: "unk_fan",
      p_interaction_type: "comment",
    });
    const unkFan = unkFanRes.data.contact;

    const unkEnq = await adminDb.rpc("instadm_enqueue_outbound_delivery_v2", {
      p_workspace_id: ownerA.workspaceId,
      p_connection_id: connSbxA.id,
      p_rule_id: rule1.id,
      p_rule_version_id: rule1VersionId,
      p_inbound_event_id: inboundEventId,
      p_contact_id: unkFan.id,
      p_contact_external_id: unkFan.external_user_id,
      p_trigger_kind: "comment",
      p_external_event_id: `unk_${stamp}`,
      p_dedup_key: `sandbox:${rule1.id}:comment:unk_${stamp}`,
      p_once_per_contact: false,
      p_matched_keyword: "guide",
      p_trigger_text: "guide",
      p_rendered_payload: {},
      p_stage: "PENDING",
    });
    assert.equal(unkEnq.data?.skipped, false);

    const unkWorkerId = `out-unk-${stamp}`;
    const unkClaimRes = await adminDb.rpc("instadm_claim_outbound_jobs_v3", {
      p_worker_id: unkWorkerId,
      p_provider_mode: "sandbox",
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    const unkJob = (unkClaimRes.data || []).find((j) => j.id === unkEnq.data.job_id);
    assert.ok(unkJob);

    const unkFin = await adminDb.rpc("instadm_finish_outbound_job_v2", {
      p_job_id: unkJob.id,
      p_worker_id: unkWorkerId,
      p_lease_token: unkJob.lease_token,
      p_fence_token: unkJob.fence_token,
      p_outcome: "outcome_unknown",
      p_delivery_status: "OUTCOME_UNKNOWN",
      p_delivery_stage: "COMPLETED",
      p_error_code: "META_AMBIGUOUS_TIMEOUT",
      p_error_message: "Timeout after request write",
    });
    assert.ifError(unkFin.error);

    const { data: unkDelRow } = await adminDb
      .from("instadm_deliveries")
      .select("status")
      .eq("id", unkEnq.data.delivery_id)
      .single();
    assert.equal(unkDelRow.status, "OUTCOME_UNKNOWN");

    const { data: replayCheck } = await adminDb.rpc("instadm_replay_dead_letter_jobs_v2", {
      p_queue: "outbound",
      p_job_ids: [unkJob.id],
      p_max_jobs: 5,
    });
    assert.equal(replayCheck?.replayed, 0, "Normal DLQ replay must NEVER replay outcome_unknown jobs");

    // Tracked click attribution & analytics RPC
    const clickRes = await adminDb.rpc("instadm_register_tracked_link_click", {
      p_slug: linkSlug,
      p_delivery_id: createdDeliveries[0].deliveryId,
      p_visitor_hash: crypto.createHash("sha256").update(`v_${stamp}`).digest("hex"),
    });
    assert.ifError(clickRes.error);
    assert.equal(clickRes.data?.found, true);
    assert.equal(clickRes.data?.destination_url, "https://example.com/p6-pack");

    const analyticsRes = await adminDb.rpc("instadm_get_workspace_analytics", {
      p_workspace_id: ownerA.workspaceId,
      p_provider_mode: "sandbox",
      p_days: 30,
    });
    assert.ifError(analyticsRes.error);
    assert.ok(Number(analyticsRes.data?.totals?.sent || 0) >= 6);
    assert.equal(Number(analyticsRes.data?.totals?.clicks || 0), 1);

    // Cross-tenant RLS isolation (ownerB must see 0 rows of ownerA)
    const [rRulesB, rContactsB, rDelivB, rLinksB] = await Promise.all([
      ownerB.authedDb.from("automation_rules").select("id").eq("workspace_id", ownerA.workspaceId),
      ownerB.authedDb.from("instadm_contacts").select("id").eq("workspace_id", ownerA.workspaceId),
      ownerB.authedDb.from("instadm_deliveries").select("id").eq("workspace_id", ownerA.workspaceId),
      ownerB.authedDb.from("instadm_tracked_links").select("id").eq("workspace_id", ownerA.workspaceId),
    ]);
    assert.equal((rRulesB.data || []).length, 0);
    assert.equal((rContactsB.data || []).length, 0);
    assert.equal((rDelivB.data || []).length, 0);
    assert.equal((rLinksB.data || []).length, 0);

    console.log("ALL_INSTADM_PHASE6_DB_CONCURRENCY_CHECKS_PASSED");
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
  console.error("INSTADM_PHASE6_DB_FAILED:", err);
  process.exitCode = 1;
});
