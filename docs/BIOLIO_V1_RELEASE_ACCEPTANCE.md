# Biolio Bio V1.0 — Release Acceptance & Operational Handover

- **Release Candidate:** Biolio Bio V1.0 (`v1.0.0-rc1`, free creator pilot)
- **Target Launch:** December 10, 2026
- **Git Baseline Observed:** `7cf6373` (plus uncommitted local RC1 hardening in working tree; founder commits & pushes separately)
- **Latest Observed Local Verification Run:** `focused_fix_verify.txt` (`2026-12-07T20:29:31+05:30`) — **predates** the final local edits listed below
- **Current Decision:** **`LOCAL RELEASE CANDIDATE BLOCKED`** *(unverified post-fix verification run + pending full Stage 42 acceptance run `pnpm verify:full` and founder-gated external production setup)*

> **Honesty & Accuracy Note:** Only results directly observed in executed tool outputs, viewed screenshots, and source files appear below. Checks executed before subsequent local edits are marked with their exact timestamp; edits applied afterwards are marked **`IMPLEMENTED_NOT_VERIFIED`** until `pnpm verify:focused` and `pnpm verify:full` execute cleanly. Hosted inspection via MCP failed authentication (`supabase` MCP `Unauthorized` without `SUPABASE_ACCESS_TOKEN`, `supabase_mcp` `-32600` permission denied), so hosted Supabase ledger/config/Edge Function steps are marked **`EXTERNAL_CONFIGURATION_REQUIRED`**.

---

## 1. Release Readiness Classification

| Status | Meaning in This Report |
| --- | --- |
| `IMPLEMENTED_AND_VERIFIED` | Source implemented and exercised in an observed verification run (`focused_fix_verify.txt` at `20:29:31` or earlier verified screenshots/suites) without subsequent edits invalidating it. |
| `IMPLEMENTED_NOT_VERIFIED` | Local code or verification harness updated after `20:29:31`; requires `pnpm verify:focused` / `pnpm verify:full` execution by founder. |
| `EXTERNAL_CONFIGURATION_REQUIRED` | Hosted Supabase (`ainjrwbmsndsypbblqqo`), Vercel, Cloudinary, Google OAuth, or SMTP operation requiring founder credentials or explicit authorization. |
| `INTENTIONALLY_DEFERRED` | Out-of-scope / feature-frozen capability preserved safely in backend/schema but paused or excluded for Biolio Bio V1.0. |

---

## 2. Master Completeness Matrix

| Req # | Requirement Category | Status | Relevant Source Files & Notes |
| --- | --- | --- | --- |
| 4 | Product Definition & 3-Surface Separation | `IMPLEMENTED_AND_VERIFIED` | Public (`app/[handle]/page.tsx`, `app/page.tsx`), Creator (`app/dashboard/*`), Single-Admin (`app/admin/*`); `proxy.ts` + server guards enforce separation. |
| 5–6 | Supabase Database, Schema Constraints & Tenant Isolation | `IMPLEMENTED_AND_VERIFIED` | Verified in `tests/phase01-hardening.test.mjs`, `tests/phase02-auth.test.mjs`, `tests/batch01-consolidation-media.test.mjs`; must re-verify on clean `supabase db reset` via `pnpm verify:full` (`sql_suites` + `data_api`). |
| 7 | Environment & Configuration Contract | `IMPLEMENTED_AND_VERIFIED` | `lib/server/config/env.ts`, `.env.example`, `tests/phase01-hardening.test.mjs` scrypt `$` escaping & missing optional key safety verified (`exit=0` at `20:29:31`); prod env values require founder check in Vercel/Supabase. |
| 8 | Creator Authentication (Email/Password, Google OAuth, Recovery, Rate Limits) | `IMPLEMENTED_NOT_VERIFIED` | Core auth flow (`app/signin/page.tsx`, `app/signup/page.tsx`, `app/forgot-password/page.tsx`, `app/auth/callback/route.ts`, `app/api/auth/*`, `lib/server/auth/recovery-token.ts`) passed Steps 1–7 in `verify_auth_e2e` at `20:29:31`. Added post-`20:29` `useSyncExternalStore` hydration gating + `method="post"` on login/signup forms to block pre-hydration `GET ?email=&password=` leaks. |
| 9 | Account Lifecycle (Export, Closure, Lease Fencing, Reconcile) | `IMPLEMENTED_AND_VERIFIED` | `app/api/account/export/route.ts`, `app/api/account/delete/route.ts`, `lib/server/account/erase.ts`, `app/api/jobs/reconcile/route.ts` verified in `verify_auth_e2e` Steps 8 & 8b (`20:29:31`) and `tests/phase02-auth.test.mjs`. |
| 10 | Creator Onboarding & Single Personal Workspace | `IMPLEMENTED_AND_VERIFIED` | `app/onboarding/page.tsx`, `app/onboarding/onboarding-form.tsx` passed `verify_auth_e2e` Steps 4 & 5b (`20:29:31`). |
| 11 | Public Marketing Website & Feature-Freeze Copy | `IMPLEMENTED_AND_VERIFIED` | `app/pricing/page.tsx`, `app/faq/page.tsx`, `app/contact/page.tsx`, `app/privacy/page.tsx`, `app/terms/page.tsx`, `app/refunds/page.tsx`, `components/marketing/{header,footer}.tsx`, `app/automation/page.tsx` (redirects to `/bio`). Legacy `Tokyo Cyber`/`Brutalist Raw` internal names replaced with `Night Signal`/`Sticker Club` in active creator UI. |
| 12 | Creator Dashboard | `IMPLEMENTED_NOT_VERIFIED` | `app/dashboard/page.tsx` (`CopyWebsiteButton`, error banner, moderation guard, onboarding checklist), `app/dashboard/layout.tsx` (`robots: noindex`), `app/dashboard/billing/page.tsx` (post-`20:29` removal of nested `<main>` + viewport padding added). |
| 13–14 | Website Studio, Atomic Persistence & Optimistic Locking | `IMPLEMENTED_AND_VERIFIED` | `lib/server/bio/studio.ts`, `app/api/bio/studio/route.ts`, `components/bio/draft-preview-frame.tsx`; `save_bio_studio` concurrency, media ownership validation & `verify_batch02_product_e2e` Steps 1–4 passed (`20:29:31`). |
| 15 | Three Creator Templates (`sunday-studio`, `tokyo-cyber`, `brutalist-raw`) | `IMPLEMENTED_AND_VERIFIED` | Branded as **Sunday Studio**, **Night Signal**, and **Sticker Club**. Verified visually and via Playwright across 360/390/768/1024/1440px in `verify_batch02_product_e2e` Step 4 (`20:29:31`) and inspected PNG screenshots. |
| 16–17 | Publication Snapshots, Public Portfolio, Project/Article Routes, `/r/[token]` | `IMPLEMENTED_NOT_VERIFIED` | `lib/server/bio/public.ts`, `components/bio/portfolio-site.tsx`, `app/[handle]/page.tsx`, `app/[handle]/work/[id]/page.tsx`, `app/[handle]/blog/[slug]/page.tsx`, `app/r/[token]/route.ts`. Step 5 of `verify_batch02_product_e2e` stopped on `#inquiry-budget` selector (`.fill` on `<select>` -> fixed to `.selectOption`); re-run required to confirm full Step 5–7 completion. |
| 18 | Journal & Tiptap CMS | `IMPLEMENTED_AND_VERIFIED` | `components/blog/tiptap-editor.tsx`, `lib/server/blog/tiptap-server.ts`, `app/dashboard/content/page.tsx`; verified in `verify_batch02_product_e2e` Step 3 (`20:29:31`) and `tests/v6-audit-verification.test.mjs`. |
| 19–21 | Cloudinary Media Architecture, Library & Deletion Concurrency | `IMPLEMENTED_NOT_VERIFIED` | `app/api/media/cloudinary/{sign,finalize}/route.ts`, `app/api/media/{assets/[id],library}/route.ts`, `lib/server/media/{cloudinary,library,purge}.ts`, `app/api/jobs/purge/route.ts`. `verify_media_concurrency` passed (`exit=0` at `20:29:31`); `purge.ts` TypeScript union generics fixed and re-verified (`typecheck exit=0` at `20:29:31`), pending full `pnpm verify:full` (`bio_media_e2e` + deadline unit check). |
| 22 | Business Inquiries (`contact` form + creator inbox) | `IMPLEMENTED_NOT_VERIFIED` | `app/api/bio/contact/route.ts`, `app/api/bio/inquiries/route.ts`, `app/dashboard/inquiries/page.tsx`, `components/bio/public-contact-form.tsx`. DB search >500 rows & mobile toggle implemented; E2E Steps 5–6 awaiting re-run after `#inquiry-budget` `selectOption` fix. |
| 23 | Real Privacy-Preserving Analytics | `IMPLEMENTED_NOT_VERIFIED` | `lib/server/analytics/record.ts`, `app/dashboard/analytics/page.tsx`, `app/r/[token]/route.ts`; E2E Step 6 check awaiting `batch02_product_e2e` completion. |
| 24 | SEO, Robots, Sitemap & JSON-LD | `IMPLEMENTED_AND_VERIFIED` | `lib/seo-jsonld.ts`, `app/sitemap.ts`, `app/robots.ts`, `app/[handle]/**`, `noindex` on `/dashboard` & `/admin`; verified by `tests/batch02-product-experience.test.mjs`. |
| 25–26 | Single-Founder Admin Auth & Operations Console | `IMPLEMENTED_NOT_VERIFIED` | `lib/admin-auth.ts`, `app/admin/**`, `app/api/admin/**` (DB search + 50-row pagination on users/workspaces/moderation/audit). Step 9 login/step-up passed (`20:29:31`); Step 9b fixed (`bio_links` `sort_order -> position` + hydration/networkidle waits), awaiting `verify-auth-e2e.mjs` re-run. |
| 27–30 | API Integrity, Security Invariants, Observability & Cron Jobs | `IMPLEMENTED_NOT_VERIFIED` | `app/api/health/route.ts`, `app/api/ready/route.ts`, `vercel.json`, `app/api/jobs/{purge,reconcile,refresh-tokens,drain}/route.ts`. Added post-`20:29` `verifyCronAuth`-before-paused fix on `refresh-tokens` & `drain`; awaiting full E2E/unit re-run. |
| 31–33 | Code Cleanup, Responsive Design (360–1440px), Accessibility & Practical Performance | `IMPLEMENTED_NOT_VERIFIED` | Mobile overflow/landmarks/contrast/toolbar touch sizing inspected in generated PNG screenshots (`360/390/1440px`); `app/dashboard/billing/page.tsx` nested `<main>` fixed post-`20:29`. |
| 34–35 | Feature Freeze (Instagram Auto DM, New Payments, AI, MCP, Cards/NFC, Multi-Admin/Teams/MFA) | `INTENTIONALLY_DEFERRED` | `lib/creator-pilot.ts` keeps `automationPaused: true`, `salesPaused: true`; historical billing & DB schemas preserved without exposing live triggers. |
| 36–37 | Hosted Supabase Reconciliation & Legacy `creator-api` Edge Function | `EXTERNAL_CONFIGURATION_REQUIRED` | Local repo has no `supabase/functions/creator-api/`; hosted `ainjrwbmsndsypbblqqo` MCP calls returned `Unauthorized` / permission error. Requires founder-run inspection & approval before mutation. |
| 38 | Production Hosting Integration (Supabase / Cloudinary / Vercel) | `EXTERNAL_CONFIGURATION_REQUIRED` | Production env vars, Google OAuth, custom SMTP, hosted bootstrap, live cron invocations, and production smoke checks require founder execution. |
| 39–42 | Repo Verification Entry Point & Complete Acceptance Suite | `IMPLEMENTED_NOT_VERIFIED` | Added `scripts/verify-release.ps1` (`verify:focused`, `verify:browser`, `verify:full`) + `.verify-artifacts/` in `.gitignore`. Must be executed cleanly after all final edits. |

---

## 3. Defects Fixed & Remaining Changes in Working Tree

1. **Media Concurrency & Bounded Purge Budget ([cloudinary.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/media/cloudinary.ts), [purge.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/media/purge.ts), [purge/route.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/purge/route.ts)):**
   - Added retry backoff (`maxAttempts = 4` for live `fetch`) covering Cloudinary `420`/`429`/`>=500` & network errors with concurrency 4, overall `22_000ms` execution budget with skipped claim release, and explicit `IntentPurgeOutcome` / `PendingDeleteRetryOutcome` union generics fixing `tsc` errors.
2. **Pre-Hydration Credential Leak Protection ([signin/page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/signin/page.tsx), [signup/page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/signup/page.tsx), [admin/login/page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/admin/login/page.tsx)):**
   - Added `useSyncExternalStore` hydration gating on submit buttons and `method="post"` on creator auth forms after observing `GET /signin?email=...&password=...` in dev logs.
3. **Cron Fail-Closed Auth Order ([refresh-tokens/route.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/refresh-tokens/route.ts), [drain/route.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/drain/route.ts)):**
   - Verified `CRON_SECRET` (`401 UNAUTHENTICATED`) before returning `409 FEATURE_PAUSED`.
4. **Creator Dashboard, Inquiries, Templates, SEO & Admin Ops Polish:**
   - Removed synchronous `setState` in `useEffect` (fixing ESLint), replaced truncated 500-row client inquiry search with DB-side `.or()` ILIKE search + pagination (`app/api/bio/inquiries/route.ts`, `lib/search-term.ts`), fixed literal `&bull;`, added mobile back toggle, fixed template names (`Night Signal`, `Sticker Club`), added JSON-LD (`lib/seo-jsonld.ts`), fixed nested `<main>` landmarks (`app/dashboard/media/page.tsx`, `app/dashboard/billing/page.tsx`), fixed iframe body font class forwarding (`draft-preview-frame.tsx`), lowered mobile `.name` floors in `template-renderers.module.css`, and added DB search + 50-row pagination across admin users/workspaces/moderation/audit + `noindex` on `/admin`.
5. **Deterministic E2E & Repo-Owned Verification Runner ([verify-release.ps1](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-release.ps1), [package.json](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/package.json), [.gitignore](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/.gitignore), [verify-batch02-product-e2e.mjs](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-batch02-product-e2e.mjs), [verify-auth-e2e.mjs](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-auth-e2e.mjs)):**
   - Consolidated focused/browser/full verification into `pnpm verify:focused`, `pnpm verify:browser`, and `pnpm verify:full`; fixed `#inquiry-budget` `<selectOption>`, `15000ms` Cloudinary image wait, and Step 9b `bio_links.position` fixture column.

---

## 4. Verification Execution Ledger

### Observed Historical Baseline (`focused_fix_verify.txt` — `2026-12-07T20:29:31+05:30`, Stale vs Later Edits)
| Check | Exit Code / Result | Notes |
| --- | --- | --- |
| `pnpm lint` (`targeted_lint`) | `exit=0` (PASS at `20:29`) | Needs re-run after post-`20:29` edits. |
| `pnpm typecheck` | `exit=0` (PASS at `20:29`) | Needs re-run after post-`20:29` edits. |
| `pnpm test` | `exit=0` (`85/85` PASS at `20:29`) | Needs re-run after post-`20:29` edits. |
| `verify_media_concurrency` | `exit=0` (PASS at `20:29`) | Needs re-run under `verify:full`. |
| `verify_batch02_product_e2e` | `exit=1` (FAIL at `20:29`) | Steps 0–4 passed (all 3 templates x 5 viewports); Step 5 failed on `#inquiry-budget` `.fill()` -> fixed to `selectOption()`. |
| `verify_auth_e2e` | `exit=1` (FAIL at `20:29`) | Steps 1–9 passed; Step 9b timed out clicking `/signin` pre-hydration -> fixed in page + test waits. |

### Pending Mandatory Acceptance Run (`pnpm verify:full` — **NOT YET EXECUTED**)
Run in PowerShell against local Docker + Supabase to populate verified exit codes & durations:
1. `pnpm verify:focused` *(fast focused sanity check reusing running local Supabase)*
2. `pnpm verify:full` *(all 12 release gates: `lint`, `typecheck`, `unit_tests`, `audit`, `sql_suites` after clean `supabase db reset`, `build`, `prod_smoke` on `:3100`, `data_api`, `auth_e2e`, `bio_media_e2e`, `media_concurrency`, `batch02_product_e2e`)*

---

## 5. Remaining Critical Blockers

1. **Local Runtime Verification Not Re-Executed Post-Edit (Blocking `LOCAL RELEASE CANDIDATE READY`):** `pnpm verify:focused` and `pnpm verify:full` must execute cleanly with zero failures (`exit=0`).
2. **Hosted Supabase Ledger Reconciliation (`ainjrwbmsndsypbblqqo`) (Blocking `PRODUCTION RELEASE READY`):** Local MCP lacked PAT credentials; hosted vs repository migrations and legacy `creator-api` Edge Function disposition are uninspected and founder-gated.
3. **Production Hosted Configuration & Pilot Smoke Test (Blocking `PRODUCTION RELEASE READY`):** Vercel env vars, canonical origin, Supabase Auth redirect allowlist / Google OAuth / SMTP, Cloudinary prod secrets, Founder Admin bootstrap, and hosted smoke tests are founder-controlled.

---

## 6. Deferred Post-Launch Improvements (`INTENTIONALLY_DEFERRED`)

- Instagram Auto DM connection flow, Meta App Review/webhooks, `/api/jobs/drain` & `/api/jobs/refresh-tokens` activation.
- Paid plan checkout & recurring Razorpay billing activation.
- Additional bio templates, multi-admin RBAC, mandatory TOTP MFA, teams/organizations, AI features, MCP features, Biolio Card / NFC, and drag-and-drop page builders.

---

## 7. Founder Action Checklist (Production & External Ops)

> **Do NOT execute hosted mutations, `supabase db push`, or Edge Function deletion until inspection + backup + recovery verification complete and founder approves.**

### A. Hosted Supabase Inspection, Backup, Reconciliation & Legacy `creator-api` (`ainjrwbmsndsypbblqqo`)
- **Authorized Target Lock:** Project ref `ainjrwbmsndsypbblqqo` (`name=linksy`, `org=tsvieefitcgnhwistbmq`, URL `https://ainjrwbmsndsypbblqqo.supabase.co`). **Never** select, link, or mutate unrelated projects (e.g. `gwemtoyfzhzbkolfggpf`, `uvqmqruezufgbinzpvgd`).
- **CLI Account / Org Preflight (`pnpm supabase:inspect` -> `scripts/supabase-remote.ps1`):**
  1. Fails closed if `Env:SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_*`, `SUPABASE_DB_URL`, or `supabase/.temp/project-ref` points outside `ainjrwbmsndsypbblqqo`, or if `supabase projects list -o json` cannot see `ainjrwbmsndsypbblqqo` under org `tsvieefitcgnhwistbmq`.
  2. If `projects list` shows only unrelated projects (`gwemtoyfzhzbkolfggpf`, `uvqmqruezufgbinzpvgd`), clear any stale `Env:SUPABASE_ACCESS_TOKEN` override (checking both `Process` and `User` scope printed by `pnpm supabase:inspect`) and re-authenticate with the account owning org `tsvieefitcgnhwistbmq`:
     ```powershell
     Remove-Item Env:SUPABASE_ACCESS_TOKEN -ErrorAction SilentlyContinue
     # Also run if User-scoped override is reported:
     # [Environment]::SetEnvironmentVariable("SUPABASE_ACCESS_TOKEN", $null, "User")
     npx --yes supabase logout
     npx --yes supabase login
     powershell -NoProfile -ExecutionPolicy Bypass -File scripts/supabase-remote.ps1 -Action inspect -LinkIfAuthorized
     ```
1. **Read-Only Ledger & Function Inspection (Supabase CLI v3 `--remote` syntax):**
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/supabase-remote.ps1 -Action inspect -LinkIfAuthorized
   npx --yes supabase migration list --remote
   npx --yes supabase functions list --project-ref ainjrwbmsndsypbblqqo
   ```
   In Supabase Dashboard SQL Editor (read-only), verify key objects & functions exist cleanly (`pg_proc` for `save_bio_studio`, `change_bio_publication`, `begin_media_asset_retirement`, `complete_media_asset_retirement`, `claim_stale_media_upload_intents`, `public_get_bio`, `get_bio_analytics`, `admin_set_bio_moderation`, plus `uidx_admin_user_roles_single_active`).
2. **Mandatory Pre-Mutation Logical Backup & Recovery Verification (CLI v3 `--remote`):**
   ```powershell
   npx --yes supabase db dump --remote --role-only -f biolio_prod_roles_backup.sql
   npx --yes supabase db dump --remote -f biolio_prod_schema_data_backup.sql
   ```
   Verify restore integrity into a temporary scratch local database/container **before** repairing any hosted migration ledger (`psql ... -v ON_ERROR_STOP=1 -f biolio_prod_schema_data_backup.sql` and confirm row counts match).
3. **Controlled Migration Reconciliation (Founder-Approved Only, CLI v3 `--remote`):**
   - Compare `npx --yes supabase migration list --remote` against `supabase/migrations/` filenames (`016_...`, `017_...`, `019_...`, `020_...`, `20261203153000_phase01_reconcile_and_hardening.sql`, `20261204150000_...`, `20261204180000_...`, `20261206010000_batch01_media_retirement_and_cleanup.sql`, etc.).
   - Repair history **only** for migrations proven 100% semantically present in live DDL (`npx --yes supabase migration repair --status applied <version> --remote`), then dry-run & apply genuinely missing additive migrations (`npx --yes supabase db push --dry-run --remote` first, review SQL diff, then `npx --yes supabase db push --remote`). Never execute `db reset --remote`.
4. **Legacy `creator-api` Edge Function Audit & Safe Disposition:**
   - Confirmed absent from local Next.js repo (`app/`, `lib/`, `supabase/functions/creator-api/` does not exist).
   - Check Supabase Dashboard -> Edge Functions -> `creator-api` invocation logs over the last 30 days.
   - If invocations = 0 (or legacy unused): remove traffic / retire with `npx supabase functions delete creator-api --project-ref ainjrwbmsndsypbblqqo` after archiving its source/bundle cleanly; if any external consumer still calls it, restrict/deprecate before deleting.
5. **Founder Super-Admin Bootstrap:**
   - Generate production hash with literal scrypt format (`ADMIN_PASSWORD_HASH`), escaping `$` as `\$` only if stored inside `.env*`; ensure `ADMIN_EMAIL` matches the single active row in `public.admin_user_roles`.

### B. Supabase Auth, Email & Backups
- **Authentication -> URL Configuration:** Site URL = `https://www.biolio.site`; Redirect URLs allowlist = `https://www.biolio.site/auth/callback` and `https://biolio.site/auth/callback` (exact hosts; no wildcard `*` preview hosts on prod).
- **Providers -> Google:** Enable Google provider with production Client ID/Secret; Authorized redirect URI in Google Cloud Console = `https://ainjrwbmsndsypbblqqo.supabase.co/auth/v1/callback`.
- **Emails:** Configure custom production SMTP (default Supabase mailer has strict hourly limits unsuitable for public launch) + verify Confirmation & Recovery email templates point to `/auth/callback`.
- **Backups:** Confirm automated daily backups (and PITR if Pro+) are active in Supabase Project Settings -> Database -> Backups.

### C. Cloudinary Configuration
- Verify production credentials (`CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`) are configured in Vercel.
- Verify production namespace (`CLOUDINARY_FOLDER_PREFIX` unset or `biolio/workspaces` — never `biolio-e2e-test/workspaces`).
- Confirm `authenticated` delivery type assets do not auto-switch to unsigned uploads and test upload -> finalize -> replace -> delete.

### D. Vercel Hosting, Domain, Crons & Rollback
- **Domains:** Primary canonical domain `https://www.biolio.site` (with `biolio.site` apex redirect configured consistently with `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `VERCEL_PROJECT_PRODUCTION_URL`, and `CREATOR_AUTH_ORIGINS`).
- **Required Env Vars (Production):** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `CREATOR_AUTH_ORIGINS`, `CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `ADMIN_SESSION_SECRET`, `ADMIN_SESSION_EPOCH`, `ADMIN_IP_ALLOWLIST` (if restricting operator IP), `CRON_SECRET`, `VISITOR_HASH_SALT`, `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET`, `COUPON_HASH_PEPPER`.
- **Hosting Plan & Function Limits:** Pro plan recommended if `/api/jobs/purge` (bounded 22s deadline in code, `/api/jobs/purge/route.ts`) or `/api/media/assets/[id]` needs >10s serverless timeout; Vercel Hobby caps function execution at 10s (`maxDuration`).
- **Cron Schedules:** [vercel.json](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/vercel.json) executes `GET /api/jobs/reconcile` (`0 2 * * *`) and `GET /api/jobs/purge` (`0 3 * * *`) using `Authorization: Bearer $CRON_SECRET`.

---

## 8. Deployment & Rollback Sequence

1. Run local full verification (`pnpm verify:full`) and inspect `.verify-artifacts/verify-full.txt` (`exit=0` on all 12 gates).
2. Inspect `git status` & `git diff` ensuring zero `.env*` secrets, dumps, or `.verify-artifacts/` files are tracked.
3. Commit and push to `main`; wait for GitHub Actions CI + Vercel build.
4. Execute approved hosted Supabase backup + migration reconciliation + Vercel prod deploy.
5. Run **Hosted Pilot Smoke Checklist** (registered pilot account, email confirmation, Google OAuth, handle/template onboarding, media upload, Studio save, preview, publish, incognito visitor browse of `/[handle]`, `/work/[id]`, `/blog/[slug]`, `/r/[token]`, contact inquiry submission, real analytics increment, founder `/admin/login` + moderation + audit verify, then unpublish/cleanup pilot test artifacts cleanly).
6. **Application Rollback:** Re-promote previous healthy Vercel deployment immediately via Vercel Dashboard -> Deployments -> Instant Rollback (keep backward-compatible additive SQL migrations; forward-fix or restore from `biolio_prod_schema_data_backup.sql` only for destructive DB regressions).

---

## 9. Final Release Decision

**Current Conclusion: `LOCAL RELEASE CANDIDATE BLOCKED`**

- **Blocker to `LOCAL RELEASE CANDIDATE READY`:** Re-running `pnpm verify:focused` and `pnpm verify:full` on the final working tree and recording passing exit codes + durations in Section 4 above.
- **Blockers to `PRODUCTION RELEASE READY`:** Founder-controlled hosted Supabase ledger inspection/reconciliation, Vercel/Cloudinary/Supabase Auth configuration checks, and hosted pilot smoke testing.
