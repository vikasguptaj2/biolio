# 21 — Environment & Provider Configuration Audit (§18)

*(Zero secret values, tokens, hashes, or API keys are printed in this report; statuses come from `cli_discovery.txt:7170-7216`, `lib/server/config/env.ts`, `.env.example`, `.env.local`, and live `:3100` / `ainjrwbmsndsypbblqqo` behavior.)*

## 1. Environment Readiness Matrix (Current Biolio Bio Scope)

| Variable Key (`env.ts`) | `.env.example` | `.env.local` (Observed Keys) | Status | Risks & Audit Impact |
| :--- | :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | `CONFIGURED` (`len=40`) | `CONFIGURED` (`len=40`) | **Configured** | Points to `ainjrwbmsndsypbblqqo` (confirmed also leaked in footer `P2-01`). |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `PLACEHOLDER` | `PLACEHOLDER` (per pattern scan) | **Invalid / Unverified (`P0-02`)** | Notice live `/api/ready` returned `200` with `createPublicClient()`, meaning local key either works for anon REST or was formatted non-standardly; Auth sign-in/dashboard remains unverified locally. |
| `SUPABASE_SERVICE_ROLE_KEY` | `PLACEHOLDER` | `PLACEHOLDER` | **Missing / Placeholder (`P0-02`)** | Blocks authenticated Studio saves, Media Library, Admin console sessions (`createAdminClient()`), and Inquiries when server runs locally. |
| `NEXT_PUBLIC_SITE_URL` / `NEXT_PUBLIC_APP_URL` | `SITE_URL CONFIGURED` (`len=21`) | `APP_URL CONFIGURED` (`len=21`, `http://localhost:3000`) | **Invalid for Prod / Mismatched (`P0-02`, `P2-02`)** | Missing `NEXT_PUBLIC_SITE_URL` in `.env.local`; causes `/robots.txt` and `/sitemap.xml` to emit `http://localhost:3000`; `site-origin.ts:28` throws in prod without canonical HTTPS URL. |
| `NEXT_PUBLIC_BASE_DOMAIN` | `CONFIGURED` (`len=11`) | `CONFIGURED` (`len=11`) | **Configured** | Domain value (`biolio.site`). |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD_HASH` / `ADMIN_SESSION_SECRET` / `ADMIN_SESSION_EPOCH` | `EMAIL` & `EPOCH` set; others `PLACEHOLDER` | All `CONFIGURED` (`HASH len=178`, `SECRET len=64`) | **Configured (Wait: `P0-02` Violation!)** | **CRITICAL (`P0-02`):** `.env.local` ALSO keeps plaintext **`ADMIN_SUPER_PASSWORD`** (`len=17`) and `ADMIN_SUPER_EMAIL` alongside `ADMIN_PASSWORD_HASH`! Must purge plaintext credentials from `.env.local`. |
| `ADMIN_IP_ALLOWLIST` | `EMPTY` | Missing / Empty | **Missing** | Open admin login IP allowlist by default (plus `P1-01` session re-check bug). |
| `CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | `PLACEHOLDER` | `CONFIGURED` (`8` / `15` / `27`) | **Configured (Unverified Live)** | Present in `.env.local`, live upload blocked by read-only rule & server Supabase key dependency. |
| `VISITOR_HASH_SALT` | `PLACEHOLDER` | `CONFIGURED` (`len=64`) | **Configured** | Required by `record.ts` & `/api/bio/contact`. |
| `COUPON_HASH_PEPPER` | `PLACEHOLDER` | `CONFIGURED` (`len=64`) | **Configured** | Used by `admin/promotions` & `coupon-preview`. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | `PLACEHOLDER` | **Missing** | **Missing (Paused Pilot)** | Blocks any paid billing/refund activation (`CREATOR_PILOT.salesPaused = true`). |
| `CRON_SECRET` | `PLACEHOLDER` | **Missing** | **Missing (`P0-02`)** | Required for Vercel Cron authentication on `/api/jobs/reconcile` and `/api/jobs/purge`. |
| `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET` | `PLACEHOLDER` | **Missing** | **Missing (Future IG / Security Baseline)** | Required before Phase 6 IG onboarding (`env.ts` expects both). |

---

## 2. Instagram Automation Environment Keys (Future Phase 6 Scope — Not Required Currently)
- `META_APP_ID` / `INSTAGRAM_APP_ID`: `EMPTY` in `.env.local`.
- `META_APP_SECRET` / `INSTAGRAM_APP_SECRET`: `EMPTY` in `.env.local`.
- `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` / `META_WEBHOOK_VERIFY_TOKEN`: `EMPTY` in `.env.local`.
- *Assessment:* Correctly empty during frozen Bio scope; verified `GET /api/webhooks/instagram` safely returns `409 FEATURE_PAUSED`.
