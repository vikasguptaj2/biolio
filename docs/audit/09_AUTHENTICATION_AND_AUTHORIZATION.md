# 09 — Enterprise Authentication & Authorization Audit (§9, §7.2)

## 1. Creator Authentication Architecture

- **Supported Methods Verified in UI & Route Code:** Email + Password (Supabase Auth), Google OAuth (`Continue with Google`), and Password Recovery (`/forgot-password` -> `/reset-password` + `/auth/reset-password` PKCE flow).
- **Proxy Edge Guard (`proxy.ts:1-16`):** Matches strictly `["/dashboard/:path*", "/onboarding", "/admin/:path*"]`. Unauthenticated browser checks on `:3100` verified `307` redirects from `/dashboard` -> `/signin?next=%2Fdashboard` and `/onboarding` -> `/signin?next=%2Fonboarding`.
- **Server Authorization Guard (`requireWorkspaceAccess` in `lib/server/http/guard.ts`):** Every creator API route re-validates Supabase auth session, checks active workspace membership (`workspace_members`), resolves entitlements server-side, and enforces `minRole` (`owner` / `admin` / `editor`) and `module` gates — never trusting client-supplied `workspaceId` or role headers.

---

## 2. Administrator Authentication & RBAC Architecture (`lib/admin-auth.ts`, `app/api/admin/auth/route.ts`)

- **Complete Separation from Creator Sessions:**
  - Admin cookie: `__Host-biolio_admin` in production (`biolio_admin_session` in dev; `lib/admin-auth.ts:11-14`). Verified live: `GET /api/admin/users` unauthenticated returns `401 {"error":{"code":"ADMIN_UNAUTHENTICATED","message":"Admin authentication is required."}}`.
  - Session storage: 32-byte random base64url token HMAC-SHA256 hashed (`digestSessionToken(token, ADMIN_SESSION_SECRET)`) into `public.admin_sessions` (`expires_at`: 8h absolute, `30m` idle timeout, `15m` step-up window, epoch revocation via `ADMIN_SESSION_EPOCH`).
  - Bootstrap auth (`verifyAdminCredentials`, `lib/admin-auth.ts:118-144`): Constant-time scrypt (`scrypt$16384$8$1$...`) password check + `ADMIN_EMAIL`, plus constant-time dummy scrypt fallback when unconfigured; provisions `super_admin` via `admin_bootstrap_super_admin` RPC on first sign-in.
  - Rate limit (`app/api/admin/auth/route.ts:150-169`): 5 failed login attempts per IP hash in 15m -> `429 RATE_LIMITED`. Fails closed (`503 PROVIDER_NOT_READY`) if `admin_login_attempts` is unreachable.
  - High-risk step-up (`requireAdminPermission` in `lib/admin-auth.ts:343-364`): Enforces TOTP MFA (`admin_mfa_factors`) + reauthentication within `15` minutes for `is_high_risk = true` permissions.

---

## 3. Confirmed Security & Authorization Findings

| ID | Severity | Finding & Evidence |
| :--- | :--- | :--- |
| **`P1-01`** | High | **Admin IP Allowlist Not Re-Checked Post-Login (`app/api/admin/auth/route.ts:125-132` vs `lib/admin-auth.ts:272-341`):** `ADMIN_IP_ALLOWLIST` is checked only on `POST /api/admin/auth` using leftmost `x-forwarded-for` (`xff.split(",")[0]`). `getVerifiedAdminSession()` does not select `ip_hash`/`user_agent_hash` from `admin_sessions` (`line 294`), nor does it re-check `ADMIN_IP_ALLOWLIST` on subsequent page, API, MFA, or step-up requests. A stolen session cookie works from any IP. Leftmost `XFF` also relies on upstream proxy stripping user-supplied headers. |
| **`P0-02`** | Critical | **Plaintext `ADMIN_SUPER_PASSWORD` Present in `.env.local`:** `cli_discovery.txt:7211` shows `.env.local` retains `ADMIN_SUPER_PASSWORD` (`len=17`) alongside `ADMIN_PASSWORD_HASH` (`len=178`). Any repository/secret leak exposes plaintext master password. |
| **`P0-04`** | Critical | **Deployed `creator-api` Edge Function `verify_jwt: false`:** Supabase Edge Function accepts unauthenticated requests (`apikey` header only) and exercises `SUPABASE_SERVICE_ROLE_KEY` directly over REST, creating an alternate non-RLS ingestion/read vector on `creator_pages`. |
| **`P1-12`** | High | **Supabase HaveIBeenPwned Leaked Password Protection Disabled:** Live `get_advisors(security)` explicitly warns `auth_leaked_password_protection` is disabled on project `ainjrwbmsndsypbblqqo`. |
| **`P1-02`** | High | **`canRefund={false}` Hardcoded in Admin Billing (`app/admin/billing/page.tsx:14`):** Blocks legitimate `billing.refund`-authorized operators in UI. |
| **`P2-10`** | Medium | **`0` Live Admin Role Assignments / MFA Enrollments:** Live `public.admin_user_roles` = `0` rows, `admin_mfa_factors` = `0` rows; admin access depends solely on initial `.env` bootstrap flow. |
| **`P3-01`** | Low | **Auth/Admin Form Accessibility & Autofill (`Chrome DevTools`):** `/admin/login`, `/signin`, `/signup` inputs lack `id`/`name` & matching `<label for>` attributes (`count: 3` Chromium issues live on `/admin/login`). |

*Untested / Blocked Flows:* Interactive email/password sign-up, Google OAuth callback (`redirect_to` validation on Supabase Auth dashboard), creator suspension unlock, step-up TOTP verification, and multi-member workspace permission checks are **Blocked by authentication / placeholder `.env.local` keys / read-only restriction**.
