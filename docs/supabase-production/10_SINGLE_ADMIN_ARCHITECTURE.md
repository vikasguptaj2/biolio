# 10 — Single Super Admin Architecture & Residual Risk (`S08`)

Biolio operates a **Single Super Admin** console completely isolated from Creator Workspaces (`/dashboard`) and Public Visitor pages (`/{handle}`).

---

## 1. Access Separation & Route Isolation

- **Middleware Boundary (`lib/supabase/middleware.ts`):** All `/admin/*` responses attach `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`. Unauthenticated requests without `ADMIN_COOKIE_NAME` redirect to `/admin/login`.
- **Zero Creator UI Exposure:** Navigation to `/admin` does not appear inside creator `/dashboard/*` layouts or components.
- **No Multi-Operator UI & Legacy MFA Physical Removal (`S08`):**
  - Removed `/admin/security/mfa` and `/admin/identities` navigation links from `app/admin/layout.tsx`.
  - Physically deleted all `5` legacy MFA files (`lib/server/admin/mfa.ts`, `components/admin/admin-mfa-enrollment.tsx`, `app/admin/security/mfa/page.tsx`, `app/api/admin/mfa/{setup,verify}/route.ts`).
  - `POST /api/admin/identities` enforces `requireAdminPermission("admin_team.manage")` and fails closed with HTTP `410` (`SINGLE_ADMIN_MODE`).

---

## 2. Authentication, Session Binding & Password-Only Step-Up (`P1-01`)

| Control | Implementation (`lib/admin-auth.ts`, `lib/server/http/client-ip.ts`, `/api/admin/*`) |
| :--- | :--- |
| **Credential Storage & Rotation Safety** | `ADMIN_EMAIL` (case-insensitive trimmed compare) + scrypt `ADMIN_PASSWORD_HASH` (constant-time `crypto.timingSafeEqual`; dummy hash derived on unknown email). `findOrCreateBootstrapIdentity` provisions Supabase Auth with a random secret (`crypto.randomBytes(32)`) instead of the admin password, and both `/api/admin/auth` and `verifyAdminReauthentication` block any Supabase Auth password fallback when `ADMIN_PASSWORD_HASH` is configured |
| **Role Enforcement & DB Invariant (`20261204180000`)** | `resolveAdminIdentity` restricts active role strictly to `roleId === "super_admin"` (`admin_role_definitions.requires_mfa = false`; `admin_user_roles.mfa_enforced = false`) and blocks creator workspace members. Postgres enforces `uidx_admin_user_roles_single_active` (`<= 1` active non-revoked admin row globally) and `admin_user_roles_single_super_admin_only`; `admin_bootstrap_super_admin(uuid)` serializes with `pg_advisory_xact_lock` and rejects a second user (`23505`), `admin_manage_role(..., 'assign', ...)` fails closed (`0A000`), and legacy `private_integrations.bootstrap_first_super_admin` is revoked from API roles while preserving historical RBAC & audit tables |
| **Trusted Proxy IP & Allowlist (`P1-01`)** | `resolveClientIp` prioritizes platform-set headers (`x-vercel-forwarded-for`, `cf-connecting-ip`, `fly-client-ip`, `x-real-ip`) before rightmost valid `x-forwarded-for` entry; `ADMIN_IP_ALLOWLIST` is enforced at login (`403`), step-up (`403`), and inside `getVerifiedAdminSession()` on every request |
| **Atomic Rate Limiting** | `/api/admin/auth` & `lib/server/admin/rate-limit.ts` combine Postgres `consume_rate_limit` (`rate_limits` row lock, `8` hits / `15m`, cleared on success) with `admin_login_attempts` failure window (`>= 5` failures -> `429`), preventing concurrent brute-force race bypasses |
| **Session Binding & Epoch Revocation** | `admin_sessions` stores `token_hash` (HMAC with `ADMIN_SESSION_SECRET`), `ip_hash`, `user_agent_hash`, `last_seen_at`, `step_up_at`, and `epoch`; mismatches or incrementing `ADMIN_SESSION_EPOCH` immediately invalidate active sessions |
| **Password-Only Step-Up (`15m`) & Error Hygiene** | `POST /api/admin/step-up` uses bounded `readAdminJson(4KB)` and standardized `{ error: { code, message } }` envelopes. All admin mutation routes use shared `adminRpcErrorResponse` (`lib/server/admin/http.ts`) and `app/admin/health/page.tsx` hides raw Postgres `error.message` details |
| **UI Fixes (`P1-02`, `P2-04`)** | Enabled refund dialog trigger via `canRefund={actor.permissions.includes("billing.refund")}`; fixed `#211b29` headings in `coupons`/`flags` |

---

## 3. Residual Risk Disclosure (Single Admin Without Mandatory MFA)

> [!WARNING]
> **Accepted Residual Risk (`S08`):** Operating without mandatory TOTP MFA reduces multi-factor defense-in-depth relative to hardware-key / authenticator-enforced admin access. If an adversary obtains `ADMIN_PASSWORD_HASH` (or passes scrypt authentication) **and** acts from an allowlisted proxy IP and matching User-Agent, no second TOTP factor blocks login or `15m` step-up actions.
>
> **Compensating Controls:**
> 1. Populate `ADMIN_IP_ALLOWLIST` in production with restricted static operator IP(s) rather than leaving it empty.
> 2. Store a unique high-entropy password via `scrypt` (`N >= 16384`) solely in server env (`ADMIN_PASSWORD_HASH`).
> 3. Rotate `ADMIN_SESSION_EPOCH` immediately on any suspected compromise alongside monitoring immutable `public.admin_audit_logs` (`/admin/audit`).
