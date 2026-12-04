# 07 — Environment & Secrets Configuration

This inventory documents required keys from `.env.example`, `lib/server/config/env.ts`, and API route contracts without exposing any live secret values from `.env.local`.

---

## 1. Environment Variable Matrix

| Variable | Classification | Required in Production | Notes & Rotation Policy |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public URL | **Yes** | Target Supabase project endpoint (`https://<project-ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public client key | **Yes** | Bounded by table `GRANT`s and strict RLS policies |
| `SUPABASE_SERVICE_ROLE_KEY` | **Critical Server Secret** | **Yes** | Server-only (`lib/supabase/admin.ts`); bypasses RLS — never expose to browser bundles |
| `NEXT_PUBLIC_SITE_URL` | Public URL | **Yes** | Canonical origin (e.g. `https://biolio.site`); used by `publicSiteOrigin()` for OAuth redirects, canonical links, sitemap |
| `NEXT_PUBLIC_BASE_DOMAIN` | Public Host | **Yes** | Root domain identifier (`biolio.site`) |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Public cloud name + Server API secret | **Yes** | Used by `/api/media/cloudinary/sign` and server asset verification/deletion |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | **Financial Secrets** | **Conditional** (required if `salesPaused` is lifted) | Checkout order creation, refund API calls, and HMAC-SHA256 webhook verification |
| `ADMIN_EMAIL` | Private operator ID | **Yes** | Single `super_admin` login email (compared constant-time in lowercase) |
| `ADMIN_PASSWORD_HASH` | **Critical Admin Hash** | **Yes** | Format: `scrypt$16384$8$1$<salt_hex>$<hash_hex>`. Legacy plaintext `ADMIN_SUPER_PASSWORD` has been removed from `.env.example` |
| `ADMIN_SESSION_SECRET` | **Critical Signing Key** | **Yes** | >= 32 chars; signs/hashes admin cookie tokens (`ADMIN_COOKIE_NAME`) |
| `ADMIN_SESSION_EPOCH` | Version integer | **Yes** | Increment immediately (`1` -> `2`, etc.) to invalidate every active admin session globally |
| `ADMIN_IP_ALLOWLIST` | Access Control List | **Recommended in prod** | Comma-separated client IPs checked in `POST /api/admin/auth` and every `getVerifiedAdminSession()` call (`resolveClientIp`) |
| `TOKEN_ENCRYPTION_SECRET` | **Crypto Secret** | **Yes** | Encrypts sensitive tokens at rest where application-layer wrapping is used |
| `OAUTH_STATE_SECRET` | **Crypto Secret** | **Yes** | HMAC-signs CSRF `state` parameters for Instagram OAuth connect/callback |
| `COUPON_HASH_PEPPER` | **Crypto Secret** | **Yes** | Server-side pepper for coupon hashing/validation |
| `VISITOR_HASH_SALT` | **Privacy Salt** | **Yes** | Daily/session HMAC salt for privacy-preserving `visitor_daily_hmac` analytics (`analytics_events`) |
| `CRON_SECRET` | **Bearer Auth Secret** | **Yes** | Authorizes `/api/jobs/reconcile`, `/api/jobs/purge`, `/api/jobs/drain`, `/api/jobs/refresh-tokens` |
| `META_APP_ID`, `META_APP_SECRET` | **Integration Secret** | **Frozen / Optional** | Required only when Meta Instagram OAuth & webhook integration is unfrozen |

---

## 2. Production Hygiene Rules Verified in Phase 01

1. **`ADMIN_SUPER_PASSWORD` Removed:** `.env.example` documents `ADMIN_PASSWORD_HASH="scrypt$..."` exclusively.
2. **Public Supabase Link Scrubbed from UI (`P2-01`):** Removed the direct `https://ainjrwbmsndsypbblqqo.supabase.co` link from `components/marketing/footer.tsx`.
3. **Origin Resolution Hardening (`P0-02`):** `app/api/instagram/{connect,callback}/route.ts` now resolve `publicSiteOrigin(request.nextUrl.origin)` consistently rather than mixing raw `Host` headers.
4. **CI Safety (`ci.yml`):** GitHub Actions build passes `NEXT_PUBLIC_SITE_URL: https://biolio.site` cleanly without embedding production secrets in workflow logs.
