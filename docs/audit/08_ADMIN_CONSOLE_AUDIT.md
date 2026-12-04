# 08 — Enterprise Admin Console Audit (§6.C, §11)

## 1. Architecture & Isolation Assessment
- **Boundary Isolation:** Complete UI and auth isolation from creators (`app/admin/layout.tsx` uses custom `__Host-biolio_admin` session cookie + `getVerifiedAdminSession()` + TOTP MFA redirect `/admin/security/mfa` + per-page `requireAdminPagePermission()`).
- **Real Data vs Simulated Indicators:** Audited all 13 authenticated admin pages (`app/admin/**/page.tsx`) and components (`components/admin/*`). No hardcoded KPIs, fake revenue charts, or simulated logs were found — pages query live Supabase tables and server-verified RPCs (`admin_get_health_snapshot`, `admin_set_*`, `admin_moderate_bio_profile`, `admin_reserve_refund`), and `/admin/health` explicitly notes `"This page reports observations and does not infer that external providers are healthy."`

---

## 2. Admin Page Matrix & Findings

| Admin Page | Permission Required | Mutation Path / RPC | Defects & Operational Status |
| :--- | :--- | :--- | :--- |
| `/admin/login` | Public | `POST /api/admin/auth` | Live checked: missing form `id`/`name`/`label` (`P3-01`); cookie `__Host-biolio_admin` requires HTTPS in prod; `.env.local` still has plaintext `ADMIN_SUPER_PASSWORD` (`P0-02`). |
| `/admin` (Overview) | `admin.dashboard.read` | Read-only KPIs | Queries real DB counts cleanly. **Blocked by auth.** |
| `/admin/workspaces` | `workspaces.read` | `/api/admin/workspaces/[workspaceId]` (`suspend`, `override`) | Step-up auth required for writes (`stepUp: true`). |
| `/admin/users` | `users.read` | `/api/admin/users` | Suspend, reactivate, revoke sessions; requires high-risk step-up. |
| `/admin/moderation` | `bio.moderate` | `/api/admin/moderation` -> `admin_moderate_bio_profile` | Moderates public bios; **Note `P1-08`:** image proxy relies on `public_get_bio` check indirectly without explicit `moderation_state` select. |
| `/admin/billing` | `billing.read` | `/api/admin/billing` -> `admin_reserve_refund` | **`P1-02` BUG:** `app/admin/billing/page.tsx:14` hardcodes `canRefund={false}` unconditionally, disabling refunds in the UI even for `super_admin` and `billing_admin`! |
| `/admin/coupons` | `promotions.manage` | `/api/admin/promotions` -> `admin_create_coupon_campaign` | **`P0-01` BUG:** `promotions/route.ts:32` multiplies `fixed_amount` by `100` despite `admin-controls.tsx:258,263-264` conflicting labels (`Fixed Minor ($)` vs `Discount (₹)` / `Amount in paise`). **`P2-04` Contrast Bug:** `h1` uses `text-white` on `#f4efe7` cream canvas (`coupons/page.tsx:72`). |
| `/admin/flags` | `flags.manage` | `/api/admin/flags` -> `admin_set_feature_flag` | **`P1-03` BUG:** Live `public.feature_flags` has **`0` rows** (`admin_set_feature_flag` throws `P0002` 404). **`P2-04` Contrast Bug:** `h1` uses `text-white` on `#f4efe7` (`flags/page.tsx:24`). |
| `/admin/settings` | `settings.manage` | `/api/admin/settings` -> `admin_set_platform_setting` | Live DB has `4` `platform_settings` keys (`global_instagram_dispatch_enabled`, `new_workspace_signups_enabled`, `public_bio_publishing_enabled`, `maintenance_banner`). |
| `/admin/health` | `system.health.read` | `admin_get_health_snapshot` RPC | **`P1-06` BUG:** `027_v6_admin_permission_scopes.sql:122-125` counts `status = 'failed'` (impossible status) instead of `'dead_letter'`, reporting dead-letter/paused jobs as `'pending'`. |
| `/admin/audit` | `audit.read` | Read-only `admin_audit_logs` + `security_events` | Immutable trigger verified (`prevent_audit_log_mutation`); **`P2-06` Pollution:** `cancel_bio_prepaid_period` (`021:623-634`) and `account/delete` (`route.ts:43-51`) write creator actions into `admin_audit_logs`. |
| `/admin/identities` | `admin_team.manage` | `/api/admin/identities` -> `admin_manage_role` | **Live State (`P2-10`):** `public.admin_user_roles` has **`0` rows** in live DB (relies on initial bootstrap login to seed `super_admin`). |
| `/admin/security/mfa` | Admin session | `/api/admin/mfa/{setup,verify}` | **Live State:** `public.admin_mfa_factors` has **`0` rows**; `admin_sessions` has `3` historical rows. **`P1-01`:** Session validation does not re-check `ADMIN_IP_ALLOWLIST`, `ip_hash`, or `user_agent_hash`. |
| `/api/admin/ops` | Deprecated | Returns `410 GONE` | Legacy route stub still present (`P2-09`). |

---

## 3. RBAC Roles & Permissions Verification (`ainjrwbmsndsypbblqqo` Live DB)
- **`admin_role_definitions` (`7` roles live, all `requires_mfa = true`):** `super_admin`, `platform_admin`, `billing_admin`, `support_agent`, `trust_safety`, `ops_engineer`, `read_only_analyst`.
- **`admin_permission_definitions` (`34` permissions live):** Properly flags high-risk actions (`is_high_risk: true`) requiring TOTP step-up verification within `15` minutes (`ADMIN_STEP_UP_TTL_MS`).
- **`admin_role_permissions` (`66` mappings live):** Clean least-privilege matrix; e.g., `read_only_analyst` gets only `admin.dashboard.read`, `analytics.read`, `audit.read`.
- **RBAC Gap Note:** Dedicated admin sub-views for **Support Tickets** (`support_tickets` DB table exists, `0` rows) and **DPDP Data Requests** (`data_requests` DB table exists, `0` rows) have seeded permissions (`support.manage`, `data_requests.approve`) but **no dedicated `/admin/support` or `/admin/privacy` pages exist** in `app/admin/`.
