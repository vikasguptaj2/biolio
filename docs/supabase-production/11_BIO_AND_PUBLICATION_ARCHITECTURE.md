# 11 — Biolio Bio Studio & Public Site Delivery Architecture

---

## 1. Schema & Versioning Model

- **Draft State (`bio_profiles`):** Holds live editor state (`handle`, `display_name`, `template_id`, `short_bio`, `about_story`, `section_order`, `sections_visibility`, `theme_config`, SEO metadata, `draft_version`, `moderation_state`, `is_published`, `current_published_version_id`).
- **Curated Templates (`bio_templates`):** Live DB holds `8` rows (`3` active: `sunday-studio`, `tokyo-cyber`, `brutalist-raw`; `5` inactive historical templates preserved non-destructively for FK compatibility).
- **Immutable Snapshots (`bio_published_versions` + `bio_publication_requests`):**
  - Publishing runs atomically through `publish_bio_snapshot(p_workspace_id, p_expected_draft_version)` / `change_bio_publication(...)` using `p_request_id` idempotency.
  - Optimistic concurrency (`draft_version`) prevents clobbered saves across open tabs.
- **Reserved Route Handles (`reserved_handles`):** `49` pre-existing entries plus `'content'` (`system_route_content`) and `'inquiries'` (`system_route_inbox`) seeded idempotently in `20261203153000`.

---

## 2. Public Delivery & Phase 01 Fixes (`P0-06`, `P1-11`, `P2-05`)

1. **Cookie-Free Public RPCs (`lib/server/bio/public.ts`):**
   - `fetchPublicBioByHandle(handle)` (shared by `proxy.ts` and `getPublishedBio`) calls `createPublicClient().rpc("public_get_bio", { p_handle })` returning only published snapshots where `is_published = true` and `moderation_state = 'normal'`.
   - `public_list_bio_handles()` and `public_list_bio_pages()` power `app/sitemap.ts`.
2. **Eliminated HTTP `200` Soft-404s Under Next.js 16 `cacheComponents` (`P0-06`):**
   - With `cacheComponents: true` + `partialPrefetching: true`, Next.js `16.4.6` prerenders a static `RootLayout` PPR shell (`◐`) for dynamic `[handle]` routes, causing in-page `notFound()` calls to flush HTTP `200` headers first even when `export const instant = false;` and zero `<Suspense>` exist.
   - Resolved via both removing outer `<Suspense>` / setting `export const instant = false;` in `app/[handle]/page.tsx`, `app/[handle]/blog/[slug]/page.tsx`, `app/[handle]/work/[id]/page.tsx` AND adding a pre-stream existence gate in `proxy.ts` (following Next.js `16.4.6` `loading.md` guidance) that bypasses `/`, all static routes, `/api/*`, `/auth/*`, `/r/*`, and asset files in `O(1)`, issues `307` on handle redirects, and returns true **HTTP `404 Not Found`** (`noindex, nofollow`, security headers, branded HTML) on missing handles, blog slugs, and work items.
3. **Unified Handle Pattern (`3..30` chars):**
   - Standardized handle regex `{2,29}` (`minLength={3}`, matching PostgreSQL `^[a-z0-9][a-z0-9_-]{2,29}$`) across `app/[handle]/page.tsx`, `app/[handle]/blog/[slug]/page.tsx`, `app/page.tsx`, `app/sitemap.ts`, and `lib/server/bio/public.ts`.
4. **Error & Not-Found Boundaries (`P1-11`, `P2-05`):**
   - Added `app/not-found.tsx`, `app/error.tsx`, `app/global-error.tsx`, `app/[handle]/not-found.tsx`, `app/dashboard/error.tsx`, and `app/admin/error.tsx` without introducing any new top-level `app/` route segments.
