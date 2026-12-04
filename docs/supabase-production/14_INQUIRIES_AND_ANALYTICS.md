# 14 — Visitor Inquiries & Privacy-Safe Analytics

---

## 1. Visitor Contact Inquiries (`bio_contact_submissions`)

- **Intake Path (`POST /api/bio/contact`):**
  1. Guards intake via `feature.public_contact_inquiries` (seeded `true` in `20261203153000`).
  2. Executes atomic `submit_bio_inquiry(p_handle, p_request_id, p_ip_hash, p_name, p_email, p_company, p_budget, p_message)` RPC as `service_role`.
  3. Validates `p_handle` resolves to an active published, unmoderated bio (`returns { code: 'NOT_FOUND' }` otherwise), deduplicates retries by `p_request_id`, and returns a visitor receipt.
- **Creator Inbox (`app/dashboard/inquiries/page.tsx`, `/api/bio/inquiries`):**
  - Typed queries (`as never` removed) let creators filter and update `status` (`inquiry_status`: `new`, `read`, `replied`, `archived`, `spam`) guarded by column-restricted `GRANT SELECT, UPDATE (status)`.

---

## 2. Privacy-Safe Analytics (`analytics_events` & `analytics_daily_aggregates`)

- **No Raw IP / PII Tracking:** Unique daily visitor deduplication hashes visitor attributes with server secret `VISITOR_HASH_SALT` (`visitor_daily_hmac`).
- **Event Sources:**
  - Public profile renders (`bio.page_view`) via `recordAnalyticsEvent` (`lib/server/analytics/record.ts`).
  - Public blog post reads now pass `blogPostId: post.id` (`P1-10` in `app/[handle]/blog/[slug]/page.tsx`) cleanly through typed analytics recording.
  - Tracked outbound link clicks via `/r/[token]` (`public_bio_link` RPC).
- **Dashboard Reporting:** `/dashboard/analytics` invokes `get_bio_analytics(p_workspace_id, p_from, p_to)` bounded by the workspace's `bio_analytics_retention_days` entitlement.

---

## 3. Automated Retention Purge & Index Hygiene (`P1-09`, `S19`)

- **Daily Cron Schedule (`vercel.json`):** Configured `/api/jobs/purge` at `0 3 * * *` (03:00 UTC daily), secured with `CRON_SECRET`, calling `purge_expired_analytics` and purging expired `admin_login_attempts` / rate-limit state without unsafe casts.
- **Analytics Indexes (`20261203153000`):** Dropped duplicate `public.idx_analytics_events_workspace_time` (preserving `idx_analytics_events_workspace_created`) and created `idx_analytics_events_bio_profile` (`WHERE bio_profile_id IS NOT NULL`).
