# 24 — Prioritized Remediation Plan (§24 — Unimplemented Roadmap)

> **CRITICAL NOTICE:** Zero edits have been made. Do **NOT** execute any task below until explicit user approval is received. Preserve all working Bio features, migration lineage, existing user/workspace rows, and frozen Instagram automation code/tables.

---

## Phase 0 — Critical Blockers (Security, Boundary Isolation, Financial Integrity & Outage Prevention)

1. **`P0-06` Eliminate HTTP `200` Soft-404 on Public Bio, Blog & Work Routes**
   - **Affected Files:** `app/[handle]/page.tsx`, `app/[handle]/blog/[slug]/page.tsx`, `app/[handle]/work/[id]/page.tsx` (and `next.config.ts`).
   - **Change:** Resolve public handle/post/work existence *outside* `<Suspense>` (or trigger HTTP `404` before committing streaming body headers under `cacheComponents`), and add branded `app/not-found.tsx` & `app/[handle]/not-found.tsx` (`P1-11`).
   - **Complexity:** Low–Medium | **Regression Risk:** Keep `connection()` so publish/unpublish cache invalidation remains instant.
   - **Acceptance Criteria:** `curl -i /nonexistent-biolio-test-404` and `/handle/blog/missing` return HTTP **`404 Not Found`**; valid published bios return `200`.

2. **`P0-04` Decommission Legacy `creator-api` Edge Function (`verify_jwt: false`)**
   - **Affected Infrastructure:** Supabase Edge Function `creator-api` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`) & legacy v0 tables (`creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` — `7` rows).
   - **Change:** Confirm whether any legacy `creator_pages` rows need archiving/migration to `bio_profiles`, export backup snapshot, disable/delete `creator-api` Edge Function (or enable JWT + deny unauthenticated access), and drop/lock unused public RPC triggers if unneeded.
   - **Dependencies:** User sign-off on `7` legacy `creator_pages` rows (`REGRESSION PROTECTION`).
   - **Acceptance Criteria:** Calling `functions/v1/creator-api` returns `404`/`401` and no `verify_jwt: false` service-role REST backdoor remains live.

3. **`P0-01` Fix 100x Admin Promotion Fixed-Amount Bug & Currency UI Mismatch**
   - **Affected Files:** `app/api/admin/promotions/route.ts:32`, `components/admin/admin-controls.tsx:258,263-264`, `app/admin/coupons/page.tsx`.
   - **Change:** Standardize whether admin inputs INR rupees or whole %, compute minor units unambiguously (`Math.round(Number(val) * 100)` once on server when UI says `(₹)` or `%`), reject mismatched floats/caps, and fix UI labels (`Fixed Amount (₹ INR)` instead of `Fixed Minor ($)`).
   - **Acceptance Criteria:** Creating a ₹200 fixed coupon stores `20000` paise (`200.00 INR`) in `promotions` and calculates exact ₹200 discount in `preview_coupon` (`015`).

4. **`P0-03` Reconcile Duplicate Free Plans, Fix `free_default` IG Entitlement Leak & Dedupe Overloaded RPC**
   - **Affected SQL (`Forward-Only Migration`):** Live `public.billing_plans` (`free` vs `free_default`), `project_workspace_entitlements` (`021:44-45,89-93`), and overloaded `reserve_coupon_for_checkout` functions.
   - **Change:** Forward-only migration unifying `free` / `free_default` keys cleanly, updating `project_workspace_entitlements` fallback so `ig_state := 'locked'` and `automation_monthly_action_quota := 0` during frozen IG scope, and dropping the stale overloaded `reserve_coupon_for_checkout` signature.
   - **Regression Risk:** Must migrate the `2` existing `workspace_entitlements` rows safely without breaking free Bio capabilities (`bio.max_links = 5`, `bio.max_gallery_items = 6`).
   - **Acceptance Criteria:** Newly provisioned workspaces receive `ig_state = 'locked'`; only one `reserve_coupon_for_checkout` signature exists; checkout tests verify exact plan entitlements.

5. **`P0-05` Fix Broken DPDP Export Table Name & `private_integrations` Schema Client Calls**
   - **Affected Files:** `app/api/account/export/route.ts:41`, `app/api/account/delete/route.ts:64-68`, `app/api/instagram/{connect,callback,disconnect}/route.ts`, `app/api/jobs/refresh-tokens/route.ts`.
   - **Change:** Query `subscriptions` instead of `workspace_subscriptions` in `export/route.ts`; switch all `db.from("private_integrations.instagram_credentials")` calls to `db.schema("private_integrations").from("instagram_credentials")` and propagate error checks on erasure.
   - **Acceptance Criteria:** `POST /api/account/export` returns real workspace subscription history; `POST /api/account/delete` deterministically deletes `private_integrations.instagram_credentials` row.

6. **`P0-02` Remediate `.env.local` Credential Exposure & Production Env Matrix**
   - **Affected Files/Env:** `Projects/Biolio/web/.env.local`, `.env.example`, Hosting Env Vars, `lib/server/bio/site-origin.ts`.
   - **Change:** Delete plaintext `ADMIN_SUPER_PASSWORD` & `ADMIN_SUPER_EMAIL` from `.env.local` (rotate master bootstrap password & scrypt hash); populate valid `NEXT_PUBLIC_SITE_URL`, `CRON_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET` in local/staging/prod securely; fix `instagram/connect:45-48` to forbid untrusted `Origin`/`Host` headers when `NEXT_PUBLIC_SITE_URL` is configured.
   - **Acceptance Criteria:** Zero plaintext credentials in env files; `/api/ready`, `/robots.txt`, `/sitemap.xml`, and cron endpoints operate cleanly.

---

## Phase 1 — Core Product Stabilization (Public Sites, Studio, Media, Blog, Analytics & Error UX)

1. **`P1-07` Fix Conditional Security Headers, RSC Prefetch SSL Failure & Hide `X-Powered-By`** (`next.config.ts:17,20,64-66`): Omit `upgrade-insecure-requests` & `Strict-Transport-Security` when serving `http://localhost` / non-HTTPS dev/local builds, and set `poweredByHeader: false`.
2. **`P1-11` Add Custom `not-found` & `error` Boundaries:** Create `app/not-found.tsx`, `app/error.tsx`, `app/global-error.tsx`, `app/[handle]/not-found.tsx`, `app/dashboard/{error,loading}.tsx`, and `app/admin/error.tsx`.
3. **`P1-05` Decide & Synchronize Template Scope (`17` vs `3`):** Either implement/activate the remaining planned templates cleanly from `bio_templates` + `design-tokens.ts` + `template-renderers.tsx` OR formally align PRD, `006`, DB `bio_templates`, and `tests/v6-audit-verification.test.mjs` around curated catalog (retaining `legacyIds` mapping for backwards compatibility).
4. **`P1-08` Upgrade Public Media Delivery & Explicit Moderation Check (`app/api/media/assets/[id]/route.ts`):** Add explicit `moderation_state` check alongside `is_published`, and issue versioned/CDN-cacheable signed URLs (or edge `Cache-Control` with version-token invalidation on unpublish/moderate) + responsive transformations (`w_`, `f_auto`, `q_auto`).
5. **`P1-10` Fix `blogPostId` Analytics & Tiptap Editor Image Picker:** Pass `blogPostId: post.id` in `app/[handle]/blog/[slug]/page.tsx:92-97`; wire `TiptapEditor` `addImage` to studio media library modal instead of invalid arbitrary-HTTPS `window.prompt`.
6. **`P1-09` Schedule `/api/jobs/purge` & Add Analytics Export (`bio.export_analytics`):** Add `/api/jobs/purge` cron to `vercel.json`; implement server-authorized CSV/JSON analytics export route gated by `bio.export_analytics`.
7. **`P2-01` / `P2-02` / `P2-03` / `P2-05` Public Hygiene & Alignment:** Remove Supabase project ref link (`ainjrwbmsndsypbblqqo.supabase.co`) from `components/marketing/footer.tsx:79-87`; align `robots.ts` & `sitemap.ts` canonical origin; remove discontinued NFC/card & stale paid-refund claims; standardize handle regex (`3-30`) & link HTTP/HTTPS handling across UI, API, and DB.
8. **`P3-01` / `P3-02` / `P3-03` A11y & Polish:** Associate explicit `id`/`name`/`htmlFor` on all auth/admin login inputs, bump mobile tap targets to `>=44px`, add marketing canonical links.

---

## Phase 2 — Commercial Readiness (Billing, Pricing, Razorpay & Subscriptions)

1. Unpause billing only after verifying Razorpay test-mode keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`), `P0-01`, `P0-03`, and `P1-02`.
2. Separate creator subscription cancellations cleanly out of `admin_audit_logs` (`021:623-634`, `P2-06`) into billing/workspace audit history; surface upcoming queued subscriptions clearly in `/dashboard/billing` UI.
3. Align `/pricing`, `/refunds`, and `/dashboard/billing` copy strictly to fixed-period prepaid renewals vs auto-debit mandates.
4. Execute isolated staging Razorpay webhook signature, replay, failure, checkout concurrency, coupon redemption, and refund tests.

---

## Phase 3 — Enterprise Administration & Security Hardening

1. **`P1-01`** Enforce `ADMIN_IP_ALLOWLIST` + verified `ip_hash`/`user_agent_hash` policy consistently in `getVerifiedAdminSession()`, `/api/admin/step-up`, and `/api/admin/mfa/*`, trusting only deployment-verified proxy IP headers.
2. **`P1-02`** Replace hardcoded `canRefund={false}` (`app/admin/billing/page.tsx:14`) with `actor.permissions.includes("billing.refund")`.
3. **`P1-03`** Seed `feature_flags` via forward-only migration so `/admin/flags` and killswitches operate live.
4. **`P1-06`** Fix `admin_get_health_snapshot` (`027:121-125`) to count `'dead_letter'` (and surface `'paused'`) instead of nonexistent `'failed'`.
5. **`P2-04`** Fix white-on-cream `text-white` headings in `app/admin/coupons/page.tsx:72` and `app/admin/flags/page.tsx:24`, normalize dark/light form styles in `admin-controls.tsx`.
6. **`P2-10` & Coverage Gaps:** Provision named admin operator accounts + enforce TOTP MFA (`admin_mfa_factors`) in production; evaluate adding `/admin/support` & `/admin/privacy` views for seeded `support_tickets` / `data_requests` tables.

---

## Phase 4 — Quality Assurance & Database Hygiene

1. **`P1-04` Reconcile Supabase Migration History & Regenerate Types (`P2-07`):** Create clean baseline reconciliation plan (`supabase migration repair` + forward-only SQL fixing `008`–`016` gap, `feature_flags`, free plans, and `P1-12` advisors: HIBP leaked password protection toggle, `citext` extension placement, `14` `auth_rls_initplan` wrapping `(select auth.uid())`, `3` overlapping permissive policy cleanup, duplicate index removal, and active FK indexes). Regenerate unified `database.types.ts` and strip `as never`/`as any` workarounds.
2. **`P2-08` Build Real Runtime Integration & E2E Test Suite:** Add Playwright end-to-end tests across isolated staging (signup -> onboarding -> studio save/publish -> blog/gallery/video -> public visitor inquiry -> `/r/[token]` click -> analytics -> DPDP export -> admin moderation/refund -> cross-tenant negative security tests + responsive checks at `320`, `375`, `390`, `430`, `768`, `1024`, `1280`, `1440`, `1920`). Update `devDependencies` (`eslint` / transitive `cross-spawn`, `minimatch`) cleanly to clear `pnpm audit`.
3. Archive/clean up dead sibling directories (`02-New-Implementation/`, `web-next-security-20261118/`) and retired `/api/admin/ops` stub (`P2-09`) with user confirmation.

---

## Phase 5 — Production Deployment

1. Configure isolated Production Supabase project (never sharing live production ref as local scratch), enable HIBP leaked password check, PITR backups, and verify Auth Redirect URLs & Site URL in Supabase Dashboard.
2. Configure production Vercel environment variables (`NEXT_PUBLIC_SITE_URL=https://biolio.site`, `CRON_SECRET`, rotated scrypt `ADMIN_PASSWORD_HASH`, strict `ADMIN_IP_ALLOWLIST`, Cloudinary & Razorpay keys if billing active).
3. Run clean `supabase db push` -> verify `schema_migrations` matches local -> deploy -> run read-only smoke verification (`/api/health`, `/api/ready`, `/robots.txt`, `/sitemap.xml`, `404` status check, published creator bio smoke, security headers).
4. Configure external error tracking (Sentry/Log drain) and uptime monitors.

---

## Phase 6 — Future Product Development (DO NOT BEGIN UNTIL BIO IS DEPLOYED & VERIFIED)

- Instagram Auto DM execution engine activation (`automationPaused` toggle review + Meta App Review + encrypted token hardening + `.schema("private_integrations")` fix already in Phase 0).
- Visual Automation Flow Builder & Audience CRM.
- Domain service refactoring (`lib/domain/*`) to expose clean, authorized MCP tools & AI creator assistance.
