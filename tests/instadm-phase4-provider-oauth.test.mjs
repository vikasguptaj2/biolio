import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  getInstadmProviderEnv,
  normalizeGraphApiVersion,
  parseValidatedRedirectUri,
} from "../lib/server/config/env-core.ts";
import {
  decryptInstagramCredentials,
  encryptCredentialEnvelope,
  encryptInstagramCredentials,
  generateOAuthNonce,
  hashOAuthNonce,
  needsCredentialReencryption,
  redactSensitiveText,
  signInstagramOAuthState,
  verifyInstagramOAuthState,
} from "../lib/server/instadm/security/credentials.ts";
import {
  classifyCredentialsProbeResponse,
  classifyGraphError,
  extractShortLivedToken,
  InstagramGraphClient,
  InstagramProvider,
  normalizeAccountType,
  ProviderError,
  toPlatformInstagramMessage,
} from "../lib/server/instadm/providers/instagram/core.ts";
import {
  generateDeletionConfirmationCode,
  parseMetaSignedRequest,
} from "../lib/server/instadm/providers/instagram/signed-request.ts";
import {
  buildDeterministicSandboxMedia,
  buildSandboxCommentWebhookPayload,
  buildSandboxMessageWebhookPayload,
  buildSandboxPostbackWebhookPayload,
  isSandboxFollower,
} from "../lib/server/instadm/providers/sandbox/sandbox-events.ts";
import { parseInstagramWebhookPayload } from "../lib/server/instagram/conversa-core.ts";

const KEY_V1 = "phase4_test_encryption_key_alpha_1234567890";
const KEY_V2 = "phase4_test_encryption_key_bravo_0987654321";
const STATE_SECRET = "phase4_test_oauth_state_secret_1234567890";

test("Phase 4 Env Config: prioritizes INSTAGRAM_APP_* over META_APP_* and blocks production sandbox", () => {
  const env = getInstadmProviderEnv({
    NODE_ENV: "development",
    INSTAGRAM_APP_ID: "ig-app-id-1",
    INSTAGRAM_APP_SECRET: "ig-app-secret-1",
    META_APP_ID: "fb-app-id-fallback",
    META_APP_SECRET: "fb-app-secret-fallback",
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "verify-tok-123",
    META_GRAPH_API_VERSION: "v24.0",
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_V1,
    INSTAGRAM_OAUTH_STATE_SECRET: STATE_SECRET,
    INSTAGRAM_SANDBOX: "true",
  });

  assert.equal(env.instagramAppId, "ig-app-id-1");
  assert.equal(env.instagramAppSecret, "ig-app-secret-1");
  assert.equal(env.webhookVerifyToken, "verify-tok-123");
  assert.equal(env.graphApiVersion, "v24.0");
  assert.equal(env.sandboxFlagRequested, true);
  assert.equal(env.hasInstagramAppConfig, true);

  assert.throws(
    () =>
      getInstadmProviderEnv({
        NODE_ENV: "production",
        INSTAGRAM_SANDBOX: "true",
      }),
    /CONFIGURATION_ERROR/
  );

  assert.throws(() => normalizeGraphApiVersion("invalid"), /META_GRAPH_API_VERSION/);
  assert.throws(
    () => parseValidatedRedirectUri("http://biolio.site/cb", "production"),
    /HTTPS/
  );
  assert.equal(
    parseValidatedRedirectUri("http://127.0.0.1:3000/api/instagram/callback", "development"),
    "http://127.0.0.1:3000/api/instagram/callback"
  );
});

test("Phase 4 Crypto: AEAD key rotation, tamper detection, legacy migration, and no admin fallback", () => {
  // Refuses ADMIN_SESSION_SECRET / SUPABASE_SERVICE_ROLE_KEY when dedicated keys are absent
  assert.throws(
    () =>
      encryptInstagramCredentials(
        { accessToken: "secret-tok" },
        {
          ADMIN_SESSION_SECRET: "a".repeat(64),
          SUPABASE_SERVICE_ROLE_KEY: "b".repeat(64),
        }
      ),
    /INSTAGRAM_TOKEN_ENCRYPTION_KEY/
  );

  const encryptedV1 = encryptInstagramCredentials(
    {
      accessToken: "IGQVJ_long_lived_token_1",
      grantedScopes: ["instagram_business_basic"],
    },
    { INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_V1 }
  );
  assert.match(encryptedV1.ciphertext, /^v1\.[0-9a-f]{8}\./);

  // Decrypt using rotated primary KEY_V2 + previous KEY_V1 -> needsReencryption=true
  const rotatedEnv = {
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_V2,
    INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS: KEY_V1,
  };
  assert.equal(needsCredentialReencryption(encryptedV1.ciphertext, rotatedEnv), true);

  const unwrappedOld = decryptInstagramCredentials(
    { credentialsCiphertext: encryptedV1.ciphertext },
    rotatedEnv
  );
  assert.equal(unwrappedOld.payload.accessToken, "IGQVJ_long_lived_token_1");
  assert.equal(unwrappedOld.needsReencryption, true);
  assert.equal(unwrappedOld.wasLegacyFormat, false);

  // Re-encrypt under KEY_V2 -> needsReencryption=false
  const encryptedV2 = encryptInstagramCredentials(unwrappedOld.payload, rotatedEnv);
  assert.equal(needsCredentialReencryption(encryptedV2.ciphertext, rotatedEnv), false);

  // Tamper resistance
  const corrupted = encryptedV2.ciphertext.slice(0, -4) + "AAAA";
  assert.throws(() =>
    decryptInstagramCredentials({ credentialsCiphertext: corrupted }, rotatedEnv)
  );

  // Legacy enc$v1$ base64 compatibility (both raw UTF-8 and base64-encoded DB return)
  const legacyCipher = crypto.randomBytes(0);
  void legacyCipher;
  // Build deterministic legacy envelope compatible with decryptInstagramCredentials
  const keyBuf = crypto.createHash("sha256").update(KEY_V1, "utf8").digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBuf, iv);
  const ct = Buffer.concat([cipher.update("legacy-tok", "utf8"), cipher.final()]);
  const legacyString = `enc$v1$${iv.toString("hex")}$${cipher.getAuthTag().toString("hex")}$${ct.toString("hex")}`;
  const legacyBase64 = Buffer.from(legacyString, "utf8").toString("base64");

  const decLegacy = decryptInstagramCredentials(
    { legacyEncryptedBase64: legacyBase64 },
    { TOKEN_ENCRYPTION_SECRET: KEY_V1 }
  );
  assert.equal(decLegacy.payload.accessToken, "legacy-tok");
  assert.equal(decLegacy.wasLegacyFormat, true);
  assert.equal(decLegacy.needsReencryption, true);
});

test("Phase 4 OAuth State & Nonce: HKDF HMAC signing, expiry, tampering & SHA-256 nonce", () => {
  const { rawNonce, nonceHash } = generateOAuthNonce();
  assert.equal(nonceHash.length, 64);
  assert.equal(hashOAuthNonce(rawNonce), nonceHash);

  const env = { INSTAGRAM_OAUTH_STATE_SECRET: STATE_SECRET };
  const token = signInstagramOAuthState(
    {
      workspaceId: "ws-1",
      userId: "user-1",
      nonce: rawNonce,
      loginProduct: "instagram_login",
      targetConnectionId: "conn-1",
      redirectTo: "/dashboard/automation/accounts",
    },
    env
  );

  const verified = verifyInstagramOAuthState(token, env);
  assert.equal(verified?.workspaceId, "ws-1");
  assert.equal(verified?.userId, "user-1");
  assert.equal(verified?.nonce, rawNonce);
  assert.equal(verified?.targetConnectionId, "conn-1");

  // Forged state or wrong secret rejected
  const tampered = token.slice(0, -3) + "xyz";
  assert.equal(verifyInstagramOAuthState(tampered, env), null);
  assert.equal(
    verifyInstagramOAuthState(token, {
      INSTAGRAM_OAUTH_STATE_SECRET: "different_secret_with_at_least_32_characters",
    }),
    null
  );

  assert.equal(
    redactSensitiveText("Error GET https://graph.instagram.com/me?access_token=SUPER_SECRET&foo=bar"),
    "Error GET https://graph.instagram.com/me?access_token=[REDACTED]&foo=bar"
  );
  assert.equal(typeof encryptCredentialEnvelope, "function");
});

test("Phase 4 Error Taxonomy: maps Meta Graph codes, rate limits, 24h window, and POST timeout outcome_unknown", () => {
  const authErr = classifyGraphError({ code: 190, subcode: 463, status: 401, message: "Expired" });
  assert.equal(authErr.kind, "auth");
  assert.equal(authErr.retryable, false);

  const winErr = classifyGraphError({ code: 10, subcode: 2534022, status: 400, message: "Outside window" });
  assert.equal(winErr.kind, "window_closed");
  assert.equal(winErr.retryable, false);

  const privUsed = classifyGraphError({ code: 10, subcode: 2534014, message: "Private reply sent" });
  assert.equal(privUsed.kind, "private_reply_used");

  const rateErr = classifyGraphError({ code: 613, status: 429, retryAfterHeader: "120", message: "Too many" });
  assert.equal(rateErr.kind, "rate_limit");
  assert.equal(rateErr.retryable, true);
  assert.equal(rateErr.retryAfterSeconds, 120);

  const permErr = classifyGraphError({ code: 200, status: 403, message: "Insufficient developer role" });
  assert.equal(permErr.kind, "permission");

  const transientGet = classifyGraphError({ isTimeoutOrNetwork: true, isPostMutation: false, message: "ETIMEDOUT" });
  assert.equal(transientGet.kind, "transient");
  assert.equal(transientGet.retryable, true);
  assert.equal(transientGet.outcomeUnknown, false);

  const postTimeout = classifyGraphError({ isTimeoutOrNetwork: true, isPostMutation: true, message: "Socket hang up" });
  assert.equal(postTimeout.kind, "outcome_unknown");
  assert.equal(postTimeout.outcomeUnknown, true);
  assert.equal(postTimeout.retryable, false);
});

test("Phase 4 Signed Request: verifies Meta deauthorize/data-deletion HMAC-SHA256 signatures", () => {
  const appSecret = "ig_app_secret_for_signed_req";
  const payloadB64 = Buffer.from(
    JSON.stringify({ user_id: "178414001", algorithm: "HMAC-SHA256", issued_at: 1700000000 }),
    "utf8"
  ).toString("base64url");
  const sigB64 = crypto
    .createHmac("sha256", appSecret)
    .update(payloadB64, "utf8")
    .digest("base64url");
  const signedReq = `${sigB64}.${payloadB64}`;

  const parsed = parseMetaSignedRequest(signedReq, appSecret);
  assert.equal(parsed?.user_id, "178414001");

  assert.equal(parseMetaSignedRequest(signedReq, "wrong-secret"), null);
  assert.equal(parseMetaSignedRequest(`${sigB64}.${payloadB64}x`, appSecret), null);
  assert.match(generateDeletionConfirmationCode(), /^biolio_del_[0-9a-f]{20}$/);
});

test("Phase 4 InstagramProvider: OAuth flow, PERSONAL rejection, webhook subscribe/HMAC, refresh & credentials probe", async () => {
  const envConfig = getInstadmProviderEnv({
    NODE_ENV: "test",
    INSTAGRAM_APP_ID: "9988776655",
    INSTAGRAM_APP_SECRET: "ig_secret_abc",
    INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "wh_verify_123456",
    META_GRAPH_API_VERSION: "v24.0",
    INSTAGRAM_TOKEN_ENCRYPTION_KEY: KEY_V1,
    INSTAGRAM_OAUTH_STATE_SECRET: STATE_SECRET,
  });

  const calls = [];
  let mockProfileAccountType = "BUSINESS";

  const mockFetch = async (url, init) => {
    const urlStr = String(url);
    calls.push({ url: urlStr, method: init?.method || "GET", body: init?.body });

    if (urlStr.includes("/oauth/access_token")) {
      const params = new URLSearchParams(String(init?.body || ""));
      if (params.get("code") === "biolio-credentials-probe") {
        return new Response(
          JSON.stringify({ error: { code: 100, message: "Invalid verification code format." } }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          data: [
            {
              access_token: "short_tok_1",
              user_id: "178414999",
              permissions: [
                "instagram_business_basic",
                "instagram_business_manage_messages",
                "instagram_business_manage_comments",
              ],
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (urlStr.includes("/access_token") && urlStr.includes("ig_exchange_token")) {
      return new Response(
        JSON.stringify({ access_token: "long_tok_60d", token_type: "bearer", expires_in: 5184000 }),
        { status: 200 }
      );
    }

    if (urlStr.includes("/refresh_access_token")) {
      return new Response(
        JSON.stringify({ access_token: "refreshed_tok_60d", expires_in: 5184000 }),
        { status: 200 }
      );
    }

    if (urlStr.includes("/v24.0/me")) {
      return new Response(
        JSON.stringify({
          user_id: "178414999",
          username: "creator_pro",
          name: "Creator Pro",
          account_type: mockProfileAccountType,
          profile_picture_url: "https://cdn.example.com/pfp.jpg",
        }),
        { status: 200 }
      );
    }

    if (urlStr.includes("/subscribed_apps")) {
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    }

    if (urlStr.includes("/conversations")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "conv-1",
              updated_time: "2026-12-16T10:00:00Z",
              participants: {
                data: [
                  { id: "178414999", username: "creator_pro" },
                  { id: "fan-1", username: "fan_user" },
                ],
              },
              messages: { data: [{ message: "Hi there!" }] },
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (urlStr.includes("/conv-1")) {
      return new Response(
        JSON.stringify({
          messages: {
            data: [
              { id: "m2", message: "Latest reply", created_time: "2026-12-16T10:02:00Z", from: { id: "178414999" } },
              { id: "m1", message: "First msg", created_time: "2026-12-16T10:01:00Z", from: { id: "fan-1" } },
            ],
          },
        }),
        { status: 200 }
      );
    }

    return new Response(JSON.stringify({ message_id: "mid_sent_1", id: "id_sent_1" }), { status: 200 });
  };

  const provider = new InstagramProvider({ envConfig, fetchImpl: mockFetch });
  const authUrl = provider.getAuthorizationUrl({
    state: "st_1",
    redirectUri: "https://biolio.site/api/instagram/callback",
  });
  const parsedAuth = new URL(authUrl);
  assert.equal(parsedAuth.origin + parsedAuth.pathname, "https://www.instagram.com/oauth/authorize");
  assert.equal(parsedAuth.searchParams.get("client_id"), "9988776655");
  assert.equal(parsedAuth.searchParams.get("enable_fb_login"), "0");
  assert.equal(parsedAuth.searchParams.get("force_authentication"), "1");

  const connected = await provider.completeAuthorization({
    code: "auth_code_xyz",
    redirectUri: "https://biolio.site/api/instagram/callback",
  });
  assert.equal(connected.externalId, "178414999");
  assert.equal(connected.username, "creator_pro");
  assert.equal(connected.accountType, "BUSINESS");
  assert.equal(connected.credentials.accessToken, "long_tok_60d");
  assert.equal(connected.loginProduct, "instagram_login");

  // Reject PERSONAL accounts explicitly
  mockProfileAccountType = "PERSONAL";
  await assert.rejects(
    () =>
      provider.completeAuthorization({
        code: "auth_code_personal",
        redirectUri: "https://biolio.site/api/instagram/callback",
      }),
    (err) => err instanceof ProviderError && err.kind === "unsupported_account"
  );
  mockProfileAccountType = "BUSINESS";

  // Token refresh
  const refreshed = await provider.refreshCredentials(connected.credentials);
  assert.equal(refreshed.credentials.accessToken, "refreshed_tok_60d");
  assert.ok(refreshed.expiresAt instanceof Date);

  // Credentials probe, subscribe, webhook signature, conversations
  assert.equal(await provider.checkAppCredentials(), "valid");
  assert.equal(classifyCredentialsProbeResponse(400, { error: { message: "Invalid client_secret" } }), "invalid");

  const session = {
    connectionId: "c1",
    workspaceId: "w1",
    channelType: "instagram",
    providerMode: "live",
    externalAccountId: "178414999",
    username: "creator_pro",
    accessToken: "long_tok_60d",
  };
  const sub = await provider.subscribeWebhooks(session);
  assert.equal(sub.subscribed, true);

  assert.equal(
    provider.verifyWebhookSubscription({
      mode: "subscribe",
      verifyToken: "wh_verify_123456",
      challenge: "12345_abc",
    }),
    "12345_abc"
  );
  assert.equal(
    provider.verifyWebhookSubscription({
      mode: "subscribe",
      verifyToken: "wrong_tok",
      challenge: "12345_abc",
    }),
    null
  );

  const sampleBody = '{"object":"instagram"}';
  const validSig =
    "sha256=" +
    crypto.createHmac("sha256", "ig_secret_abc").update(sampleBody, "utf8").digest("hex");
  assert.equal(provider.verifyWebhookSignature(sampleBody, validSig), true);
  assert.equal(provider.verifyWebhookSignature(sampleBody, "sha256=deadbeef"), false);

  const convs = await provider.listConversations(session);
  assert.equal(convs.length, 1);
  assert.equal(convs[0].participant.username, "fan_user");

  const msgs = await provider.listMessages(session, "conv-1");
  assert.equal(msgs[0].id, "m1");
  assert.equal(msgs[1].id, "m2");
  assert.equal(msgs[1].fromSelf, true);

  // Verify button truncation & private helpers
  assert.equal(normalizeAccountType("MEDIA_CREATOR"), "CREATOR");
  const btnMsg = toPlatformInstagramMessage({
    text: "Hello!",
    buttons: [
      { type: "web_url", label: "A".repeat(30), url: "https://biolio.site" },
      { type: "postback", label: "Tap", payload: "p1" },
    ],
  });
  const payload = btnMsg.attachment.payload;
  assert.equal(payload.buttons[0].title.length, 20);
  assert.deepEqual(extractShortLivedToken({ access_token: "t", user_id: 123 }), {
    accessToken: "t",
    userId: "123",
    permissions: [],
  });

  // POST timeout throws outcome_unknown
  const timeoutClient = new InstagramGraphClient({
    fetchImpl: async () => {
      throw new Error("AbortError");
    },
  });
  await assert.rejects(
    () => timeoutClient.request("me/messages", { method: "POST", jsonBody: { text: "hi" } }),
    (err) => err instanceof ProviderError && err.kind === "outcome_unknown" && err.outcomeUnknown === true
  );
  assert.ok(calls.length >= 6);
});

test("Phase 4 Sandbox Builders: offline media thumbnails and webhook payloads parse through Conversa parser", () => {
  const media = buildDeterministicSandboxMedia("11111111-2222-3333-4444-555555555555", "demo_creator", 6);
  assert.equal(media.length, 6);
  assert.match(media[0].thumbnailUrl || "", /^data:image\/svg\+xml/);

  assert.equal(isSandboxFollower("alex_fan"), true);
  assert.equal(isSandboxFollower("alex_nofollow_user"), false);

  const cmt = buildSandboxCommentWebhookPayload({
    accountExternalId: "sbx_ig_1",
    username: "@Alice.Dev",
    text: "Send LINK please!",
    mediaId: media[0].id,
  });
  const parsedComment = parseInstagramWebhookPayload(cmt.payload);
  assert.equal(parsedComment.length, 1);
  assert.equal(parsedComment[0].kind, "comment");
  assert.equal(parsedComment[0].author.username, "alice.dev");

  const msg = buildSandboxMessageWebhookPayload({
    accountExternalId: "sbx_ig_1",
    username: "bob",
    text: "Saw your story!",
    isStoryReply: true,
  });
  const parsedMsg = parseInstagramWebhookPayload(msg.payload);
  assert.equal(parsedMsg[0].kind, "message");
  assert.equal(parsedMsg[0].isStoryReply, true);

  const pb = buildSandboxPostbackWebhookPayload({
    accountExternalId: "sbx_ig_1",
    senderExternalId: "sbx_user_1",
    payload: "cv1.demo",
  });
  const parsedPb = parseInstagramWebhookPayload(pb);
  assert.equal(parsedPb[0].kind, "postback");
});

test("Phase 4 Architecture & Security Contract: all routes, offline sandbox, and zero secret leaks", () => {
  const root = process.cwd();
  const requiredPaths = [
    "app/api/instagram/connect/route.ts",
    "app/api/instagram/callback/route.ts",
    "app/api/instagram/disconnect/route.ts",
    "app/api/instagram/accounts/route.ts",
    "app/api/instagram/accounts/[id]/route.ts",
    "app/api/instagram/accounts/[id]/reconnect/route.ts",
    "app/api/instagram/accounts/[id]/refresh/route.ts",
    "app/api/instagram/accounts/[id]/subscribe/route.ts",
    "app/api/instagram/accounts/[id]/diagnostics/route.ts",
    "app/api/instagram/accounts/[id]/media/route.ts",
    "app/api/instagram/accounts/[id]/conversations/route.ts",
    "app/api/instagram/accounts/[id]/conversations/[conversationId]/messages/route.ts",
    "app/api/instadm/sandbox/accounts/route.ts",
    "app/api/instadm/sandbox/accounts/[id]/simulate/route.ts",
    "app/api/instadm/sandbox/accounts/[id]/messages/route.ts",
    "app/api/webhooks/instagram/route.ts",
    "app/api/webhooks/instagram/deauthorize/route.ts",
    "app/api/webhooks/instagram/data-deletion/route.ts",
    "app/dashboard/automation/accounts/page.tsx",
    "app/privacy/data-deletion/page.tsx",
    "components/instadm/accounts-client.tsx",
  ];

  for (const rel of requiredPaths) {
    assert.ok(fs.existsSync(path.join(root, rel)), `Missing Phase 4 artifact: ${rel}`);
  }

  const credentialsSrc = fs.readFileSync(
    path.join(root, "lib/server/instadm/security/credentials.ts"),
    "utf8"
  );
  assert.doesNotMatch(
    credentialsSrc,
    /(?:envMap|process\.env)\.(?:ADMIN_SESSION_SECRET|SUPABASE_SERVICE_ROLE_KEY)\b/
  );

  const sandboxProviderSrc = fs.readFileSync(
    path.join(root, "lib/server/instadm/providers/sandbox/sandbox-instagram.provider.ts"),
    "utf8"
  );
  assert.doesNotMatch(sandboxProviderSrc, /\bfetch\s*\(/);
  assert.doesNotMatch(
    sandboxProviderSrc,
    /(?:import|from|require)\s*(?:\(\s*)?["'](?:bullmq|ioredis|redis)/i
  );

  const clientUiSrc = fs.readFileSync(
    path.join(root, "components/instadm/accounts-client.tsx"),
    "utf8"
  );
  assert.doesNotMatch(clientUiSrc, /SUPABASE_SERVICE_ROLE_KEY|TOKEN_ENCRYPTION_KEY/);
});
