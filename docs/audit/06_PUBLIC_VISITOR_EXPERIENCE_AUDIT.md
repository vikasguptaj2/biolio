# 06 — Public Visitor Experience & Marketing Audit (§7.1, §7.14)

## 1. Marketing Website Audit (`/` .. `/refunds`)
Visited live at `http://localhost:3100/` across Desktop (`1280px`) and Mobile (`390x844` via DevTools emulation):
- **Design & Rendering:** Editorial visual hierarchy renders cleanly across `/`, `/bio`, `/templates`, `/templates/[templateId]`, `/pricing`, `/faq`, `/contact`, `/privacy`, `/terms`, `/refunds`. Zero broken images (`0/4` on `/`, `0/3` on `/templates`, `0/1` on each template preview); zero horizontal scrollbars (`scrollWidth === innerWidth` at `1280px` and `390px`).
- **Pilot & Frozen Product Scope Adherence (Marketing vs Legal):**
  - **Positive:** Primary marketing navigation (`header.tsx` live HTML: `Bio Builder`, `Templates`, `Free pilot`), `/` hero (`Give your work a place of its own`), `/pricing` (`Free portfolio pilot — Creating and publishing your Biolio portfolio is free during the pilot`), and `/faq` accurately describe Biolio Bio's portfolio builder and free pilot without promoting frozen IG Auto DM or discontinued NFC cards.
  - **`P2-03` Stale Legal & Contact Copy:** Live browser checks confirmed `/privacy` (`mentionsNfcOrCard: true`) still references NFC / cards; `/contact` references `"Instagram Meta review questions, and billing inquiries"`; `/refunds` advertises `"14-Day Money-Back Guarantee If you purchase an annual plan or your first monthly subscription..."` without clarifying that paid checkout is currently paused for the free pilot.
- **`P2-01` Infrastructure Leak in Footer (`components/marketing/footer.tsx:79-87`):**
  - Live DOM on `/` confirms `<a href="https://ainjrwbmsndsypbblqqo.supabase.co" target="_blank" rel="noreferrer">PostgreSQL 17 Status</a>`. Exposes the raw internal Supabase project reference URL on every public page!
- **`P2-02` Sitemap & Robots Emit `http://localhost:3000` (`app/robots.ts`, `app/sitemap.ts`, `site-origin.ts`):**
  - Verified live: `GET /robots.txt` returned `Sitemap: http://localhost:3000/sitemap.xml`; `GET /sitemap.xml` returned `<loc>http://localhost:3000/...</loc>` (even while running on port `3100`), because `site-origin.ts:14-28` prioritizes configured loopback `http://localhost:3000` when `robots`/`sitemap` omit `requestOrigin`, and **throws `Error` in production** if neither `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, nor `VERCEL_URL` is configured.
- **`P1-07` RSC Prefetch SSL Failure on `/refunds` (`reqid=83-85`):**
  - `<Link href="/dashboard/billing">` triggers background RSC prefetch (`GET /dashboard/billing?_rsc=...`) -> `307` redirect to `/signin?next=%2Fdashboard%2Fbilling` with response headers `upgrade-insecure-requests` + HSTS -> Chromium attempts `https://localhost:3100/signin` -> `net::ERR_SSL_PROTOCOL_ERROR` console error.

---

## 2. Public Creator Website Audit (`/[handle]`, `/[handle]/blog/[slug]`, `/[handle]/work/[id]`)

### Live Execution Results
- **`/nonexistent-biolio-test-404` & `/vikasgupta28` (Visited Live):** Returned **HTTP `200 OK`** (`reqid=45`, `title: "Creator website | Biolio"`, rendered built-in Next.js `404` UI inline).
- **Live Published V6 Websites:** Live Supabase query confirms **`bio_published_versions` = `0` rows** (and `bio_profiles` = `2` unpublished drafts). Real published creator page visual verification is therefore **Blocked by empty live dataset / read-only restriction**.

### Code & Architecture Findings (`app/[handle]/page.tsx`, `components/bio/portfolio-site.tsx`, `031`/`036`)
1. **`P0-06` Soft-404 Defect (CRITICAL SEO/HTTP BUG):**
   - `app/[handle]/page.tsx:97` (`<Suspense><CreatorBioContent /></Suspense>`), `[handle]/blog/[slug]/page.tsx:60`, and `[handle]/work/[id]/page.tsx` execute `notFound()` **after** asynchronous RPC awaits inside `<Suspense>`. With `cacheComponents: true`, Next.js commits `HTTP 200` headers immediately with the loading skeleton.
   - Bots, search crawlers, health monitors, and link checkers receive `200 OK` on every typo or suspended/unpublished handle!
2. **`P1-11` No Branded Not-Found Page (`app/not-found.tsx` & `app/[handle]/not-found.tsx` absent):**
   - Renders raw Next.js `404 This page could not be found.` with no navigation back to Biolio.
3. **Publication Safety Contract (Positive Verification):**
   - `resolvePublicBio` uses cookie-free `createPublicClient()`, calls `public_get_bio`, reads exclusively immutable `bio_published_versions.snapshot_payload`, filters `is_published = true`, `moderation_state = 'normal'`, `workspaces.status IN ('active','past_due')`, and `user_profiles.account_status = 'active'` — **draft content & private creator PII cannot leak**.
   - **Cache freshness:** `await connection()` (`lib/server/bio/public.ts:24`) ensures instant reflection of publish/unpublish/moderation changes without stale ISR caching.
   - **Analytics isolation (`app/[handle]/page.tsx:108`):** `after(() => recordAnalyticsEvent(...))` excludes prefetch & bots and hashes visitor daily without cookies; however `[handle]/blog/[slug]/page.tsx:92-97` omits `blogPostId` (`P1-10`).
4. **Canonical Metadata Gap (`P3-02`):** Marketing pages (`/`, `/bio`, `/pricing`, `/templates`) report `canonical: null` in live DOM, whereas `/[handle]` sets `alternates.canonical` via `publicSiteOrigin()`.
