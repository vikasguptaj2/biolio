# 23 — Phase 01 Changelog & Regression Risks

---

## 1. Change Inventory

### Database & Types
- **Added:** `supabase/migrations/20261203153000_phase01_reconcile_and_hardening.sql` (S08, S16, S17, S18, S19 forward reconciliation).
- **Updated:** `src/types/database.types.ts` (`admin_sessions.last_seen_at` + canonical `Database` schema) & `types/database.types.ts` (barrel re-export).
- **Updated:** `package.json` (`typecheck`: `next typegen && tsc --noEmit`).
- **Added Tests:** `tests/phase01-hardening.test.mjs`, `supabase/tests/phase01_reconcile_checks.sql`.

### Single Super Admin & Security (`S08`, `P0-01`, `P1-01`, `P1-02`, `P2-04`)
- Hardened `lib/admin-auth.ts`, `lib/server/admin/rate-limit.ts`, `app/api/admin/{auth,step-up,identities}/route.ts` for single `super_admin`, IP allowlist, IP+UA session binding, password-only `15m` step-up, and `410 SINGLE_ADMIN_MODE`.
- Updated `app/admin/{layout,login,billing,coupons,flags,identities}/page.tsx` and `components/admin/{admin-controls,admin-identity-manager}.tsx` (removed MFA/identities nav links, enabled `canRefund`, fixed light-canvas `#211b29` headings, capped `Fixed Amount (₹ INR)` at `20_000_000` INR).
- Removed `5` deprecated MFA files (`lib/server/admin/mfa.ts`, `components/admin/admin-mfa-enrollment.tsx`, `app/admin/security/mfa/page.tsx`, `app/api/admin/mfa/{setup,verify}/route.ts`) and their empty directories.

### App Routes, Headers, Media, Account & Cron (`P0-02`..`P3-01`)
- Removed unsafe `as never` / `createClient as any` casts across `36` verified files (`app/api/**`, `app/admin/**`, `lib/admin-auth.ts`, `lib/server/**`, `app/sitemap.ts`), fixed `STATIC_ROUTES` in `app/sitemap.ts`, removed stale MFA check in `lib/server/http/guard.ts`, typed `setAll` in `lib/supabase/server.ts`, and removed remaining unused-symbol warnings in `app/api/instagram/connect/route.ts` and `app/api/jobs/drain/route.ts`.
- `next.config.ts`: `poweredByHeader: false`; conditional `!isDevelopment` gating on `upgrade-insecure-requests` & `Strict-Transport-Security`.
- `vercel.json`: Added `/api/jobs/purge` cron (`0 3 * * *`).
- `lib/server/bio/public.ts` & `proxy.ts`: Extracted cookie-free `fetchPublicBioByHandle` and added pre-stream HTTP `404` / `307` existence checks on dynamic `/[handle]`, `/[handle]/blog/[slug]`, and `/[handle]/work/[id]` routes under Next.js `16.4.6` `cacheComponents: true` (with full security headers and `X-Robots-Tag: noindex, nofollow`), while `app/[handle]/{page.tsx,blog/[slug]/page.tsx,work/[id]/page.tsx}` set `export const instant = false;`, remove outer `<Suspense>`, unify `{2,29}` handle validation (also `app/page.tsx`, `app/sitemap.ts`, `lib/server/bio/public.ts`), and wire `blogPostId` (`P1-10`).
- Added `app/{not-found,error,global-error}.tsx`, `app/[handle]/not-found.tsx`, `app/{dashboard,admin}/error.tsx`.
- `app/api/media/assets/[id]/route.ts`: Enforced `moderation_state === "normal"` check.
- `app/api/account/{export,delete}/route.ts`: Corrected `subscriptions` export query & added `security_events` `account.erasure_request` + `delete_instagram_credentials`.
- `app/api/instagram/{connect,callback,disconnect}/route.ts` & `app/api/jobs/refresh-tokens/route.ts`: `publicSiteOrigin` + `upsert/get/delete_instagram_credentials` RPCs.
- `components/marketing/footer.tsx`: Removed hardcoded Supabase project link (`ainjrwbmsndsypbblqqo`).
- `app/{signin,signup,admin/login,forgot-password}/page.tsx`, `app/onboarding/onboarding-form.tsx`, `app/dashboard/settings/settings-form.tsx`: Added explicit `htmlFor`/`id` label bindings (`P3-01`).

---

## 2. Regression Risks & Mitigations

| Risk Area | Failure Mode | Mitigation / Check |
| :--- | :--- | :--- |
| **Proxy IP Resolution (`ADMIN_IP_ALLOWLIST`)** | Reverse proxies behind multiple hops can alter `x-real-ip` vs `x-forwarded-for`, locking out admin if list mismatches | Test login & subsequent requests through the actual deployment proxy before tightening `ADMIN_IP_ALLOWLIST` in production |
| **Public Route `export const instant = false;`** | Next.js `cacheComponents` / route segment flags must compile cleanly with `next typegen` + `pnpm build` | Verified via `pnpm typecheck`, `pnpm build`, and `localhost:3100` HTTP `404` + security-header probe |
| **Instagram Token RPC Existing Rows** | `upsert_instagram_credentials(uuid, text, integer)` updates/attaches credentials to an existing `instagram_accounts` row | `phase01_reconcile_checks.sql` verifies row round-trip & deletion; `app/api/instagram/callback/route.ts` keeps account row creation intact |
| **Migration Repair Ordering (`008`–`016` / `20261123182252`)** | Running `supabase db push` without first inspecting `supabase migration list` on live DB could try re-applying historical SQL | Follow [22_PRODUCTION_MIGRATION_RUNBOOK.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/22_PRODUCTION_MIGRATION_RUNBOOK.md) dry-run gate strictly |
| **Legacy `creator-api` Traffic (`P0-04`)** | Prematurely deleting `creator-api` before backing up `creator_pages` (`7` rows) breaks legacy URLs | Kept active until explicit founder sign-off after backup |
