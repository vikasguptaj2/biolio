# 16 — Analytics & Inquiries Audit (§7.12, §7.13)

## 1. Analytics Implementation Audit (`lib/server/analytics/record.ts`, `app/dashboard/analytics/page.tsx`)

### Confirmed Strengths
- **Cookie-Free Privacy Design (`record.ts:88-98`):** Never writes client IP addresses or raw User-Agent strings; hashes `HMAC-SHA256(VISITOR_HASH_SALT || YYYY-MM-DD, ip || ua)` into `visitor_hash`.
- **Transparent "Visitor-Days" Terminology (`analytics/page.tsx:150,187`):** Correctly labels daily deduplicated audience counts as **"Visitor-days"** with footnote *"Visitor-days are daily distinct pseudonymous identifiers. The same person visiting on different days may count more than once."* (Explicitly avoids claiming cross-period "Unique Visitors".)
- **Bot & Prefetch Filtering (`record.ts:26-56`):** Drops `purpose`/`sec-purpose: prefetch` requests and known crawlers/CLI tools (`bot`, `crawler`, `spider`, `headless`, `curl`, `wget`, `lighthouse`, `semrush`, `ahref`), plus fails non-blockingly via `after(...)`.
- **UTC Boundary Consistency (`analytics/page.tsx:39-45,104-109`):** Computes chart x-axis dates and `get_bio_analytics` range consistently in UTC (`7d`/`30d`/`90d` filters).

### Confirmed Analytics Defects
- **`P1-10` Blog View Attribution Missing `blogPostId`:** `app/[handle]/blog/[slug]/page.tsx:92-97` emits `bio.blog_view` **without passing `blogPostId: post.id`**, preventing per-article read counts (confirmed by live Postgres advisor showing `idx_analytics_events_blog_time` unused).
- **`P1-09` Missing Analytics Export (`bio.export_analytics` Unused) & Unscheduled Data Retention Purge:** `bio_pro` and `bundle_pro` grant `"bio.export_analytics": true`, yet `app/dashboard/analytics/page.tsx` and `/api/` contain zero export endpoint or button. Similarly, `app/api/jobs/purge/route.ts` (retention pruning using `idx_analytics_events_retention`) has **no cron trigger** in `vercel.json`.
- **`P1-12` Duplicate Database Index:** Live `public.analytics_events` carries identical indexes `idx_analytics_events_workspace_created` and `idx_analytics_events_workspace_time`.
- **Soft-404 Risk Compounding:** Invalid handles do not emit analytics (`recordAnalyticsEvent` runs only if `bio.workspace_id` resolves), which prevents analytics corruption during `P0-06`, though `/r/[token]` executes `await recordAnalyticsEvent(...)` synchronously in the redirect path (`app/r/[token]/route.ts:40-46`), adding DB write latency before sending `302`.

---

## 2. Visitor Inquiries & Contact Workflow (`app/api/bio/contact/route.ts`)
- **Flow:** Visitor POSTs JSON (`<=12KB`, `verifySameOrigin`), passes hidden honeypot trap (`website_url` / `hp_field`), validates email + `message >= 5` + UUID `requestId` idempotency, hashes IP with `VISITOR_HASH_SALT`, and calls `submit_bio_inquiry` RPC (which enforces `15m` IP HMAC rate limit -> `429 Retry-After: 900`, verifies target profile is published/normal, stores into `bio_contact_submissions`, and emits `bio.contact_submit` analytics event).
- **Dashboard Management (`/dashboard/inquiries`, `/api/bio/inquiries`):** Authenticated creator views workspace-scoped inquiries, toggles status (`unread`, `read`, `archived`, `spam`).
- **Testing Status:** Live `analytics_events` has `8` rows and `bio_contact_submissions` has `0` rows; end-to-end anonymous inquiry submission & analytics dashboard interaction are **Blocked by empty live published bios / write prohibition**.
