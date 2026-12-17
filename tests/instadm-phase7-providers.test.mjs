import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  InstagramProvider,
  classifyGraphError,
} from "../lib/server/instadm/providers/instagram/core.ts";
import {
  dispatchOutboundViaProvider,
  evaluateSandboxSimulatedFault,
  mapProviderErrorToDispatchResult,
} from "../lib/server/instadm/providers/dispatch-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..");

function createTestEnvConfig() {
  return {
    nodeEnv: "test",
    instagramAppId: "ig_app_123",
    instagramAppSecret: "ig_secret_456",
    instagramRedirectUri: "https://biolio.site/api/instagram/callback",
    webhookVerifyToken: "verify_tok",
    graphApiVersion: "v24.0",
    tokenEncryptionKey: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    previousTokenEncryptionKeys: [],
    oauthStateSecret: "state_secret",
    sandboxFlagRequested: false,
    instadmModeRaw: "live",
    liveAutomationEnabled: true,
    hasInstagramAppConfig: true,
  };
}

function createLiveSession(overrides = {}) {
  return {
    connectionId: "conn-1",
    workspaceId: "ws-1",
    channelType: "instagram",
    providerMode: "live",
    loginProduct: "instagram_login",
    grantedScopes: [
      "instagram_business_basic",
      "instagram_business_manage_messages",
      "instagram_business_manage_comments",
    ],
    externalAccountId: "17841400000012345",
    username: "creator_studio",
    accessToken: "IGQW_REAL_ACCESS_TOKEN_SECRET",
    ...overrides,
  };
}

test("Stage 7.3 live adapter sends private_reply, direct_message & public_reply cleanly across IG/FB endpoints", async () => {
  const requests = [];
  const provider = new InstagramProvider({
    envConfig: createTestEnvConfig(),
    fetchImpl: async (url, init) => {
      const urlStr = typeof url === "string" ? url : url.toString();
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url: urlStr, method: init?.method || "GET", body });

      if (urlStr.endsWith("/replies")) {
        return new Response(JSON.stringify({ id: "pub_reply_901" }), { status: 200 });
      }
      return new Response(JSON.stringify({ message_id: "mid.msg_101" }), { status: 200 });
    },
  });

  const priv = await dispatchOutboundViaProvider(provider, createLiveSession(), {
    actionKind: "private_reply",
    targetId: "cmt_55",
    stepTag: "start",
    message: {
      text: "Hey @alice, tap below",
      buttons: [{ type: "postback", label: "Send Link", payload: "tok_v1" }],
    },
  });
  assert.equal(priv.ok, true);
  assert.equal(priv.outcome, "confirmed_acceptance");
  assert.equal(priv.providerMessageId, "mid.msg_101");
  assert.equal(priv.confirmationSemantics, "provider_accepted_not_read_receipt");
  assert.equal(priv.definitivelyUnsent, false);
  assert.ok(requests[0].url.startsWith("https://graph.instagram.com/v24.0/17841400000012345/messages"));
  assert.deepEqual(requests[0].body, {
    recipient: { comment_id: "cmt_55" },
    message: {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text: "Hey @alice, tap below",
          buttons: [{ type: "postback", title: "Send Link", payload: "tok_v1" }],
        },
      },
    },
  });

  const fbDm = await dispatchOutboundViaProvider(
    provider,
    createLiveSession({ loginProduct: "facebook_login" }),
    {
      actionKind: "direct_message",
      targetId: "igsid_777",
      message: {
        text: "Your guide is ready",
        buttons: [{ type: "web_url", label: "Open Guide", url: "https://biolio.site/r/abc12345" }],
      },
    }
  );
  assert.equal(fbDm.ok, true);
  assert.ok(requests[1].url.startsWith("https://graph.facebook.com/v24.0/17841400000012345/messages"));

  const pub = await dispatchOutboundViaProvider(provider, createLiveSession(), {
    actionKind: "public_reply",
    targetId: "cmt_55",
    publicReplyText: "Sent to your DMs!",
  });
  assert.equal(pub.ok, true);
  assert.equal(pub.providerMessageId, "pub_reply_901");
  assert.ok(requests[2].url.endsWith("/cmt_55/replies"));
});

test("Stage 7.3 live adapter isolates POST timeout/504/empty-200 as outcome_unknown while classifying pre-connect and Meta codes accurately", async () => {
  // 1. Timeout / AbortError on POST -> outcome_unknown (definitivelyUnsent = false)
  const timeoutProvider = new InstagramProvider({
    envConfig: createTestEnvConfig(),
    fetchImpl: async () => {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "AbortError";
      throw err;
    },
  });
  const timeoutRes = await dispatchOutboundViaProvider(timeoutProvider, createLiveSession(), {
    actionKind: "direct_message",
    targetId: "igsid_1",
    message: { text: "Hello" },
  });
  assert.equal(timeoutRes.outcome, "outcome_unknown");
  assert.equal(timeoutRes.definitivelyUnsent, false);

  // 2. HTTP 504 on POST -> outcome_unknown (never blindly retryable!)
  const gatewayProvider = new InstagramProvider({
    envConfig: createTestEnvConfig(),
    fetchImpl: async () => new Response("Gateway Timeout", { status: 504 }),
  });
  const gwRes = await dispatchOutboundViaProvider(gatewayProvider, createLiveSession(), {
    actionKind: "private_reply",
    targetId: "cmt_2",
    message: { text: "Hello" },
  });
  assert.equal(gwRes.outcome, "outcome_unknown");
  assert.equal(gwRes.definitivelyUnsent, false);
  assert.equal(gwRes.httpStatus, 504);

  // 3. HTTP 200 missing message_id -> outcome_unknown
  const empty200Provider = new InstagramProvider({
    envConfig: createTestEnvConfig(),
    fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
  });
  const emptyRes = await dispatchOutboundViaProvider(empty200Provider, createLiveSession(), {
    actionKind: "private_reply",
    targetId: "cmt_3",
    message: { text: "Hello" },
  });
  assert.equal(emptyRes.outcome, "outcome_unknown");
  assert.equal(emptyRes.definitivelyUnsent, false);

  // 4. Explicit pre-connect ECONNREFUSED -> definitively unsent retryable_rejection
  const preconnectProvider = new InstagramProvider({
    envConfig: createTestEnvConfig(),
    fetchImpl: async () => {
      const err = new Error("connect ECONNREFUSED 127.0.0.1:443");
      err.code = "ECONNREFUSED";
      throw err;
    },
  });
  const preRes = await dispatchOutboundViaProvider(preconnectProvider, createLiveSession(), {
    actionKind: "direct_message",
    targetId: "igsid_4",
    message: { text: "Hello" },
  });
  assert.equal(preRes.outcome, "retryable_rejection");
  assert.equal(preRes.definitivelyUnsent, true);

  // 5. Matrix of Meta Graph error classifications + token secret redaction
  const scenarios = [
    [
      {
        status: 429,
        code: 613,
        message: "Calls exceeded with access_token=SECRET_XYZ",
        retryAfterHeader: "45",
        isPostMutation: true,
      },
      "rate_limited",
      true,
    ],
    [
      { status: 401, code: 190, message: "Invalid OAuth access token", isPostMutation: true },
      "auth_failure",
      true,
    ],
    [
      { status: 403, code: 200, message: "Missing permission", isPostMutation: true },
      "permission_failure",
      true,
    ],
    [
      {
        status: 400,
        code: 10,
        subcode: 2534022,
        message: "This message is sent outside of allowed window.",
        isPostMutation: true,
      },
      "window_closed",
      true,
    ],
    [
      {
        status: 400,
        code: 10,
        subcode: 2534014,
        message: "Private reply limit reached",
        isPostMutation: true,
      },
      "invalid_recipient_or_media",
      true,
    ],
    [
      {
        status: 400,
        code: 100,
        message: "(#100) No matching user found",
        isPostMutation: true,
      },
      "invalid_recipient_or_media",
      true,
    ],
    [
      { status: 503, code: 2, message: "Service temporarily unavailable", isPostMutation: true },
      "retryable_rejection",
      true,
    ],
  ];

  for (const [raw, expectedOutcome, expectedUnsent] of scenarios) {
    const mapped = mapProviderErrorToDispatchResult(classifyGraphError(raw), "live");
    assert.equal(mapped.outcome, expectedOutcome);
    assert.equal(mapped.definitivelyUnsent, expectedUnsent);
    assert.equal(mapped.sanitizedSummary.includes("SECRET_XYZ"), false);
  }
});

test("Stage 7.3 preflight blocks unsupported actions/scopes without touching external HTTP and contact lookup fails open cleanly", async () => {
  let fetchCalled = 0;
  const provider = new InstagramProvider({
    envConfig: createTestEnvConfig(),
    fetchImpl: async () => {
      fetchCalled += 1;
      return new Response(JSON.stringify({ error: { code: 2, message: "Temporary fail" } }), {
        status: 503,
      });
    },
  });

  // Live broadcast comment rejects public reply before HTTP call
  const liveCommentPub = await dispatchOutboundViaProvider(provider, createLiveSession(), {
    actionKind: "public_reply",
    targetId: "cmt_live_1",
    publicReplyText: "Thanks!",
    isLiveComment: true,
  });
  assert.equal(liveCommentPub.outcome, "unsupported_action");
  assert.equal(liveCommentPub.definitivelyUnsent, true);
  assert.equal(fetchCalled, 0);

  // Disabled linkButtons rejects web_url button before HTTP call
  const noLinkBtn = await dispatchOutboundViaProvider(
    provider,
    createLiveSession({ capabilities: { linkButtons: false } }),
    {
      actionKind: "direct_message",
      targetId: "igsid_1",
      message: {
        text: "Link",
        buttons: [{ type: "web_url", label: "Open", url: "https://biolio.site/r/abc" }],
      },
    }
  );
  assert.equal(noLinkBtn.outcome, "unsupported_action");
  assert.equal(noLinkBtn.errorCode, "CAPABILITY_LINK_BUTTONS_UNSUPPORTED");
  assert.equal(fetchCalled, 0);

  // Missing comments scope fails closed before HTTP call
  const noScope = await dispatchOutboundViaProvider(
    provider,
    createLiveSession({ grantedScopes: ["instagram_business_basic", "instagram_business_manage_messages"] }),
    {
      actionKind: "public_reply",
      targetId: "cmt_1",
      publicReplyText: "Sent!",
    }
  );
  assert.equal(noScope.outcome, "permission_failure");
  assert.equal(fetchCalled, 0);

  // Non-auth contact profile lookup failure fails open (username/followsBusiness = null)
  const contact = await provider.getContactProfile(createLiveSession(), "igsid_no_consent");
  assert.equal(contact.username, null);
  assert.equal(contact.followsBusiness, null);
  assert.equal(fetchCalled, 1);
});

test("Stage 7.3 sandbox fault simulation is isolated to sandbox mode and adapter enforces RPC checks + single private reply", () => {
  assert.equal(evaluateSandboxSimulatedFault("live", ["sbx_fail_unknown"]), null);
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_unknown"])?.kind, "outcome_unknown");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_ratelimit"])?.kind, "rate_limit");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_transient"])?.kind, "transient");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_auth"])?.kind, "auth");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_permission"])?.kind, "permission");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_comment_hidden"])?.kind, "comment_ineligible");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["sbx_fail_private_used"])?.kind, "private_reply_used");
  assert.equal(evaluateSandboxSimulatedFault("sandbox", ["user_windowclosed"])?.kind, "window_closed");

  const sandboxSrc = fs.readFileSync(
    path.join(WEB_ROOT, "lib/server/instadm/providers/sandbox/sandbox-instagram.provider.ts"),
    "utf8"
  );
  assert.match(sandboxSrc, /if \(writeErr\)/);
  assert.match(sandboxSrc, /PRIVATE_REPLY_ALREADY_SENT/);
  assert.match(sandboxSrc, /evaluateSandboxSimulatedFault\("sandbox"/);
});
