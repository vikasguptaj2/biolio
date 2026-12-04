# 10 — Single Super Admin Architecture & Residual Risk (`S08`)

In accordance with Phase 01 decisions, Biolio operates a **Single Super Admin** console completely isolated from Creator Workspaces (`/dashboard`) and Public Visitor pages (`/{handle}`).

---

## 1. Access Separation & Route Isolation

- **Middleware Boundary (`lib/supabase/middleware.ts`):** All `/admin/*` responses attach `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`. Unauthenticated requests without `ADMIN_COOKIE_NAME` redirect to `/admin/login`.
- **Zero Creator UI Exposure:** Navigation to `/admin` does not appear inside creator `/dashboard/*` layouts or components.
- **No Multi-Operator UI / No TOTP Nav (`S08`):**
  - Removed `/admin/security/mfa` and `/admin/identities` navigation links from `app/admin/layout.tsx`.
  - Five legacy MFA files (`lib/server/admin/mfa.ts`, `components/admin/admin-mfa-enrollment.tsx`, `app/admin/security/mfa/page.tsx`, `app/api/admin/mfa/{setup,verify}/route.ts`) were rendered inert stubs ready for deletion in the cleanup script.
  - `POST /api/admin/identities` enforces `requireAdminPermission("admin_team.manage")` and fails closed with HTTP `410` (`SINGLE_ADMIN_MODE`).

---

## 2. Authentication, Session Binding & Password-Only Step-Up (`P1-01`)

| Control | Implementation (`lib/admin-auth.ts`, `app/api/admin/auth/route.ts`, `step-up/route.ts`) |
| :--- | :--- |
| **Credential Storage** | `ADMIN_EMAIL` (case-insensitive trimmed compare) + scrypt `ADMIN_PASSWORD_HASH` (constant-time `crypto.timingSafeEqual`; dummy hash derived on unknown email) |
| **Role Enforcement** | `resolveAdminIdentity` restricts active role strictly to `roleId === "super_admin"` (`mfa_enforced = false` in `admin_bootstrap_super_admin` & `admin_role_definitions`) and blocks creator workspace members |
| **IP Allowlist & Client IP (`P1-01`)** | `resolveClientIp` inspects `x-real-ip` or first `x-forwarded-for` entry; `ADMIN_IP_ALLOWLIST` enforced at login AND inside `getVerifiedAdminSession()` on every verified request |
| **Session Binding (`P1-01`)** | `admin_sessions` stores `token_hash` (HMAC with `ADMIN_SESSION_SECRET`), `ip_hash`, `user_agent_hash`, `last_seen_at` (added in `20261203153000`), `step_up_at`, and `epoch`; mismatches invalidate the session |
| **Global Revocation** | Incrementing `ADMIN_SESSION_EPOCH` immediately invalidates every active session cookie |
| **Password-Only Step-Up (`15m`)** | High-risk mutations require recent `stepUpAt` (`ADMIN_STEP_UP_TTL_MS = 15m`), refreshed via `POST /api/admin/step-up` (`updateAdminSessionStepUp(sessionId)`) with rate limiting (`checkAdminStepUpRateLimit`, `recordAdminStepUpAttempt`) |
| **UI Fixes (`P1-02`, `P2-04`)** | Enabled refund dialog trigger via `canRefund={actor.permissions.includes("billing.refund")}`; fixed unreadable `text-white` headings on light admin canvases (`coupons/page.tsx`, `flags/page.tsx` -> `text-[#211b29]`) |

---

## 3. Residual Risk Disclosure (Single Admin Without Mandatory MFA)

> [!WARNING]
> **Accepted Residual Risk (`S08`):** Removing mandatory TOTP MFA reduces multi-factor defense-in-depth compared to hardware-key or authenticator-backed admin access. If an adversary learns `ADMIN_PASSWORD_HASH` (or clears credential checks) **and** intercepts/forges a session from the same allowlisted network IP and User-Agent, no second cryptographic TOTP challenge blocks login or `15m` step-up actions.
>
> **Compensating Controls:**
> 1. Populate `ADMIN_IP_ALLOWLIST` in production with restricted static operator IP(s) rather than leaving it empty.
> 2. Generate a unique high-entropy password with `scrypt` N=16384+ stored exclusively in server env vars (`ADMIN_PASSWORD_HASH`).
> 3. Keep `ADMIN_SESSION_EPOCH` ready for instant rotation alongside immutable `admin_audit_logs` monitoring (`app/admin/audit/page.tsx`).
