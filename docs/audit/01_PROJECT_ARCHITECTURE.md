# 01 — Project Architecture Audit

## 1. Intended vs Actual Platform Architecture

Biolio is structured as a multi-tenant creator digital identity SaaS built on **Next.js 16 (App Router, Turbopack)**, **React 19**, **TypeScript 5**, **Tailwind CSS v4**, **Supabase (Auth + PostgreSQL 17 + RLS + RPCs)**, **Cloudinary** (authenticated image storage & delivery), **Tiptap v2** (JSON-first rich-text CMS), and **Razorpay** (order/webhook billing engine, currently paused in pilot mode).

### Three Distinct Experience Boundaries

| Surface | Path Prefix | Layout Wrapper | Auth Mechanism | Backend Data Access |
| :--- | :--- | :--- | :--- | :--- |
| **Public Visitor** | `/`, `/bio`, `/templates*`, `/pricing`, `/faq`, `/contact`, `/privacy`, `/terms`, `/refunds`, `/[handle]*`, `/r/[token]` | `app/layout.tsx` (marketing `<Header>`/`<Footer>` or standalone `PortfolioSite` on `/[handle]`) | Anonymous (no account, no auth cookies read on `/[handle]*`) | Cookie-free `createPublicClient()` (`lib/supabase/public.ts`) calling `SECURITY DEFINER` RPCs (`public_get_bio`, `public_list_bio_pages`), plus `createAdminClient()` inside `/r/[token]` and `/api/bio/contact` |
| **Creator Workspace** | `/signin`, `/signup`, `/forgot-password`, `/reset-password`, `/onboarding`, `/dashboard/*` | `app/dashboard/layout.tsx` (`DashboardSessionLayout` inside `<Suspense>`) | Supabase SSR session cookies refreshed via `proxy.ts` -> `updateSession()` | `requireWorkspaceAccess()` (`lib/server/http/guard.ts`) + workspace-scoped Postgres RLS / atomic RPCs (`save_bio_studio`, `change_bio_publication`) |
| **Platform Admin Console** | `/admin/*` (`/admin/login` + 13 console routes) | `app/admin/layout.tsx` (`getVerifiedAdminSession()`, MFA gate `/admin/security/mfa`) | Custom HMAC-SHA256 `__Host-biolio_admin` HTTP-only session cookie stored in `public.admin_sessions` + scrypt bootstrap / Supabase Auth + TOTP (`admin_mfa_factors`) | `requireAdminPermission(permission, { stepUp })` / `requireAdminPagePermission()` calling `createAdminClient()` + audited SQL RPCs (`admin_*`) |

### Positive Architectural Verification
- **Strict Boundary Isolation Between Creator & Admin UI:** Inspected `app/dashboard/layout.tsx` and `app/admin/layout.tsx`. No `/admin` navigation links or components appear inside creator dashboard layouts, and creator Supabase Auth cookies cannot satisfy `getVerifiedAdminSession()`.
- **Cacheable Cookie-Free Public Pipeline:** `proxy.ts:14-16` narrows middleware session matching strictly to `["/dashboard/:path*", "/onboarding", "/admin/:path*"]`. Public routes (`/[handle]`, `/r/[token]`, webhooks) avoid reading Supabase auth cookies, using `createPublicClient()` (`persistSession: false`).

---

## 2. Architectural Gaps & Contradictions Identified

### `P0-04` Active Legacy Parallel Architecture (`creator-api` Edge Function + v0 Tables)
- **Live DB Evidence:** Supabase project `ainjrwbmsndsypbblqqo` hosts an `ACTIVE` Edge Function `creator-api` (`id: 5e3d3816-4a6f-456c-982a-435f1c71c6d0`, `verify_jwt: false`) directly querying `creator_pages` (7 rows live), `page_tabs` (21 rows), `page_blocks` (37 rows), `page_events`, and `contact_messages` over PostgREST using `SUPABASE_SERVICE_ROLE_KEY`.
- **Canonical v6 App Architecture:** Uses `workspaces`, `bio_profiles`, `bio_published_versions`, `bio_links`, `bio_gallery_items`, `bio_blog_posts`, `bio_collaborations`, `bio_contact_submissions`, and `analytics_events`. Two divergent creator-page schemas coexist on the same live database.

### `P0-06` Next.js 16 `cacheComponents` + `<Suspense>` Soft-404 Architectural Defect
- `next.config.ts:24-25` enables `cacheComponents: true` and `partialPrefetching: true`.
- `app/[handle]/page.tsx:97` and `app/[handle]/blog/[slug]/page.tsx:60` wrap their async data-fetching children inside `<Suspense fallback={...}>` before invoking `notFound()`.
- Consequently, Next.js streams HTTP `200 OK` headers immediately with the fallback skeleton and renders `"404 This page could not be found."` inline inside the body stream — verified live on `GET /nonexistent-biolio-test-404 [200]`.

### `P1-07` Unconditional Security Headers Break HTTP Loopback RSC Prefetch
- `next.config.ts:17,64-66` injects `"upgrade-insecure-requests"` into CSP and `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` on `/(.*)` regardless of protocol/host, causing Next.js `<Link prefetch>` redirects on local HTTP (`http://localhost:3100/refunds` -> `/dashboard/billing?_rsc=...` `307` -> `https://localhost:3100/signin`) to fail with `net::ERR_SSL_PROTOCOL_ERROR`. Also `poweredByHeader: false` is omitted, exposing `x-powered-by: Next.js`.

### `P2-07` Missing Domain Service Layer / Monolithic Route Handlers
- Several route handlers and modules embed inline PostgREST table builders with `as never` / `as any` type escapes (e.g., `lib/admin-auth.ts` 449 LOC, `lib/server/bio/studio.ts` 432 LOC, `app/api/billing/checkout/route.ts` 349 LOC, `app/api/webhooks/razorpay/route.ts` 335 LOC).
- Future AI-agent / MCP exposure will require extracting cleanly typed domain service modules (`bio`, `media`, `billing`, `admin`) decoupled from `NextRequest`/`NextResponse`. Two separate generated/stale DB type files (`src/types/database.types.ts` and `types/database.types.ts`) further fragment type safety.

### `P1-11` Absence of Custom Root & Segment Error / Not-Found Boundaries
- Verified absent via filesystem checks: `app/not-found.tsx`, `app/error.tsx`, `app/global-error.tsx`, `app/[handle]/not-found.tsx`, `app/dashboard/error.tsx`, `app/dashboard/loading.tsx`, and `app/admin/error.tsx` all do not exist.
