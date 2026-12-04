# 07 — Environment & Secrets Configuration

This inventory documents keys from `.env.example`, `lib/server/config/env.ts`, `lib/server/bio/site-origin.ts`, and `supabase/config.toml` without exposing any live secrets from `.env.local`.

---

## 1. Environment Variable Matrix

| Variable | Classification | Required in Production | Notes & Rotation Policy |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public URL | **Yes** | Target Supabase project endpoint (`https://<project-ref>.supabase.co`) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public client key | **Yes** | Bounded by table `GRANT`s and strict RLS policies |
| `SUPABASE_SERVICE_ROLE_KEY` | **Critical Server Secret** | **Yes** | Server-only (`lib/supabase/admin.ts`); bypasses RLS — never expose to browser bundles |
| `NEXT_PUBLIC_SITE_URL` / `NEXT_PUBLIC_APP_URL` / `VERCEL_URL` | Public Origin | **Yes** | `publicSiteOrigin()` (`lib/server/bio/site-origin.ts`) selects `VERCEL_URL` on Vercel previews, otherwise prioritizes `NEXT_PUBLIC_SITE_URL` -> `NEXT_PUBLIC_APP_URL` -> `VERCEL_URL`, and throws in production if none resolve to a non-loopback HTTPS origin |
| `NEXT_PUBLIC_BASE_DOMAIN` | Public Host | **Yes** | Root domain identifier (`biolio.site`) |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Public cloud name + Server API secret | **Yes** | Used by `/api/media/cloudinary/sign` and server asset verification/proxying |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | **Financial Secrets** | **Conditional** (required if `salesPaused` is lifted) | Checkout order creation, refund API calls, and HMAC-SHA256 webhook verification (degrade cleanly to `409`/`503` in free pilot) |
| `ADMIN_EMAIL` | Private operator ID | **Yes** | Single `super_admin` login email (compared constant-time in lowercase) |
| `ADMIN_PASSWORD_HASH` | **Critical Admin Hash** | **Yes** | Format: `scrypt$16384$8$1$<salt_hex>$<hash_hex>`. Legacy plaintext `ADMIN_SUPER_PASSWORD` removed from `.env.example`; supersedes Supabase Auth fallback whenever configured |
| `ADMIN_SESSION_SECRET` | **Critical Signing Key** | **Yes** | >= 32 chars; HMAC-signs admin cookie tokens |
| `ADMIN_SESSION_EPOCH` | Version integer | **Yes** | Increment immediately (`1` -> `2`, etc.) to revoke every active admin session globally |
| `ADMIN_IP_ALLOWLIST` | Access Control List | **Recommended in prod** | Comma-separated IPs verified on `/api/admin/auth`, `/api/admin/step-up`, and `getVerifiedAdminSession()` via `resolveClientIp` |
| `TOKEN_ENCRYPTION_SECRET` | **Crypto Secret** | **Yes (before unfreezing IG)** | Encrypts OAuth tokens when IG integration is active |
| `OAUTH_STATE_SECRET` | **Crypto Secret** | **Yes (before unfreezing IG)** | HMAC-signs CSRF `state` parameters for Instagram OAuth connect/callback |
| `COUPON_HASH_PEPPER` | **Crypto Secret** | **Yes (before commercial checkout)** | Server-side pepper for coupon hashing/validation |
| `VISITOR_HASH_SALT` | **Privacy Salt** | **Yes (>= 32 chars)** | Combined with `YYYY-MM-DD` date (`${VISITOR_HASH_SALT}:${todayDate}`) for `visitor_daily_hmac` and `bio.contact` IP rate-limit HMAC |
| `CRON_SECRET` | **Bearer Auth Secret** | **Yes** | Authorizes `/api/jobs/reconcile`, `/api/jobs/purge`, `/api/jobs/drain`, `/api/jobs/refresh-tokens` |
| `META_APP_ID`, `META_APP_SECRET`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` | **Integration Secret** | **Frozen / Optional** | Required only when Meta Instagram integration is unfrozen |

---

## 2. Production & Local Hygiene Rules Verified

1. **Plaintext Password Removed from Template:** `.env.example` documents `ADMIN_PASSWORD_HASH="scrypt$..."` exclusively; verify `.env.local` replaces any historical `ADMIN_SUPER_PASSWORD` and placeholder service keys prior to live staging use.
2. **Public Supabase URL Scrubbed (`P2-01`):** `components/marketing/footer.tsx` contains no `ainjrwbmsndsypbblqqo.supabase.co` link.
3. **Origin & Redirect Consistency (`P0-02`):** `instagram/{connect,callback}` use `publicSiteOrigin(request.nextUrl.origin)`, and `supabase/config.toml` allowlists `/auth/callback`, `/auth/continue`, `/auth/reset-password`, and `/reset-password` across `127.0.0.1:3000`, `localhost:3000`, and `https://biolio.site`.
4. **Loopback HTTP TLS Header Safety (`P1-07`):** Both `next.config.ts` (`has`/`missing` host rule for `(?:localhost|127\.0\.0\.1)(?::\d+)?`) and `proxy.ts` omit `Strict-Transport-Security` and `upgrade-insecure-requests` on loopback HTTP (`next start`), while enforcing both on real HTTPS production origins.
