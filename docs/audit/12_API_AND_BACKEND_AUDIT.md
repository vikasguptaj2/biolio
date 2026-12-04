# 12 — API & Backend Architecture Audit (§14)

Discovered and audited all **41 API route handlers** (`app/api/**/route.ts`) plus **1 tracked redirect handler** (`app/r/[token]/route.ts`) and **3 auth handlers** (`app/auth/*`).

## 1. Complete API Endpoint Inventory & Security Matrix

| Endpoint & Source | Methods | Auth & Permissions | Validation & Guards | Rate Limit / Idempotency | Findings & Test Status (`:3100`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/api/health` | `GET` | Public | None | `no-store` | **Tested (`200 OK`)** — `{"status":"ok","service":"biolio-web"}`. |
| `/api/ready` | `GET` | Public | `createPublicClient().from("bio_templates").limit(1)` | `no-store` | **Tested (`200 ready`, `2155ms`)**. Checks DB reachability. |
| `/api/bio/studio` | `GET/PATCH/POST` | `requireWorkspaceAccess(editor, bio)` | `verifySameOrigin`, `readBoundedText`, UUID + URL + Tiptap checks | Optimistic `expectedDraftVersion` | **Blocked by auth**; `normalizeLinkUrl` accepts `http:` (`P2-05`). |
| `/api/bio/studio/publication` | `POST` | `requireWorkspaceAccess(editor, bio)` | `verifySameOrigin`, `readBoundedText(1KB)`, UUIDv4 `requestId`, `expectedDraftVersion` | Idempotent `requestId`, live readback verification | **Blocked by auth**. Uses `publicSiteOrigin(request.nextUrl.origin)` (`P0-02`). |
| `/api/bio/handle/check` | `POST` | Public | `readText <= 2KB`, `HANDLE_REGEX` (`3-30`) | `no-store` | Regex `3-30` mismatches `/` & `public.ts` `2-30` (`P2-05`). |
| `/api/bio/contact` | `POST` | Public | `verifySameOrigin`, `readBoundedText(12KB)`, honeypot, email regex, `minLen 5`, `VISITOR_HASH_SALT` | DB `submit_bio_inquiry` `15m` IP HMAC rate limit + `request_id` idempotency | **Blocked (requires write / no live bios)**. |
| `/api/bio/inquiries` | `GET/PATCH` | `requireWorkspaceAccess(editor, bio)` | Same-origin, workspace scoped | None | **Blocked by auth**. |
| `/api/media/library` | `GET` | `requireWorkspaceAccess(editor, bio)` | Cursor offset / `assetId` UUID | `no-store` | **Blocked by auth**. |
| `/api/media/cloudinary/sign` | `POST` | `requireWorkspaceAccess(editor, bio)` | `verifySameOrigin`, `ALLOWED_PURPOSES`, rejects video (`422 VIDEO_LINK_REQUIRED`) | `reserve_media_upload` hourly RPC quota (`429`) | **Blocked by auth/write**. |
| `/api/media/cloudinary/finalize` | `POST` | `requireWorkspaceAccess(editor, bio)` | Verifies `ticket`, Admin API resource fetch (`8s` timeout), workspace folder match, MIME/dimensions | Idempotent check by asset UUID | **Blocked by auth/write**. |
| `/api/media/assets/[id]` | `GET` | Public if live-referenced, else creator `editor` session | UUID check, format allowlist | `private, no-store` (`P1-08`) | **Tested unauth nonexistent -> `404`**. Bypasses CDN caching; skips explicit `moderation_state` select (`P1-08`). |
| `/api/billing/status`, `/invoices` | `GET` | `requireWorkspaceAccess` | Workspace scoped | None | **Blocked by auth**. |
| `/api/billing/coupon-preview` | `POST` | `requireWorkspaceAccess` | `verifySameOrigin`, HMAC pepper | None | Overloaded coupon RPC risk (`P0-03`). |
| `/api/billing/checkout` | `POST` | `requireWorkspaceAccess(admin, bio)` | `verifySameOrigin`, `8KB` cap, **`CREATOR_PILOT.salesPaused` -> `409`**, plan lookup | `idempotency-key` + single pending checkout constraint | Paused; overloaded `reserve_coupon_for_checkout` (`P0-03`). |
| `/api/billing/cancel` | `POST` | `requireWorkspaceAccess(admin, bio)` | `verifySameOrigin`, `cancel_bio_prepaid_period` | Idempotent | `021` writes creator cancellation to `admin_audit_logs` (`P2-06`). |
| `/api/account/export` | `POST` | `requireWorkspaceAccess(owner)` | `verifySameOrigin`, JSON export | None (`GET` returns `405` live) | **`P0-05` Broken:** queries nonexistent `workspace_subscriptions`. |
| `/api/account/delete` | `POST` | `requireWorkspaceAccess(owner)` | `verifySameOrigin`, exact `confirmSlug` | Audit insert (best-effort) | **`P0-05` Broken:** invalid `.from("private_integrations.instagram_credentials")` fails secret purge. |
| `/api/admin/auth` | `POST/DELETE` | Admin Bootstrap / Supabase Admin | `verifySameOrigin`, `8KB` cap, IP allowlist on login only (`P1-01`) | `5` failed logins / 15m -> `429` | **Blocked by auth**. |
| `/api/admin/step-up` | `POST` | `getVerifiedAdminSession()` | Password + TOTP verification | `15m` step-up window | Missing IP allowlist re-check (`P1-01`). |
| `/api/admin/mfa/setup`, `/verify` | `POST` | `getVerifiedAdminSession()` | TOTP setup / confirmation | Encrypted secret | Missing IP allowlist re-check (`P1-01`). |
| `/api/admin/users`, `/workspaces/[workspaceId]`, `/moderation`, `/billing`, `/settings`, `/identities` | `GET/POST/PATCH` | `requireAdminPermission(perm, { stepUp })` | Role + high-risk step-up verified | Audited RPCs | **Tested unauth `/api/admin/users` -> `401 ADMIN_UNAUTHENTICATED`**; `/api/admin/ops` returns **`410 GONE`** (`P2-09`). |
| `/api/admin/promotions` | `POST/PATCH` | `requireAdminPermission("promotions.manage")` | Zod/manual field checks | Audited | **`P0-01` Bug:** multiplies `fixed_amount` by `100`! |
| `/api/admin/flags` | `POST/PATCH` | `requireAdminPermission("flags.manage")` | Key check | Audited | **`P1-03` Broken live:** `feature_flags` has `0` rows (`P0002` 404). |
| `/api/webhooks/razorpay` | `POST` | `X-Razorpay-Signature` HMAC-SHA256 | `1MB` bounded raw body, timingSafeEqual hex | `provider_events` unique `(provider, provider_event_id)` idempotency | **Tested `GET` -> `405`**. Returns `503 PROVIDER_NOT_READY` if secret missing (`P0-02`). |
| `/api/webhooks/instagram`, `/api/instagram/*`, `/api/automation/workflows`, `/api/jobs/drain`, `/api/jobs/refresh-tokens` | `GET/POST` | **`CREATOR_PILOT.automationPaused` (`409`)** + Cron / Signature / OAuth state | Meta HMAC, `x-cron-secret`, `OAUTH_STATE_SECRET` | Idempotent queues | **Tested `/api/webhooks/instagram` `GET` -> `409 FEATURE_PAUSED`**. Note `P0-05` schema bug & untrusted origin fallback in `instagram/connect:45-48`. |
| `/api/jobs/reconcile`, `/api/jobs/purge` | `GET/POST` | `x-cron-secret` / Bearer `CRON_SECRET` (`constantTimeCompare`) | Cron secret required (`CRON_SECRET` missing in `.env.local`) | Scheduled reconcile (`*/15 * * * *`) | **`P1-09`:** `/api/jobs/purge` has **no cron entry** in `vercel.json`. |
| `/r/[token]` | `GET` | Public opaque link redirect | UUID/opaque `4-64` char lookup, `isSafeDestinationUrl` | Synchronous analytics write + `no-store` | Rejects `http:` while Studio allows `http:` normalization (`P2-05`). |

---

## 2. Backend Quality & Future MCP Readiness
- **Strengths:** Consistent bounded-body reading (`readBoundedText`), timing-safe secret comparisons (`constantTimeCompare`), `verifySameOrigin` CSRF guard on state-changing routes, never trusting body-supplied `workspaceId`, structured `{ error: { code, message } }` envelopes.
- **Weaknesses (`P2-07`):** Duplicated `readRequestBody` loops in `checkout`, `webhooks/razorpay`, `admin/auth` despite `lib/server/http/bounded-body.ts` existing; raw `as never` table wrappers hinder type safety; missing analytics CSV export endpoint (`P1-09`).
- **MCP Readiness Assessment:** **Not directly ready without extraction.** Studio persistence (`lib/server/bio/studio.ts`) and Billing (`checkout/route.ts`) currently bind `NextRequest`/`cookies()` parsing alongside domain logic. Moving pure domain functions into `lib/domain/*` taking `{ actorUserId, workspaceId, ... }` will allow safe reuse across Next handlers and future MCP tools.
