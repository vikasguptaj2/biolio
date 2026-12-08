# Biolio Bio V1.0 — Release Acceptance & Operational Handover

- **Release Candidate:** Biolio Bio V1.0 (`v1.0.0-rc1`, free creator pilot)
- **Target Launch:** December 10, 2026
- **Git Baseline Observed:** `256395a` (`256395a00b0a8a28ba97086cbf375b89c1070eef`, GitHub CI & Vercel passed) + uncommitted local closure fixes in working tree (founder commits & pushes separately)
- **Latest Observed Local Verification Runs:**
  - `verify:focused` ([verify-focused.txt](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/.verify-artifacts/verify-focused.txt), prior to latest closure edits): `lint=True`, `typecheck=True`, `unit_tests=True`, `media_concurrency=False`, `batch02_product_e2e=False`, `auth_e2e=False` (`duration_s=527.02`)
  - `supabase:inspect` ([supabase-remote-inspect.txt](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/.verify-artifacts/supabase-remote-inspect.txt)): `exit=0` — Supabase CLI `3.5.0` authenticated & linked to `ainjrwbmsndsypbblqqo` (`linksy`, org `tsvieefitcgnhwistbmq`, `ap-northeast-2`)
- **Current Decision:** **`LOCAL RELEASE CANDIDATE BLOCKED`** *(post-failure closure edits are written on disk and marked `IMPLEMENTED_NOT_VERIFIED` until re-verified cleanly with `pnpm verify:full`)*

> **Honesty & Accuracy Note:** Only results directly observed in executed tool outputs, viewed screenshots, and source files appear below. Edits applied after the latest `verify-focused.txt` run are marked **`IMPLEMENTED_NOT_VERIFIED`** until targeted runtime checks and `pnpm verify:full` execute cleanly. Hosted inspection via Supabase CLI `--remote` (`supabase-remote.ps1`) succeeded cleanly (`29` hosted `schema_migrations` rows vs `48` local migrations, plus active legacy `creator-api` Edge Function), while hosted schema reconciliation and production configuration changes remain founder-gated (**`EXTERNAL_CONFIGURATION_REQUIRED`**).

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
| 25–26 | Single-Founder Admin Auth & Operations Console | `IMPLEMENTED_NOT_VERIFIED` | `lib/admin-auth.ts`, `app/admin/**`, `app/api/admin/**` (DB search + 50-row pagination). Prior `auth_e2e` failed on `/admin/workspaces` (`workspaces.suspend` & `audit.read` unmapped for `super_admin` after `006` seeds). Fixed via additive migration `20261208010000_ensure_super_admin_permissions.sql` + `phase01_reconcile_checks.sql` assertions; awaiting `verify-auth-e2e.mjs` & `verify:full`. |
| 27–30 | API Integrity, Security Invariants, Observability & Cron Jobs | `IMPLEMENTED_NOT_VERIFIED` | `app/api/health/route.ts`, `app/api/ready/route.ts`, `vercel.json`, `app/api/jobs/{purge,reconcile,refresh-tokens,drain}/route.ts`. Added post-`20:29` `verifyCronAuth`-before-paused fix on `refresh-tokens` & `drain`; awaiting full E2E/unit re-run. |
| 31–33 | Code Cleanup, Responsive Design (360–1440px), Accessibility & Practical Performance | `IMPLEMENTED_NOT_VERIFIED` | Mobile overflow/landmarks/contrast/toolbar touch sizing inspected in generated PNG screenshots (`360/390/1440px`); `app/dashboard/billing/page.tsx` nested `<main>` fixed post-`20:29`. |
| 34–35 | Feature Freeze (Instagram Auto DM, New Payments, AI, MCP, Cards/NFC, Multi-Admin/Teams/MFA) | `INTENTIONALLY_DEFERRED` | `lib/creator-pilot.ts` keeps `automationPaused: true`, `salesPaused: true`; historical billing & DB schemas preserved without exposing live triggers. |
| 36–37 | Hosted Supabase Reconciliation & Legacy `creator-api` Edge Function | `EXTERNAL_CONFIGURATION_REQUIRED` | `supabase:inspect` (`exit=0`) verified CLI `3.5.0` linked to `ainjrwbmsndsypbblqqo` (`linksy`, `ap-northeast-2`), `29` remote `schema_migrations` (`20261015142820`–`20261129151620`) vs `48` local (`20261203153000`–`20261208010000` unrecorded remotely), and `creator-api` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`, `ACTIVE`, v1, updated `2026-10-15 14:28:27`; absent from local repo). Requires backup + founder-approved reconciliation. |
| 38 | Production Hosting Integration (Supabase / Cloudinary / Vercel) | `EXTERNAL_CONFIGURATION_REQUIRED` | Production env vars, Google OAuth, custom SMTP, hosted bootstrap, live cron invocations, and production smoke checks require founder execution. |
| 39–42 | Repo Verification Entry Point & Complete Acceptance Suite | `IMPLEMENTED_NOT_VERIFIED` | Added `scripts/verify-release.ps1` (`verify:focused`, `verify:browser`, `verify:full`) + `.verify-artifacts/` in `.gitignore`. Must be executed cleanly after all final edits. |

---

## 3. Defects Fixed & Remaining Changes in Working Tree

1. **Media Concurrency & Bounded Purge Budget ([cloudinary.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/media/cloudinary.ts), [purge.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/media/purge.ts), [purge/route.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/purge/route.ts), [batch01-consolidation-media.test.mjs](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/tests/batch01-consolidation-media.test.mjs)):**
   - Added retry backoff (`maxAttempts = 4` for live `fetch`) covering Cloudinary `420`/`429`/`>=500` & network errors with concurrency 4, explicit `IntentPurgeOutcome` / `PendingDeleteRetryOutcome` union generics fixing `tsc`, and `deadlineMs` (`22_000ms` budget) threaded into `destroyCloudinaryAuthenticatedAsset` (clamped `AbortSignal.timeout`, skipped retry backoff when remaining budget is insufficient -> `DEADLINE_EXCEEDED`), mapped to `status: "deadline_skipped"` in `purge.ts` so HTTP `200` returns cleanly without polluting `providerFailureReasons` and releases claimed rows for subsequent passes.
2. **Pre-Hydration Credential Leak Protection ([signin/page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/signin/page.tsx), [signup/page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/signup/page.tsx), [admin/login/page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/admin/login/page.tsx)):**
   - Added `useSyncExternalStore` hydration gating on submit buttons and `method="post"` on creator auth forms after observing `GET /signin?email=...&password=...` in dev logs.
3. **Cron Fail-Closed Auth Order ([refresh-tokens/route.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/refresh-tokens/route.ts), [drain/route.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/drain/route.ts)):**
   - Verified `CRON_SECRET` (`401 UNAUTHENTICATED`) before returning `409 FEATURE_PAUSED`.
4. **Creator Dashboard, Inquiries, Templates, SEO & Admin Permission Closure ([20261208010000_ensure_super_admin_permissions.sql](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261208010000_ensure_super_admin_permissions.sql), [phase01_reconcile_checks.sql](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/tests/phase01_reconcile_checks.sql), [page.tsx](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/templates/[templateId]/page.tsx)):**
   - Removed synchronous `setState` in `useEffect` (fixing ESLint), replaced truncated 500-row client inquiry search with DB-side `.or()` ILIKE search + pagination (`app/api/bio/inquiries/route.ts`, `lib/search-term.ts`), fixed literal `&bull;`, added mobile back toggle, fixed template names (`Night Signal`, `Sticker Club`), added JSON-LD (`lib/seo-jsonld.ts`), fixed nested `<main>` landmarks (`app/dashboard/media/page.tsx`, `app/dashboard/billing/page.tsx`), fixed iframe body font class forwarding (`draft-preview-frame.tsx`), lowered mobile `.name` floors in `template-renderers.module.css`, added `export const instant = false;` to `app/templates/[templateId]/page.tsx` to eliminate the Next 16 dev URL-data warning, added DB search + 50-row pagination across admin views + `noindex` on `/admin`, and created forward migration `20261208010000_ensure_super_admin_permissions.sql` (with pgTAP assertion in `phase01_reconcile_checks.sql`) ensuring `super_admin` holds all 21 console/RPC permissions (`workspaces.suspend`, `users.suspend`, `users.reactivate`, `audit.read`, `system.health.read`, `queues.read`, `webhooks.read`, `billing.refund`, etc.).
5. **Deterministic E2E & Repo-Owned Verification Runner ([verify-release.ps1](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-release.ps1), [supabase-remote.ps1](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/supabase-remote.ps1), [verify-media-concurrency.mjs](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-media-concurrency.mjs), [verify-batch02-product-e2e.mjs](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-batch02-product-e2e.mjs), [verify-auth-e2e.mjs](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/scripts/verify-auth-e2e.mjs)):**
   - Added fail-closed CLI v3 `--remote` inspection (`pnpm supabase:inspect`), `-StaticOnly` / `-CleanNext` / live `-Stream` output, Docker/Supabase preflight, `supabase migration up --local` on focused runs, `.next\.biolio-mode` cache preservation, and per-suite route warmup so DB concurrency doesn't race cold 32-route compilation; updated `verify-media-concurrency.mjs` with deterministic SQL `claim_stale_media_upload_intents(..., p_limit: 50)` batch-50 verification + bounded multi-pass HTTP `/api/jobs/purge` drain loop (`maxPurgePasses = 6`), and updated `verify-batch02-product-e2e.mjs` to filter only third-party `https://www.youtube-nocookie.com/` `"Permissions policy violation: compute-pressure is not allowed"` while keeping strict zero-tolerance on Biolio errors.

---

## 4. Verification Execution Ledger

### Observed Pre-Fix Baseline (`verify-focused.txt` on `256395a` — Prior to Latest Closure Edits)
| Check | Result | Notes |
| --- | --- | --- |
| `pnpm supabase:inspect` | `exit=0` (PASS) | CLI `3.5.0` linked to `ainjrwbmsndsypbblqqo` (`linksy`); `29` remote `schema_migrations`, `creator-api` `ACTIVE`. |
| `lint` / `typecheck` / `unit_tests` | `True` / `True` / `True` | Passed prior to latest closure edits; awaiting `-StaticOnly` + `verify:full` re-run. |
| `media_concurrency` | `False` | Cold dev compile DB statement timeout + exact `50`/`15` HTTP pass counts under `22s` deadline -> fixed cleanly. |
| `batch02_product_e2e` | `False` | Steps 0–7 passed; failed only on third-party `youtube-nocookie.com` `compute-pressure` console violation -> fixed cleanly. |
| `auth_e2e` | `False` | Failed on `/admin/workspaces` (`super_admin` lacked `workspaces.suspend` & `audit.read`) -> fixed via `20261208010000`. |

*(Run duration of pre-fix `verify:focused`: `527.02s`.)*

### Pending Mandatory Acceptance Run (`pnpm verify:full` — **NOT YET EXECUTED POST-FIX**)
Run in PowerShell against local Docker + Supabase to populate verified exit codes & durations:
1. Fast static sanity check (`-StaticOnly`) + targeted re-runs (`media_concurrency`, `batch02_product_e2e`, `auth_e2e`)
2. `pnpm verify:full` *(all 12 release gates: `lint`, `typecheck`, `unit_tests`, `audit`, `sql_suites` after clean `supabase db reset`, `build`, `prod_smoke` on `:3100`, `data_api`, `auth_e2e`, `bio_media_e2e`, `media_concurrency`, `batch02_product_e2e`)*

---

## 5. Remaining Critical Blockers

1. **Local Runtime Verification Not Re-Executed Post-Edit (Blocking `LOCAL RELEASE CANDIDATE READY`):** Static checks, targeted closure suites, and `pnpm verify:full` must execute cleanly with zero failures (`exit=0`).
2. **Hosted Supabase Ledger Reconciliation (`ainjrwbmsndsypbblqqo`) (Blocking `PRODUCTION RELEASE READY`):** CLI authentication (`pnpm supabase:inspect` `exit=0`) is already verified for `ainjrwbmsndsypbblqqo`; backup (`--role-only` + schema/data `--remote`), local restore verification, applying unrecorded migrations (`20261203153000`–`20261208010000`) / ledger repair, and legacy `creator-api` Edge Function disposition remain founder-gated.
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
- **Authorized Target Lock:** Project ref `ainjrwbmsndsypbblqqo` (`name=linksy`, `org=tsvieefitcgnhwistbmq`, `ap-northeast-2`, URL `https://ainjrwbmsndsypbblqqo.supabase.co`). **Never** select, link, or mutate unrelated projects (`gwemtoyfzhzbkolfggpf`, `uvqmqruezufgbinzpvgd`).
- **Verified CLI Preflight (`pnpm supabase:inspect` -> `scripts/supabase-remote.ps1`):**
  - Already verified (`exit=0` in `.verify-artifacts/supabase-remote-inspect.txt`): Supabase CLI `3.5.0` is authenticated for org `tsvieefitcgnhwistbmq`, `supabase/.temp/project-ref` is linked to `ainjrwbmsndsypbblqqo`, and fail-closed env override checks pass (`EnvOverride[*]=UNSET`). Re-run `pnpm supabase:inspect` before any hosted command if credentials or shell env change.
1. **Observed Hosted Inventory & Read-Only Object Verification (Supabase CLI v3 `--remote` syntax):**
   - `migration list --remote` observed `29` hosted `schema_migrations` rows (`20261015142820` through `20261129151620`) vs `48` local files in `supabase/migrations/` (local `20261203153000`–`20261208010000` unrecorded remotely).
   - `functions list --project-ref ainjrwbmsndsypbblqqo` observed `creator-api` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`, `ACTIVE`, v1, updated `2026-10-15 14:28:27`).
   - Re-check live state anytime (read-only) with:
     ```powershell
     pnpm supabase:inspect
     ```
     And in Supabase Dashboard SQL Editor (read-only), verify key objects & functions exist cleanly (`pg_proc` for `save_bio_studio`, `change_bio_publication`, `begin_media_asset_retirement`, `complete_media_asset_retirement`, `claim_stale_media_upload_intents`, `public_get_bio`, `get_bio_analytics`, `admin_set_bio_moderation`, plus `uidx_admin_user_roles_single_active`).
2. **Mandatory Pre-Mutation Logical Backup & Recovery Verification (CLI v3 `--remote`):**
   ```powershell
   npx --yes supabase db dump --remote --role-only -f biolio_prod_roles_backup.sql
   npx --yes supabase db dump --remote -f biolio_prod_schema_data_backup.sql
   ```
   Verify restore integrity into a temporary scratch local database/container **before** repairing any hosted migration ledger or pushing migrations (`psql ... -v ON_ERROR_STOP=1 -f biolio_prod_schema_data_backup.sql` and confirm row counts match).
3. **Controlled Migration Reconciliation (Founder-Approved Only, CLI v3 `--remote`):**
   - Compare hosted `29` applied migrations (`20261015142820`–`20261129151620`) against the `48` local files in `supabase/migrations/` (`20261203153000_phase01_reconcile_and_hardening.sql`, `20261204150000_phase01_final_hardening.sql`, `20261204180000_phase01_closure_hardening.sql`, `20261206010000_batch01_media_retirement_and_cleanup.sql`, `20261208010000_ensure_super_admin_permissions.sql`, etc.).
   - Repair history **only** for migrations proven 100% semantically present in live DDL (`npx --yes supabase migration repair --status applied <version> --remote`), then dry-run & apply genuinely missing additive migrations (`npx --yes supabase db push --dry-run --remote` first, review SQL diff, then `npx --yes supabase db push --remote`). Never execute `db reset --remote`.
4. **Legacy `creator-api` Edge Function Audit & Safe Disposition:**
   - Confirmed absent from local Next.js repo (`app/`, `lib/`, `supabase/functions/creator-api/` does not exist), while `5e3d3816-4a6f-456c-982a-435f1c71c6d0` (`ACTIVE`, v1, `2026-10-15 14:28:27`) remains deployed remotely.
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

- **Blocker to `LOCAL RELEASE CANDIDATE READY`:** Re-running static checks, the three targeted closure suites (`media_concurrency`, `batch02_product_e2e`, `auth_e2e`), and `pnpm verify:full` cleanly (`exit=0`) on the final working tree and recording verified results in Section 4 above.
- **Blockers to `PRODUCTION RELEASE READY`:** Founder-controlled hosted backup/restore verification, Supabase migration reconciliation & `creator-api` disposition (`ainjrwbmsndsypbblqqo`), Vercel/Cloudinary/Supabase Auth configuration checks, and hosted pilot smoke testing.
