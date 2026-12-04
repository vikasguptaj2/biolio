# Temporary Hosted Deployment Runbook (Vercel + `biolio.site`)

> [!IMPORTANT]
> **Scope & Separation Notice:** This document covers the **temporary hosted development deployment** of Biolio on Vercel connected to `https://biolio.site` and existing Supabase project `ainjrwbmsndsypbblqqo` for live URL testing and Meta developer application setup.
> It does **not** activate commercial billing (`salesPaused = true`), enable Instagram Auto DM (`automationPaused = true`), provision a second database, or substitute for the separate Phase 01 database acceptance deliverables in [`docs/supabase-production/`](../supabase-production/24_FINAL_ACCEPTANCE_REPORT.md).
>
> **Commercial Hosting Caveat:** Vercel Hobby permits only personal, non-commercial workloads. Upgrade to **Vercel Pro** (or another commercial-licensed host) before enabling public commercial SaaS subscriptions.

---

## 1. Cron Schedules & Fail-Closed Authorization (`vercel.json`)

[`vercel.json`](../../vercel.json) limits Vercel Crons to daily schedules compatible with Vercel Hobby:

| Path | Schedule (UTC) | Approximate IST | Behavior Under Pilot | Authorization Contract |
| :--- | :--- | :--- | :--- | :--- |
| `/api/jobs/reconcile` | `0 2 * * *` | 07:30 AM daily | Calls `expire_due_bio_subscriptions`; cleanly reports `payment_reconciliation: "not_configured"` when Razorpay keys are absent | Mandatory `CRON_SECRET`; fails closed (`if (!envSecret) return false` -> HTTP `401 UNAUTHENTICATED`, `Cache-Control: no-store`); accepts `Authorization: Bearer <token>` (Vercel Cron) or `x-cron-secret` via `constantTimeCompare` |
| `/api/jobs/purge` | `0 3 * * *` | 08:30 AM daily | Cleans expired webhook envelopes, raw analytics (`purge_expired_analytics`), stale `admin_login_attempts`, expired `admin_sessions`, pending checkouts, `rate_limits`, and `media_upload_intents` | Mandatory `CRON_SECRET`; fails closed (`if (!envSecret) return false` -> HTTP `401 UNAUTHENTICATED`, `Cache-Control: no-store`); accepts `Authorization: Bearer <token>` or `x-cron-secret` |
| `/api/jobs/drain` | *Not scheduled* | *Paused* | Immediately returns HTTP `409 FEATURE_PAUSED` while `CREATOR_PILOT.automationPaused === true`; fails closed (`401`) if unpaused without `CRON_SECRET` | Do **not** schedule |
| `/api/jobs/refresh-tokens` | *Not scheduled* | *Paused* | Immediately returns HTTP `409 FEATURE_PAUSED` while `CREATOR_PILOT.automationPaused === true`; fails closed (`401`) if unpaused without `CRON_SECRET` | Do **not** schedule |

---

## 2. Exact Vercel Environment Variable Checklist

Configure variables under **Vercel -> Project -> Settings -> Environment Variables**. Do **not** provision another Postgres/Supabase database from Vercel Integrations, and never commit `.env.local` or upload plaintext `ADMIN_SUPER_PASSWORD`.

### A. Required for Temporary Hosted Development (`Production`)

| Variable Name | Source / Value Guidance | Notes |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Existing project URL (`https://ainjrwbmsndsypbblqqo.supabase.co`) | Connects to existing Supabase project `ainjrwbmsndsypbblqqo` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Existing Supabase `anon` key from `.env.local` | Public browser/SSR client (`lib/supabase/client.ts`, `public.ts`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Existing Supabase `service_role` secret from `.env.local` | Server-only (`lib/supabase/admin.ts`); never expose client-side |
| `NEXT_PUBLIC_SITE_URL` | `https://biolio.site` | Canonical public URL (`lib/server/config/env.ts`, `site-origin.ts`, `auth/callback`) |
| `NEXT_PUBLIC_APP_URL` | `https://biolio.site` | Canonical SSR/metadata fallback (`lib/server/bio/site-origin.ts`, `auth/callback`) |
| `NEXT_PUBLIC_BASE_DOMAIN` | `biolio.site` | Root domain identifier |
| `ADMIN_EMAIL` | Single dedicated admin email | Compared in lowercase (`lib/server/config/env.ts`) |
| `ADMIN_PASSWORD_HASH` | `scrypt$...` hash from local `.env.local` / hash helper | Never store plaintext password |
| `ADMIN_SESSION_SECRET` | 32+ char random hex secret | Signs operator session cookies (`__Host-biolio_admin`) |
| `ADMIN_SESSION_EPOCH` | `1` | Increment globally (`2`, `3`, ...) to invalidate all active admin sessions |
| `ADMIN_IP_ALLOWLIST` | Optional comma-separated operator IPs | Leave empty during initial hosted testing only if IP varies; restrict before launch |
| `CLOUDINARY_CLOUD_NAME` | Existing Cloudinary cloud name | Signed uploads & media library verification |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` | Same Cloudinary cloud name | Client Cloudinary widget config |
| `CLOUDINARY_API_KEY` | Existing Cloudinary API key | Signed asset upload & cleanup |
| `CLOUDINARY_API_SECRET` | Existing Cloudinary API secret | Server-only signature verification |
| `VISITOR_HASH_SALT` | 32+ char random hex secret | Daily privacy-preserving HMAC salt (`lib/server/analytics/record.ts`) |
| `COUPON_HASH_PEPPER` | 32+ char random hex secret | Server-side coupon HMAC pepper (`lib/server/coupons/hash.ts`) |
| `CRON_SECRET` | Fresh 32-byte random hex secret | **Mandatory.** Sent automatically by Vercel Cron as `Authorization: Bearer <CRON_SECRET>` |

Generate fresh 64-character hex secrets (`CRON_SECRET`, `VISITOR_HASH_SALT`, `COUPON_HASH_PEPPER`, `ADMIN_SESSION_SECRET`) locally in PowerShell without checking them into Git:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### B. Paused / Optional Integration Variables (Keep Unset or Deferred Now)

| Variable Name | Current Pilot Status | Action for Temporary Deployment |
| :--- | :--- | :--- |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | **Payments paused (`CREATOR_PILOT.salesPaused = true`)** | Omit or keep unset so checkout remains blocked (`409` / `503`) and `/api/jobs/reconcile` safely skips provider calls |
| `META_APP_ID`, `META_APP_SECRET`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` | **Automation paused (`CREATOR_PILOT.automationPaused = true`)** | Keep unset until Meta App setup/verification; do **not** enable DM dispatch |
| `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET` | **Automation paused** | Set 32+ char random secrets before testing Instagram OAuth |
| `CREATOR_AUTH_ORIGINS` | Optional | Comma-separated extra callback origins if testing multiple custom preview domains |

### C. Canonical Origin & Local Development Parity

- [`lib/server/bio/site-origin.ts`](../../lib/server/bio/site-origin.ts) resolves canonical `https://biolio.site` in Vercel Production when `NEXT_PUBLIC_SITE_URL` and `NEXT_PUBLIC_APP_URL` are `https://biolio.site`, resolves `https://${VERCEL_URL}` automatically on Vercel Preview deployments, and preserves `http://localhost:3000` (or custom loopback port) locally in `next dev`.
- [`app/auth/callback/route.ts`](../../app/auth/callback/route.ts) allows `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_SITE_URL`, `CREATOR_AUTH_ORIGINS`, Vercel deployment hosts (`VERCEL_URL`, `VERCEL_BRANCH_URL`, `VERCEL_PROJECT_PRODUCTION_URL`), plus loopback hosts when `NODE_ENV !== "production"`.
- [`.gitignore`](../../.gitignore) ignores `.env*` while explicitly tracking [`.env.example`](../../.env.example) (`!.env.example`) containing sanitized placeholder values.

---

## 3. Vercel Build, Domain & Supabase Auth Settings

### A. Vercel Build Settings

| Setting | Verified Value | Notes |
| :--- | :--- | :--- |
| **Framework Preset** | `Next.js` | Verified against `next@16.4.6` (Turbopack, Cache Components) |
| **Root Directory** | `.` (Repository Root) | Git repository root already contains `package.json`, `vercel.json`, `next.config.ts` |
| **Production Branch** | `main` | Auto-deploys commits pushed to `main` |
| **Package Manager / Install Command** | `pnpm install --frozen-lockfile` | Matched by `"packageManager": "pnpm@12.16.1"` in [`package.json`](../../package.json) |
| **Build Command** | `pnpm build` | Verified cleanly with `next build` |
| **Output Directory** | Next.js default (`.next`) | Standard Vercel Next.js output |
| **Node.js Version** | `24.x` | Verified locally on `v24.19.0` |

### B. Custom Domain (`biolio.site`) & Supabase Redirect Configuration

1. Open **Vercel -> Project Settings -> Domains** and add `biolio.site` (plus optional `www.biolio.site` redirect).
2. Configure your DNS provider using the exact A / CNAME records displayed in the Vercel Domains dashboard; verify SSL certificate status turns active before testing HTTPS auth redirects.
3. Open **Supabase Dashboard (`ainjrwbmsndsypbblqqo`) -> Authentication -> URL Configuration**:
   - Set **Site URL** to: `https://biolio.site`
   - Ensure **Redirect URLs** include both hosted production and local development origins:
     - `https://biolio.site/auth/callback`
     - `https://biolio.site/auth/continue`
     - `https://biolio.site/auth/reset-password`
     - `https://biolio.site/reset-password`
     - `http://localhost:3000/auth/callback`
     - `http://localhost:3000/auth/continue`
     - `http://127.0.0.1:3000/auth/callback`
     - `http://127.0.0.1:3000/auth/continue`

---

## 4. Meta Webhook Challenge Verification Plan (Without Enabling Automation)

Currently, [`app/api/webhooks/instagram/route.ts`](../../app/api/webhooks/instagram/route.ts) gates **both** `GET` (webhook challenge verification) and `POST` (webhook event ingress) with:

```ts
if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");
```

As a result, `GET https://biolio.site/api/webhooks/instagram?hub.mode=subscribe&...` returns HTTP `409 FEATURE_PAUSED`, blocking Meta App Dashboard callback verification.

> [!CAUTION]
> **Do NOT flip `CREATOR_PILOT.automationPaused` to `false` merely to verify the Meta webhook URL.** Doing so would simultaneously open `/api/instagram/connect`, `/api/instagram/callback`, `/api/instagram/disconnect`, `/api/automation/workflows`, `/api/jobs/drain`, `/api/jobs/refresh-tokens`, and comment-to-DM dispatch while unfinished.

### Minimal Scoped Change Required Later for Meta Callback Verification

When ready to verify `https://biolio.site/api/webhooks/instagram` in Meta App Dashboard:

1. **Decouple `GET` challenge verification from execution:**
   - Replace `if (CREATOR_PILOT.automationPaused)` on **`GET` only** with a dedicated flag (for example `process.env.META_WEBHOOK_VERIFICATION_ENABLED === "true"` or checking strictly that `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` is configured), keeping the existing constant-time `hub.mode === "subscribe"` and `hub.verify_token` comparison returning `200 text/plain` (`hub.challenge`).
   - Optionally return `200 { received: true, status: "paused_in_pilot" }` on `POST` only **after** verifying `META_APP_SECRET` (`X-Hub-Signature-256` constant-time HMAC) — or keep `POST` returning `409 FEATURE_PAUSED` until controlled test ingestion begins.
2. **Keep outbound DM dispatch strictly off:**
   - Leave `CREATOR_PILOT.automationPaused = true` on `/api/instagram/connect`, `/api/instagram/callback`, `/api/instagram/disconnect`, `/api/automation/workflows`, `/api/jobs/drain`, and `/api/jobs/refresh-tokens`.
   - Keep database `feature.instagram_automation_enabled = false`, `killswitch.automation_dispatch` active, and zero Graph API send/reply schedules enabled until Instagram Login App Review (`instagram_business_basic`, `instagram_business_manage_comments`, `instagram_business_manage_messages`) workflows and screencasts are complete.

---

## 5. Post-Deployment Verification Checklist

Run these HTTP checks against `https://biolio.site` after Vercel assigns SSL to `biolio.site`:

| Check | Endpoint / Route | Expected Outcome |
| :--- | :--- | :--- |
| Homepage | `GET https://biolio.site/` | HTTP `200`, brand landing page renders without console errors |
| Auth Pages | `GET https://biolio.site/signin`, `/signup`, `/forgot-password` | HTTP `200` |
| Public Portfolio Page | `GET https://biolio.site/{published-handle}` (and unknown handle probe) | HTTP `200` for published profile; HTTP `404` (`noindex`) for unknown handle |
| Legal / Meta Policy URLs | `GET https://biolio.site/privacy`, `https://biolio.site/terms` | HTTP `200` |
| Liveness & DB Readiness | `GET https://biolio.site/api/health`, `GET https://biolio.site/api/ready` | HTTP `200` (`status: "ok"` / `status: "ready"`, `Cache-Control: no-store`) |
| Fail-Closed Cron Guard | `GET https://biolio.site/api/jobs/reconcile`, `/api/jobs/purge` (no Bearer token) | HTTP `401 UNAUTHENTICATED` |
| Pilot Feature Lock | `GET https://biolio.site/api/webhooks/instagram`, `POST https://biolio.site/api/billing/checkout` | HTTP `409 FEATURE_PAUSED` (until Meta GET verification is decoupled; `403` unauth on CSRF/auth routes) |
