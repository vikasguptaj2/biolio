# 17 — Application Security & Header Hardening Audit (§15)

## 1. Live Security Response Headers Verification (`http://localhost:3100/`, `reqid=1`)

Captured directly from running Next.js `16.4.6` production build:

| Header | Observed Value | Assessment |
| :--- | :--- | :--- |
| `Content-Security-Policy` | `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self' https://checkout.razorpay.com; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' https:; font-src 'self' data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://api.razorpay.com https://api.cloudinary.com; frame-src 'self' https://checkout.razorpay.com https://www.youtube-nocookie.com https://player.vimeo.com https://drive.google.com; upgrade-insecure-requests` | Compatible with Razorpay Checkout, Cloudinary uploads, Supabase, YouTube-nocookie, Vimeo, Drive embeds. **Weaknesses:** Allows `'unsafe-inline'` scripts (no nonce), broad `img-src https:`, and unconditional `upgrade-insecure-requests` causing live localhost RSC prefetch `ERR_SSL_PROTOCOL_ERROR` (`P1-07`). |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | Strong 2yr HSTS + preload for HTTPS production, should be conditional on HTTPS/production deployment (`P1-07`). |
| `X-Frame-Options` | `SAMEORIGIN` | Solid clickjacking protection (paired with `frame-ancestors 'self'`). |
| `X-Content-Type-Options` | `nosniff` | Verified across HTML and API responses (`assets/[id]`, etc.). |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Verified on HTML & `/r/[token]` redirects. |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | Cleanly locks hardware permissions. |
| `X-Powered-By` | `Next.js` | **Exposed (`P1-07`):** Set `poweredByHeader: false` in `next.config.ts`. |
| `Cache-Control` | `s-maxage=31536000` (static); `private, no-store` (APIs, redirects, `/dashboard`, `/admin`) | Private routes never cache; however `/api/media/assets/[id]` uses `private, no-store` even on public portfolio images (`P1-08`). |

---

## 2. OWASP-Aligned Security Findings Summary

| Category | Verified Controls | Open Vulnerabilities / Risks |
| :--- | :--- | :--- |
| **Access Control & Isolation** | `proxy.ts` private route matcher; `requireWorkspaceAccess` server-derived membership; composite DB FKs + 100% RLS enablement | **`P0-04`** Active legacy Edge Function `creator-api` (`verify_jwt: false`, `*` CORS, `service_role` bypass). **`P1-01`** Admin IP allowlist not enforced on session/step-up (`ip_hash` unused). |
| **Cryptographic & Credential Hygiene** | Scrypt bootstrap hashing, HMAC-SHA256 admin tokens (`ADMIN_SESSION_SECRET`), SHA-1 Cloudinary signed upload tickets, Razorpay/Meta HMAC webhooks w/ `timingSafeEqual` | **`P0-02`** Plaintext `ADMIN_SUPER_PASSWORD` in `.env.local`; missing `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET`, `CRON_SECRET`, Razorpay secrets; placeholder Supabase keys in `.env.local`. **`P1-12`** Supabase Auth HIBP leaked password protection disabled. |
| **Injection, XSS & SSRF** | Parameterized PostgREST/RPC queries, strict Tiptap node/mark AST validation + `sanitizeHtml`, URL scheme normalization, no raw `fetch` of user-supplied image URLs | **`P1-08`** `/api/media/assets/[id]` fetches Cloudinary only via signed server cloud/public_id (no SSRF), relies indirectly on `public_get_bio` for moderation check. |
| **Origin / CSRF / Redirect Protection** | `verifySameOrigin` enforced on mutation endpoints (`billing`, `studio`, `admin`, `account`, `contact`); `host`/`origin` strict validation on `publicSiteOrigin()` (for localhost only) | **`P0-02` / Frozen IG (`instagram/connect:45-48`)**: falls back to untrusted `origin` / `host` header if `NEXT_PUBLIC_SITE_URL` unset. |
| **Financial & Business Logic** | Server-side price catalog, single pending checkout unique index, webhook event replay dedup | **`P0-01`** Admin 100x fixed-amount coupon discount bug. **`P0-03`** Free plan fallback sets `v_ig_state := 'starter'`. |
| **Privacy / DPDP Erasure** | IP/UA HMAC visitor-day hashing; explicit handle confirmation on delete; honeypot + rate limiting | **`P0-05`** Account export queries non-existent `workspace_subscriptions`; account delete fails `private_integrations.instagram_credentials` purge via dot notation. |
| **Supply Chain** | Exact pnpm lockfile; `pnpm audit --prod` in CI | **`P2-08`** `pnpm audit` exits `1` (3 advisories in dev lint tree: 1 critical `cross-spawn`, 2 moderate `minimatch`). |
