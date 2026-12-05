# Biolio Phase 02 — Canonical Production Origin (`https://biolio.site`) & Manual Ops Cutover

## Founder-Approved Canonical Origin

Per founder decision, the canonical production origin for Biolio is apex **`https://biolio.site`** (replacing the current live Vercel `308` target `https://www.biolio.site` once Vercel Domain & environment settings are updated).

## Application Code Changes Applied

- [`lib/server/bio/site-origin.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/bio/site-origin.ts) (`publicSiteOrigin`):
  - When `VERCEL_ENV === "production"`, inspects `[NEXT_PUBLIC_SITE_URL, NEXT_PUBLIC_APP_URL, VERCEL_PROJECT_PRODUCTION_URL]` while explicitly **rejecting** `.vercel.app` values on `VERCEL_PROJECT_PRODUCTION_URL` and **never** falling back to transient `VERCEL_URL` deployment hostnames.
  - Preserves `VERCEL_URL` preview domains when `VERCEL_ENV === "preview"` and loopback development origins (`http://localhost:<port>`, `http://127.0.0.1:<port>`).
- [`app/layout.tsx`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/layout.tsx): Adds explicit `metadataBase` resolved from `publicSiteOrigin()`.
- [`app/sitemap.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/sitemap.ts) & [`app/robots.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/robots.ts): Emit URLs strictly under `publicSiteOrigin()`.
- [`app/auth/callback/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/auth/callback/route.ts) & [`app/api/auth/resend-confirmation/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/auth/resend-confirmation/route.ts): Only allow `VERCEL_URL` / `VERCEL_BRANCH_URL` when `VERCEL_ENV !== "production"`; in production only explicit `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `CREATOR_AUTH_ORIGINS`, and `VERCEL_PROJECT_PRODUCTION_URL` are trusted.

---

## Required Manual Vercel Dashboard Changes (Before Next Deploy Cutover)

1. **Vercel → Project Settings → Domains:**
   - Set **`biolio.site`** as the **Primary Domain** (`200` target).
   - Configure **`www.biolio.site`** to permanently redirect (`308`) → `https://biolio.site` (flipping the current live `biolio.site -> 308 www.biolio.site` redirect).
2. **Vercel → Project Settings → Environment Variables (Production scope):**
   - `NEXT_PUBLIC_SITE_URL` = `https://biolio.site`
   - `NEXT_PUBLIC_APP_URL` = `https://biolio.site`
   - `NEXT_PUBLIC_BASE_DOMAIN` = `biolio.site`
   - `CREATOR_AUTH_ORIGINS` = `https://biolio.site,https://www.biolio.site`
   - Keep `CRON_SECRET`, `ADMIN_SESSION_SECRET`, `TOKEN_ENCRYPTION_SECRET`, etc. set out-of-band without committing real secrets.
   - **Administrator scrypt secret format (`ADMIN_PASSWORD_HASH`):** Generate hashes using `node scripts/admin-password-hash.mjs "<password>"`. In Vercel Dashboard or raw process environments, store the unescaped `scrypt$16384$8$1$<salt>$<hash>` string. In Next.js `.env.local` / `.env*` files (`@next/env` `dotenv-expand`), always escape literal dollar signs (`ADMIN_PASSWORD_HASH="scrypt\$16384\$8\$1\$<salt>\$<hash>"`); even single quotes expand `$` inside `@next/env`.
   - *(Leave Preview env without apex overrides so Vercel preview deployments continue resolving `VERCEL_URL`.)*
3. **Redeploy Production** on Vercel after saving Environment Variables and Domains so `sitemap.xml`, `robots.txt`, canonical metadata, and auth emails reflect `https://biolio.site` instead of `*.vercel.app`.

---

## Required Manual Supabase Dashboard Changes (`ainjrwbmsndsypbblqqo`)

1. **Supabase Dashboard → Authentication → URL Configuration:**
   - **Site URL:** `https://biolio.site`
   - **Additional Redirect URLs:**
     - `https://biolio.site/**`
     - `https://biolio.site/auth/callback`
     - `http://localhost:3000/**` *(if local hosted redirect testing is desired; remove when locking production exclusively)*
2. **Hosted Database Migration Approval Gate (Separate Approval Required):**
   - Do **not** run `supabase db push` or modify `supabase_migrations.schema_migrations` against `ainjrwbmsndsypbblqqo` without separate explicit founder sign-off.
   - When ready for database cutover:
     1. Run read-only ledger & object check (`supabase migration list --linked`, inspect `pg_proc` for `consume_rate_limit` / `provision_bio_workspace`, and inspect `pg_policies` on `billing_plans` / `platform_settings`).
     2. Take a full logical backup (`pg_dump`) of `ainjrwbmsndsypbblqqo`.
     3. Reconcile any unrecorded `v0` baseline migration timestamps explicitly per [`docs/supabase-production/04_MIGRATION_RECONCILIATION.md`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/04_MIGRATION_RECONCILIATION.md), then push [`20261205120000_phase02_auth_and_catalog_hardening.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261205120000_phase02_auth_and_catalog_hardening.sql) and re-run read-only hosted Data API inspection (`anon` `billing_plans` returning HTTP `200`).
