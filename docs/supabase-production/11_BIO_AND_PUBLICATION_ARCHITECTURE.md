# 11 — Biolio Bio Studio & Public Site Delivery Architecture

---

## 1. Schema & Versioning Model

- **Draft State (`bio_profiles`):** Holds live editor state (`handle`, `display_name`, `template_id`, `short_bio`, `about_story`, `section_order`, `sections_visibility`, `theme_config`, SEO metadata, `draft_version`, `published_draft_version`, `moderation_state`, `is_published`, `current_published_version_id`).
- **Curated Templates (`bio_templates`):** Live DB holds `8` rows (`3` active: `sunday-studio` `"Sunday Studio"`, `tokyo-cyber` `"Night Signal"`, `brutalist-raw` `"Sticker Club"`; `5` inactive historical templates preserved non-destructively for FK compatibility and mapped via `resolveBioTemplate` in `lib/design-tokens.ts`).
- **Atomic Studio Save & Publication (`bio_published_versions` + `bio_publication_requests`):**
  - Studio persistence runs through `save_bio_studio` (`save_bio_studio_v1` retained only as ungranted historical `service_exec: false` function from `020`/`031`).
  - Publishing runs atomically through `publish_bio_snapshot` / `change_bio_publication(..., p_request_id)` using optimistic `draft_version` locking (`409 SAVE_CONFLICT`).
- **Link URL Parity (`20261204150000`):** `public.bio_links.bio_links_url_check` aligns with `lib/server/bio/studio.ts` (`normalizeLinkUrl`) and `/r/[token]/route.ts`, allowing `https://`, `mailto:`, and `tel:` (upgrading `http:` -> `https:` via `normalizePublicHttpsUrl`) with control characters blocked.
- **Reserved Handles (`reserved_handles`):** `51` live rows including `'content'` and `'inquiries'` seeded in `20261203153000`.

---

## 2. Public Delivery & Phase 01 Fixes (`P0-06`, `P1-11`, `P2-05`)

1. **Cookie-Free Public RPCs (`lib/server/bio/public.ts`):**
   - `fetchPublicBioByHandle(handle)` calls `createPublicClient().rpc("public_get_bio", { p_handle })` (`anon` + `authenticated`), returning published `snapshot` payloads only when `is_published = true` and `moderation_state = 'normal'`.
   - Note on `public_get_bio` fields: returns `workspace_id` and `bio_profile_id` strictly for server-side SSR analytics attribution (`recordAnalyticsEvent`) and server `submit_bio_inquiry`; `components/bio/portfolio-site.tsx` never forwards internal IDs to client component props (`<PublicContactForm>` receives `handle` + visual colors only).
   - `app/sitemap.ts` calls `public_list_bio_pages()` for active bio, `/blog/[slug]`, and `/work/[id]` URLs.
2. **Eliminated HTTP `200` Soft-404s Under Next.js 16 `cacheComponents` (`P0-06`, `P1-07`):**
   - `app/[handle]/page.tsx`, `app/[handle]/blog/[slug]/page.tsx`, and `app/[handle]/work/[id]/page.tsx` set `export const instant = false;` without outer `<Suspense>`.
   - `proxy.ts` pre-validates dynamic `/[handle]`, `/[handle]/blog/[slug]`, and `/[handle]/work/[id]` requests via `fetchPublicBioByHandle(handle)`, issuing `307` on handle redirects and real **HTTP `404 Not Found`** (`noindex, nofollow`, security headers, loopback-safe TLS policy) on missing/unpublished handles, posts, or works.
3. **Unified Handle Pattern (`3..30` chars):**
   - Standardized handle regex `^[a-z0-9][a-z0-9_-]{2,29}$` across `/`, `/api/bio/handle/check`, `/onboarding`, `app/[handle]/*`, `app/sitemap.ts`, `lib/server/bio/public.ts`, and `check_creator_handle`.
4. **Error & Not-Found Boundaries (`P1-11`):**
   - Added `app/not-found.tsx`, `app/error.tsx`, `app/global-error.tsx`, `app/[handle]/not-found.tsx`, `app/dashboard/error.tsx`, and `app/admin/error.tsx`.
