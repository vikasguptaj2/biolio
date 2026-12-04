# 04 — Complete Page & Route Audit Registry

Discovered **42 App Router page routes**, **3 section layouts**, **6 metadata/auth/redirect routes**, and **41 API endpoints** directly from `C:\Users\vikas\AI-Product-OS\Projects\Biolio\web\app\`. (Detailed API endpoint table is in `12_API_AND_BACKEND_AUDIT.md`.)

## 1. Public Marketing, Legal & Product Pages (11 Routes)

| Route & Source | Expected User | Auth / Access | Browser Verification Status (3100) | Findings & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `/` (`app/page.tsx`) | Public Visitor | None (`s-maxage=31536000`) | **Successfully tested** (`200`, `0` console errs, `1282px` & `390px` `overflowX: false`, 4/4 imgs OK) | Footer leaks Supabase host (`P2-01`); handle input `minLength=2` (`P2-05`); mobile tap targets `<44px` + no canonical (`P3-02`). |
| `/bio` (`app/bio/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `overflowX: false`) | Console warns on unused preloaded CSS (`P3-03`); exposes footer leak (`P2-01`). |
| `/templates` (`app/templates/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `0` console errs, 3/3 imgs OK) | Displays only **3** templates vs 17 historical scope (`P1-05`). |
| `/templates/[templateId]` (`app/templates/[templateId]/page.tsx`) | Public Visitor | None (`notFound()` outside Suspense!) | **Successfully tested** (`/sunday-studio`, `/tokyo-cyber`, `/brutalist-raw` -> `200`, `0` errs; `/templates/monograph` -> `404`) | Direct `notFound()` works properly (`404` status). Note sample interactive forms = `0` (preview cards only). |
| `/pricing` (`app/pricing/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `overflowX: false` at `390px`) | Accurately presents `"Free portfolio pilot"`; preloaded CSS warning (`P3-03`). |
| `/faq` (`app/faq/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `overflowX: false`) | Explains draft-vs-publish workflow accurately. |
| `/contact` (`app/contact/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `overflowX: false`) | Copy mentions `"Instagram Meta review questions, and billing inquiries"` despite frozen/paused scope (`P2-03`). |
| `/privacy` (`app/privacy/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `overflowX: false`) | Text still mentions NFC / physical cards despite discontinuation (`P2-03`). |
| `/terms` (`app/terms/page.tsx`) | Public Visitor | None | **Successfully tested** (`200`, `overflowX: false`) | Legal entity listed as `"Biolio Technologies Inc."`; references paid terms during pilot (`P2-03`). |
| `/refunds` (`app/refunds/page.tsx`) | Public Visitor | None | **Failed on Prefetch (`net::ERR_SSL_PROTOCOL_ERROR`)** | `<Link href="/dashboard/billing">` RSC prefetch triggers `307` -> `upgrade-insecure-requests` -> SSL error on HTTP localhost (`P1-07`); copy advertises 14-day paid refunds (`P2-03`). |
| `/automation` (`app/automation/page.tsx`) | Public Visitor | None | **Partially tested** (source confirmed) | Preserved frozen IG automation landing page. |

## 2. Public Creator Portfolio Routes (3 Dynamic Routes)

| Route & Source | Expected User | Auth / Access | Browser Verification Status | Findings & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `/[handle]` (`app/[handle]/page.tsx`) | Public Visitor | None (Cookie-free `public_get_bio`) | **Failed (HTTP `200` Soft-404 on `/nonexistent-biolio-test-404` & `/vikasgupta28`)**; Live bio data **Blocked (`0` published v6 rows)** | `<Suspense>` streaming causes HTTP `200` before `notFound()` (`P0-06`). Uses `PortfolioSite` + `BioTemplateRenderer`. No custom `app/[handle]/not-found.tsx` (`P1-11`). |
| `/[handle]/blog/[slug]` (`app/[handle]/blog/[slug]/page.tsx`) | Public Visitor | None (Cookie-free) | **Blocked** (No published bio/blog posts in DB) | Also wraps `notFound()` inside `<Suspense>` (`P0-06`); drops `blogPostId` on analytics call (`P1-10`). |
| `/[handle]/work/[id]` (`app/[handle]/work/[id]/page.tsx`) | Public Visitor | None (Cookie-free) | **Blocked** (No published bio/projects in DB) | Same streaming `<Suspense>` soft-404 pattern (`P0-06`). |

## 3. Authentication & Onboarding Routes (6 Page Routes + 3 Handlers)

| Route & Source | Expected User | Auth / Access | Browser Verification Status | Findings & Notes |
| :--- | :--- | :--- | :--- | :--- |
| `/signin` (`app/signin/page.tsx`) | Unauthenticated Creator | Public | **Successfully tested** (`200`, `overflowX: false`) | Google OAuth + Email/Password form. Missing input `id`/`name`/`<label for>` associations (`P3-01`). |
| `/signup` (`app/signup/page.tsx`) | Unauthenticated Creator | Public | **Successfully tested** (`200`, `overflowX: false`) | Desired Handle + Google + Email/Password. Same missing input `id`/`for` association (`P3-01`). |
| `/forgot-password` (`app/forgot-password/page.tsx`) | Unauthenticated Creator | Public | **Successfully tested** (`200`, `overflowX: false`) | Password reset PKCE flow; interactive email submission blocked by read-only/Supabase config. |
| `/reset-password` (`app/reset-password/page.tsx`) | Creator w/ reset token | Recovery session | **Blocked by authentication** | UI route checked statically. |
| `/auth/reset-password` (`app/auth/reset-password/page.tsx`) | Creator w/ reset token | Recovery session | **Blocked by authentication** | Secondary reset route under `/auth/`. |
| `/auth/callback`, `/auth/continue`, `/auth/signout` | Auth transitions | PKCE / POST Signout | **Blocked by authentication / write** | `proxy.ts` excludes `/auth/*`; PKCE exchange verified in source review. |
| `/onboarding` (`app/onboarding/page.tsx`) | Authenticated Creator w/o workspace | `VerifiedOnboarding` | **Partially tested** (unauth cleanly redirects `307` -> `/signin?next=%2Fonboarding`); form **Blocked by auth** | Protected by `proxy.ts`; wraps auth check in `<Suspense>`. |

## 4. Authenticated Creator Workspace (`/dashboard/*` — 9 Routes + Layout)

*All `/dashboard/*` interactive views are **Partially tested** (unauth `/dashboard` verified redirecting `307` -> `/signin?next=%2Fdashboard`) and **Blocked by authentication / missing Supabase runtime keys & write prohibition** post-login.*

| Route & Source | Intended Purpose | Data Dependencies | Key Gaps & Findings |
| :--- | :--- | :--- | :--- |
| `/dashboard` (`app/dashboard/page.tsx`) | Workspace home, live link, activity, inquiries count, quick actions | `getSessionContext`, `getDashboardPortfolio`, analytics RPC | Missing segment `error.tsx` & `loading.tsx` (`P1-11`). |
| `/dashboard/bio` (`app/dashboard/bio/page.tsx`) | Full Website Studio (profile, links, theme, section order, publish) | `/api/bio/studio`, `/api/bio/studio/publication` | Handle regex & `http:` vs `https:` normalization mismatch (`P2-05`). |
| `/dashboard/content` (`app/dashboard/content/page.tsx`) | Portfolio projects, videos, collaborations, Tiptap blog articles | `/api/bio/studio`, `bio_gallery_items`, `bio_blog_posts`, `bio_collaborations` | Tiptap standalone image URL `window.prompt` incompatible with server allowlist (`P1-10`). |
| `/dashboard/media` (`app/dashboard/media/page.tsx`) | Workspace media library + Cloudinary image upload | `/api/media/library`, `/api/media/cloudinary/sign`, `/finalize` | Image proxy `Cache-Control: private, no-store` (`P1-08`). |
| `/dashboard/inquiries` (`app/dashboard/inquiries/page.tsx`) | Visitor inquiry inbox & triage (unread/archived/spam) | `/api/bio/inquiries`, `bio_contact_submissions` | Dependent on write operations for end-to-end verification. |
| `/dashboard/analytics` (`app/dashboard/analytics/page.tsx`) | 7d/30d/90d charts, visitor-days, device/referrer/link stats | `get_bio_analytics`, `bio_links` | Missing CSV/JSON export button/endpoint (`P1-09`); per-post `blogPostId` missing (`P1-10`). |
| `/dashboard/billing` (`app/dashboard/billing/page.tsx`) | Plan status, coupons, invoices, pilot banner, cancel | `/api/billing/*`, `billing_plans`, `subscriptions`, `payments` | Pilot paused; duplicate `free`/`free_default` plans (`P0-03`); queued plan ambiguity (`P2-06`). |
| `/dashboard/settings` (`app/dashboard/settings/page.tsx`) | Workspace profile, handle change, DPDP export & erasure | `save.ts`, `/api/account/export`, `/api/account/delete` | `export` queries non-existent `workspace_subscriptions` (`P0-05`); `delete` misuses `private_integrations` schema (`P0-05`). |
| `/dashboard/automation` (`app/dashboard/automation/page.tsx`) | Frozen legacy route | Redirects to `/dashboard/bio` | Intentional frozen behavior (`P2-09`). |

## 5. Platform Admin Console (`/admin/*` — 14 Routes + Layout)

*All post-login `/admin/*` views are **Partially tested** (unauth `/admin` verified redirecting `307` -> `/admin/login`) and **Blocked by authentication & write restriction / missing live admin role rows (`admin_user_roles: 0`)**.*

| Route & Source | Required Permission (`layout` / page) | Key Findings & Notes |
| :--- | :--- | :--- |
| `/admin/login` (`app/admin/login/page.tsx`) | Public Admin Sign-In | **Successfully tested** render at `:3100`; Chrome DevTools flagged `3` unlabeled form fields & missing `id`/`name` (`P3-01`); `proxy.ts` matches `/admin/:path*`, cookie uses `__Host-biolio_admin` (HTTPS-only in prod). |
| `/admin` (`app/admin/page.tsx`) | `admin.dashboard.read` | Queries real Supabase tables (no fake metrics found). |
| `/admin/workspaces` (`app/admin/workspaces/page.tsx`) | `workspaces.read` | Tenant suspension & quota override UI (`requireAdminPagePermission`). |
| `/admin/users` (`app/admin/users/page.tsx`) | `users.read` | Creator suspension/reactivation & session revocation. |
| `/admin/moderation` (`app/admin/moderation/page.tsx`) | `bio.moderate` | Moderation queue (`admin_moderate_bio_profile`); `assets/[id]` doesn't explicitly verify `moderation_state` independently (`P1-08`). |
| `/admin/billing` (`app/admin/billing/page.tsx`) | `billing.read` | **Broken (`P1-02`):** Hardcodes `canRefund={false}` unconditionally on line 14! |
| `/admin/coupons` (`app/admin/coupons/page.tsx`) | `promotions.manage` | **Contrast Bug (`P2-04`):** `text-white` heading on `#f4efe7` cream; **100x bug (`P0-01`)** in fixed-amount promo submission + `$` vs `₹` label conflict. |
| `/admin/flags` (`app/admin/flags/page.tsx`) | `flags.manage` | **Contrast Bug (`P2-04`):** `text-white` on `#f4efe7`; **Broken (`P1-03`):** live DB `feature_flags` has `0` rows! |
| `/admin/settings` (`app/admin/settings/page.tsx`) | `settings.manage` | Controls `platform_settings` (`4` seeded rows present live). |
| `/admin/health` (`app/admin/health/page.tsx`) | `system.health.read` | **Bug (`P1-06`):** `admin_get_health_snapshot` filters impossible `'failed'` status instead of `'dead_letter'`. |
| `/admin/audit` (`app/admin/audit/page.tsx`) | `audit.read` | Reads `admin_audit_logs` & `security_events`; polluted by creator billing cancellations (`P2-06`). |
| `/admin/identities` (`app/admin/identities/page.tsx`) | `admin_team.manage` | Role management UI; live DB currently has `0` `admin_user_roles`. |
| `/admin/security/mfa` (`app/admin/security/mfa/page.tsx`) | Authenticated admin | TOTP enrollment (`admin_mfa_factors: 0` rows live); IP allowlist not enforced on session/step-up (`P1-01`). |

## 6. Metadata, Redirect & Default Error Routes

- `/robots.txt` (`app/robots.ts`): Live `200`, disallows private paths properly, emits stale `http://localhost:3000/sitemap.xml` (`P2-02`).
- `/sitemap.xml` (`app/sitemap.ts`): Live `200`, calls `public_list_bio_pages` RPC, emits stale `http://localhost:3000/*` URLs (`P2-02`).
- `/r/[token]` (`app/r/[token]/route.ts`): Rejects `http:` protocol (`isSafeDestinationUrl` checks `https:`, `mailto:`, `tel:`, `P2-05`); awaits `recordAnalyticsEvent` synchronously before `302` redirect.
- Non-existent page (`/nonexistent-biolio-test-404`): Renders unbranded Next.js default `404` HTML with **HTTP `200 OK`** (`P0-06`, `P1-11`).
