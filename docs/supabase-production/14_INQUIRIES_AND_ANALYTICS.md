# 14 — Visitor Inquiries & Privacy-Safe Analytics

---

## 1. Visitor Contact Inquiries (`bio_contact_submissions`)

- **Intake Path (`POST /api/bio/contact`):**
  1. Enforces `verifySameOrigin` CSRF checks and bounded JSON parsing (`readBoundedText(request, 12_288)`).
  2. Evaluates `feature.public_contact_inquiries` in `public.feature_flags`: fails closed (`503 PROVIDER_NOT_READY`) on flag lookup failure and blocks intake (`403 FEATURE_DISABLED`) when disabled (`20261203153000` seeds it `true`).
  3. Validates non-empty fields, honeypot trap (`website_url` / `hp_field`), UUID `requestId`, and email shape; computes `ipHash = HMAC-SHA256(VISITOR_HASH_SALT, resolveClientIp(request.headers))` (requiring `>= 32`-char salt).
  4. Executes `submit_bio_inquiry(p_handle, p_request_id, p_ip_hash, p_name, p_email, p_company, p_budget, p_message)` RPC as `service_role`, recording `bio.contact_submit` telemetry post-response via Next.js `after()`.
- **Creator Inbox (`app/api/bio/inquiries/route.ts`):**
  - Protected by `requireWorkspaceAccess({ minRole: "editor", module: "bio" })` + `verifySameOrigin` on `PATCH`.
  - Queries and updates `bio_contact_submissions.status` (`new`, `read`, `replied`, `archived`, `spam`) using typed Supabase queries (`503 INQUIRIES_UNAVAILABLE` / `503 INQUIRY_UPDATE_FAILED` on DB failure, `404 NOT_FOUND` when missing from workspace).

---

## 2. Privacy-Safe Analytics & Tracked Redirects (`analytics_events`)

- **No Plaintext IP Storage (`lib/server/analytics/record.ts`):**
  - `recordAnalyticsEvent` resolves client IP via `resolveClientIp(headers)` (preferring `x-vercel-forwarded-for`, `cf-connecting-ip`, `fly-client-ip`, `x-real-ip` before rightmost valid `x-forwarded-for` entry) and anonymizes daily visitor uniqueness via `HMAC-SHA256(VISITOR_HASH_SALT || yyyy-mm-dd, clientIp || "::" || userAgent)`.
  - Drops automated traffic and Next.js prefetch traffic (`purpose`/`sec-purpose`, `next-router-prefetch`, `x-middleware-prefetch`, crawlers, social link previewers) and logs structured error codes rather than silently failing.
- **Event Sources:**
  - Public bio profile renders (`bio.page_view`).
  - Public blog post renders (`bio.blog_view`, passing `blogPostId: post.id` cleanly).
  - Tracked outbound link redirects (`GET /app/r/[token]/route.ts`): resolves link via `public_bio_link(p_token)` RPC (`503` on backend RPC failure, `404` when invalid), permits only `https:`, `mailto:`, `tel:` destinations (`bio_links_url_check` aligned in `20261204150000`), and schedules `bio.link_click` analytics inside Next `after()`.
- **Dashboard Reporting:** Queries `get_bio_analytics(p_workspace_id, p_from, p_to)` (`SECURITY INVOKER`, `authenticated, service_role`) bounded by workspace entitlement retention.

---

## 3. Automated Retention Purge & Index Hygiene (`app/api/jobs/purge/route.ts`)

- **Daily Cron Schedule (`vercel.json`):** `/api/jobs/purge` runs `0 3 * * *` (03:00 UTC daily), authenticated via constant-time `CRON_SECRET` comparison (`x-cron-secret` or `Authorization: Bearer ...`).
- **Fixed Purge Steps (no nonexistent column filters):**
  1. Purges `instagram_webhook_events` where `retention_expires_at <= now`.
  2. Invokes `purge_expired_analytics()` RPC (removing raw `analytics_events` past `retention_expires_at`, replacing the former broken `occurred_at` filter).
  3. Purges `admin_login_attempts` (`attempted_at <= 30d ago`) and expired `admin_sessions` (`expires_at < 30d ago`).
  4. Purges abandoned pending `checkout_sessions` (`created_at <= 7d ago`).
  5. Purges expired `rate_limits` (`reset_at < 24h ago`) and stale `media_upload_intents` (`created_at < 24h ago`).
  - Fails loudly with HTTP `500` and `failedSteps` if any purge step errors.
- **Analytics Indexes:** `20261203153000` dropped duplicate `idx_analytics_events_workspace_time` and added `idx_analytics_events_bio_profile`; `20261204150000` covers the remaining active FK indexes `idx_fk_analytics_daily_agg_bio_profile` and `idx_fk_analytics_events_automation_rule`.
