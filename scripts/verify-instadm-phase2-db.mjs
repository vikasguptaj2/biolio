import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { assertLocalSupabaseEnv } from "./lib/local-env-guard.mjs";

const require = createRequire(import.meta.url);
const { createClient } = require("@supabase/supabase-js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

async function run() {
  const { supabaseUrl, anonKey, serviceKey } = assertLocalSupabaseEnv({
    requireServiceRole: true,
    requireAnonKey: true,
  });

  const makeAdminClient = () =>
    createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  const adminDb = makeAdminClient();
  const runId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const emailA = `instadm-p2a-${runId}@biolio.invalid`;
  const emailB = `instadm-p2b-${runId}@biolio.invalid`;
  const password = "BiolioInstaDM!2026";
  let userA = null;
  let userB = null;
  let wsA = null;
  let wsB = null;

  try {
    console.log("0. Provision two isolated local users & workspaces...");
    const uA = await createUserWithRetry(adminDb, { email: emailA, password, email_confirm: true });
    const uB = await createUserWithRetry(adminDb, { email: emailB, password, email_confirm: true });
    userA = uA.id;
    userB = uB.id;

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: sAData, error: sAErr } = await authClient.auth.signInWithPassword({ email: emailA, password });
    assert.ifError(sAErr);
    const clientA = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${sAData.session.access_token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: provA, error: provAErr } = await clientA.rpc("provision_bio_workspace", {
      p_handle: `i2a_${runId.slice(0, 12)}`,
      p_display_name: "InstaDM P2 A",
      p_creator_role: "Creator",
      p_template_id: "sunday-studio",
    });
    assert.ifError(provAErr);
    wsA = provA.workspace_id;

    const { data: sBData, error: sBErr } = await authClient.auth.signInWithPassword({ email: emailB, password });
    assert.ifError(sBErr);
    const clientB = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: `Bearer ${sBData.session.access_token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: provB, error: provBErr } = await clientB.rpc("provision_bio_workspace", {
      p_handle: `i2b_${runId.slice(0, 12)}`,
      p_display_name: "InstaDM P2 B",
      p_creator_role: "Creator",
      p_template_id: "sunday-studio",
    });
    assert.ifError(provBErr);
    wsB = provB.workspace_id;

    // Seed multi-account connections (2 live + 1 sandbox for A, 1 live for B)
    const { data: conns, error: connErr } = await adminDb
      .from("instagram_connections")
      .insert([
        {
          workspace_id: wsA,
          channel_type: "instagram",
          provider_mode: "live",
          login_product: "instagram_login",
          ig_user_id: `ig-live-a1-${runId}`,
          ig_username: `live_a1_${runId}`,
          account_type: "CREATOR",
          status: "connected",
          hourly_ceiling: 100,
        },
        {
          workspace_id: wsA,
          channel_type: "instagram",
          provider_mode: "live",
          login_product: "facebook_login",
          ig_user_id: `ig-live-a2-${runId}`,
          ig_username: `live_a2_${runId}`,
          account_type: "BUSINESS",
          status: "connected",
          hourly_ceiling: 100,
        },
        {
          workspace_id: wsA,
          channel_type: "instagram",
          provider_mode: "sandbox",
          login_product: "sandbox",
          ig_user_id: `ig-live-a1-${runId}`,
          ig_username: `sandbox_a_${runId}`,
          account_type: "CREATOR",
          status: "connected",
          hourly_ceiling: 5,
        },
        {
          workspace_id: wsB,
          channel_type: "instagram",
          provider_mode: "live",
          login_product: "instagram_login",
          ig_user_id: `ig-live-b1-${runId}`,
          ig_username: `live_b1_${runId}`,
          account_type: "CREATOR",
          status: "connected",
          hourly_ceiling: 100,
        },
      ])
      .select("id, workspace_id, provider_mode");
    assert.ifError(connErr);

    const liveConnA = conns.find((c) => c.workspace_id === wsA && c.provider_mode === "live").id;
    const sbxConnA = conns.find((c) => c.workspace_id === wsA && c.provider_mode === "sandbox").id;

    // Live automation rule insert must fail fail-closed with MODULE_LOCKED while ig_state = locked
    const { error: blockedLiveRuleErr } = await adminDb.from("automation_rules").insert({
      workspace_id: wsA,
      instagram_connection_id: liveConnA,
      name: "Blocked Live Rule",
      status: "ACTIVE",
      trigger_type: "COMMENT",
      post_scope: "ANY",
      conversa_match_mode: "KEYWORDS",
      keywords: ["guide"],
      private_message_template: "Blocked",
      response_config: { message: { text: "Blocked" } },
      created_by: userA,
    });
    assert.ok(blockedLiveRuleErr && blockedLiveRuleErr.message.includes("MODULE_LOCKED"));

    const { data: ruleRow, error: ruleErr } = await adminDb
      .from("automation_rules")
      .insert({
        workspace_id: wsA,
        instagram_connection_id: sbxConnA,
        name: "Concurrent P2 Rule",
        status: "ACTIVE",
        trigger_type: "COMMENT",
        post_scope: "ANY",
        conversa_match_mode: "KEYWORDS",
        keywords: ["guide"],
        private_message_template: "Guide link",
        response_config: { message: { text: "Guide link" } },
        created_by: userA,
      })
      .select("id")
      .single();
    assert.ifError(ruleErr);

    const { data: verRes, error: verErr } = await adminDb.rpc("instadm_create_rule_version", {
      p_rule_id: ruleRow.id,
      p_workspace_id: wsA,
      p_actor_user_id: userA,
    });
    assert.ifError(verErr);
    assert.equal(verRes?.ok, true);
    const ruleVersionId = verRes.version_id;

    const { data: contacts, error: contactErr } = await adminDb
      .from("instadm_contacts")
      .insert([
        { workspace_id: wsA, connection_id: sbxConnA, external_user_id: `ext-1-${runId}`, username: "ext1" },
        { workspace_id: wsA, connection_id: sbxConnA, external_user_id: `ext-2-${runId}`, username: "ext2" },
      ])
      .select("id, external_user_id");
    assert.ifError(contactErr);
    const contact1 = contacts.find((c) => c.external_user_id === `ext-1-${runId}`).id;
    const contact2 = contacts.find((c) => c.external_user_id === `ext-2-${runId}`).id;

    console.log("1. Verify creator RLS isolation across clients A & B via Data API...");
    const { data: aVisibleConns } = await clientA.from("instagram_connections").select("id, workspace_id");
    assert.equal(aVisibleConns.length, 3);
    assert.ok(aVisibleConns.every((r) => r.workspace_id === wsA));
    const { data: bVisibleRuleVersions } = await clientB.from("instadm_rule_versions").select("id");
    assert.equal(bVisibleRuleVersions.length, 0);

    console.log("2. Concurrent 12-session OAuth nonce race -> strictly 1 succeeds, 11 replay-rejected...");
    const nonceHash = crypto.createHash("sha256").update(`nonce-${runId}`).digest("hex");
    const { data: issued, error: issueErr } = await adminDb.rpc("instadm_issue_oauth_nonce", {
      p_nonce_hash: nonceHash,
      p_workspace_id: wsA,
      p_user_id: userA,
      p_channel_type: "instagram",
      p_login_product: "instagram_login",
      p_redirect_to: "/dashboard/automation/accounts",
      p_ttl_seconds: 600,
    });
    assert.ifError(issueErr);
    assert.equal(issued?.ok, true);

    const nonceRace = await Promise.all(
      Array.from({ length: 12 }, () =>
        makeAdminClient().rpc("instadm_consume_oauth_nonce", {
          p_nonce_hash: nonceHash,
          p_workspace_id: wsA,
          p_user_id: userA,
          p_channel_type: "instagram",
        }),
      ),
    );
    const nonceWins = nonceRace.filter((r) => r.data?.ok === true);
    const nonceReplays = nonceRace.filter((r) => r.data?.code === "NONCE_ALREADY_CONSUMED");
    assert.equal(nonceWins.length, 1, "Only 1 session may consume a single-use OAuth nonce");
    assert.equal(nonceReplays.length, 11);

    console.log("3. Concurrent 20-session webhook enqueue dedup + two-worker SKIP LOCKED race...");
    const enqueueRace = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        makeAdminClient().rpc("instadm_enqueue_inbound_event", {
          p_workspace_id: wsA,
          p_connection_id: sbxConnA,
          p_channel_type: "instagram",
          p_provider_mode: "sandbox",
          p_event_kind: i % 2 === 0 ? "comment" : "story_reply",
          p_external_account_id: `ig-live-a1-${runId}`,
          p_external_event_id: `ev-mod-${i % 8}-${runId}`,
          p_dedup_key: `dedup-${runId}-${i % 8}`,
          p_payload: { idx: i },
          p_signature_verified: false,
        }),
      ),
    );
    const createdEvents = enqueueRace.filter((r) => r.data?.duplicate === false);
    const dupEvents = enqueueRace.filter((r) => r.data?.duplicate === true);
    assert.equal(createdEvents.length, 8, "20 concurrent arrivals across 8 keys must insert strictly 8 events");
    assert.equal(dupEvents.length, 12);

    const [claimW1, claimW2] = await Promise.all([
      makeAdminClient().rpc("instadm_claim_inbound_jobs", {
        p_worker_id: `w1-${runId}`,
        p_batch_size: 4,
        p_lease_seconds: 5,
        p_hostname: "host-1",
      }),
      makeAdminClient().rpc("instadm_claim_inbound_jobs", {
        p_worker_id: `w2-${runId}`,
        p_batch_size: 4,
        p_lease_seconds: 60,
        p_hostname: "host-2",
      }),
    ]);
    assert.ifError(claimW1.error);
    assert.ifError(claimW2.error);
    const ids1 = new Set(claimW1.data.map((r) => r.id));
    const ids2 = new Set(claimW2.data.map((r) => r.id));
    assert.equal(ids1.size + ids2.size, 8);
    for (const id of ids1) {
      assert.ok(!ids2.has(id), `Overlapping claimed job ${id} across independent sessions`);
    }

    console.log("4. Real lease-expiry takeover & stale fence_token rejection across independent connections...");
    const victimJob = claimW1.data[0];
    await sleep(5300);
    const { data: stolenJobs, error: stealErr } = await makeAdminClient().rpc("instadm_claim_inbound_jobs", {
      p_worker_id: `w2-${runId}`,
      p_batch_size: 4,
      p_lease_seconds: 60,
      p_hostname: "host-2",
    });
    assert.ifError(stealErr);
    const reclaimed = stolenJobs.find((j) => j.id === victimJob.id);
    assert.ok(reclaimed, "Expired lease should be reclaimed by worker 2");
    assert.equal(Number(reclaimed.fence_token), Number(victimJob.fence_token) + 1);

    const { data: staleFinish } = await makeAdminClient().rpc("instadm_complete_inbound_job", {
      p_job_id: victimJob.id,
      p_worker_id: `w1-${runId}`,
      p_lease_token: victimJob.lease_token,
      p_fence_token: victimJob.fence_token,
      p_event_status: "processed",
    });
    assert.equal(staleFinish?.ok, false);
    assert.equal(staleFinish?.code, "LEASE_FENCE_LOST");

    for (const job of [...claimW2.data, ...stolenJobs]) {
      const { data: okRes, error: okErr } = await makeAdminClient().rpc("instadm_complete_inbound_job", {
        p_job_id: job.id,
        p_worker_id: `w2-${runId}`,
        p_lease_token: job.lease_token,
        p_fence_token: job.fence_token,
        p_event_status: "processed",
      });
      assert.ifError(okErr);
      assert.equal(okRes?.ok, true);
    }

    console.log("5. Concurrent 10-session once_per_contact race + 12-session hourly_ceiling=5 rate race...");
    const firstEvId = createdEvents[0].data.inbound_event_id;
    const onceRace = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        makeAdminClient().rpc("instadm_enqueue_outbound_delivery", {
          p_workspace_id: wsA,
          p_connection_id: sbxConnA,
          p_rule_id: ruleRow.id,
          p_rule_version_id: ruleVersionId,
          p_inbound_event_id: firstEvId,
          p_contact_id: contact1,
          p_contact_external_id: `ext-1-${runId}`,
          p_trigger_kind: "comment",
          p_external_event_id: `cmt-once-${i}-${runId}`,
          p_dedup_key: `out-once-${i}-${runId}`,
          p_once_per_contact: true,
        }),
      ),
    );
    const onceEnqueued = onceRace.filter((r) => r.data?.skipped === false);
    const onceSkipped = onceRace.filter((r) => r.data?.skipped === true && r.data?.reason === "ONCE_PER_CONTACT");
    assert.equal(onceEnqueued.length, 1, "Concurrent once_per_contact triggers must produce strictly 1 delivery job");
    assert.equal(onceSkipped.length, 9);

    const { data: liveGate } = await adminDb.rpc("instadm_acquire_account_rate_slot", {
      p_connection_id: liveConnA,
      p_delivery_id: onceEnqueued[0].data.delivery_id,
      p_max_per_hour: 750,
    });
    assert.equal(liveGate?.allowed, false);
    assert.equal(liveGate?.code, "AUTOMATION_DISABLED");

    const rateRace = await Promise.all(
      Array.from({ length: 12 }, () =>
        makeAdminClient().rpc("instadm_acquire_account_rate_slot", {
          p_connection_id: sbxConnA,
          p_delivery_id: onceEnqueued[0].data.delivery_id,
          p_max_per_hour: 750,
        }),
      ),
    );
    const allowedSlots = rateRace.filter((r) => r.data?.allowed === true);
    const throttledSlots = rateRace.filter((r) => r.data?.code === "HOURLY_RATE_LIMIT_REACHED");
    assert.equal(allowedSlots.length, 5);
    assert.equal(throttledSlots.length, 7);

    console.log("6. Verify uncertain delivery (outcome_unknown) protection against replay...");
    const { data: uncEnq, error: uncErr } = await adminDb.rpc("instadm_enqueue_outbound_delivery", {
      p_workspace_id: wsA,
      p_connection_id: sbxConnA,
      p_rule_id: ruleRow.id,
      p_rule_version_id: ruleVersionId,
      p_inbound_event_id: firstEvId,
      p_contact_id: contact2,
      p_contact_external_id: `ext-2-${runId}`,
      p_trigger_kind: "postback",
      p_external_event_id: `pb-unc-${runId}`,
      p_dedup_key: `out-unc-${runId}`,
      p_once_per_contact: true,
    });
    assert.ifError(uncErr);
    const { data: outJobs, error: outClaimErr } = await adminDb.rpc("instadm_claim_outbound_jobs", {
      p_worker_id: `w-out-${runId}`,
      p_batch_size: 10,
      p_lease_seconds: 60,
    });
    assert.ifError(outClaimErr);
    const uncJob = outJobs.find((j) => j.id === uncEnq?.job_id && j.delivery_id === uncEnq?.delivery_id);
    assert.ok(uncJob);

    const { data: uncFin } = await adminDb.rpc("instadm_finish_outbound_job", {
      p_job_id: uncJob.id,
      p_worker_id: `w-out-${runId}`,
      p_lease_token: uncJob.lease_token,
      p_fence_token: uncJob.fence_token,
      p_outcome: "outcome_unknown",
      p_error_code: "META_AMBIGUOUS_TIMEOUT",
      p_error_message: "Timeout after HTTP write",
    });
    assert.equal(uncFin?.queue_status, "outcome_unknown");
    assert.equal(uncFin?.delivery_status, "OUTCOME_UNKNOWN");

    const { data: replayRes } = await adminDb.rpc("instadm_replay_dead_letter_jobs", {
      p_queue: "outbound",
      p_job_ids: [uncJob.id],
      p_max_jobs: 10,
    });
    assert.equal(replayRes?.replayed, 0, "Normal dead-letter replay must exclude outcome_unknown");

    // Cleanly finish remaining ready job for contact 1
    const c1Job = outJobs.find((j) => j.delivery_id === onceEnqueued[0].data.delivery_id);
    if (c1Job) {
      await adminDb.rpc("instadm_finish_outbound_job", {
        p_job_id: c1Job.id,
        p_worker_id: `w-out-${runId}`,
        p_lease_token: c1Job.lease_token,
        p_fence_token: c1Job.fence_token,
        p_outcome: "sent",
        p_provider_message_id: `mid-sbx-${runId}`,
      });
    }

    console.log("ALL_INSTADM_PHASE2_DB_CONCURRENCY_CHECKS_PASSED");
  } finally {
    if (wsA) {
      await adminDb.from("instadm_inbound_events").delete().eq("workspace_id", wsA);
      await adminDb.from("workspaces").delete().eq("id", wsA);
    }
    if (wsB) {
      await adminDb.from("instadm_inbound_events").delete().eq("workspace_id", wsB);
      await adminDb.from("workspaces").delete().eq("id", wsB);
    }
    if (userA) await adminDb.auth.admin.deleteUser(userA).catch(() => {});
    if (userB) await adminDb.auth.admin.deleteUser(userB).catch(() => {});
  }
}

run().catch((err) => {
  console.error("INSTADM_PHASE2_DB_CHECK_FAILED:", err);
  process.exitCode = 1;
});
