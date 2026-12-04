# 23 — Deployment & Production Readiness Audit (§19)

## Overall Deployment Verdict

> **`NOT READY FOR PRODUCTION`** (Also **Not Ready for Automated Staging CI->CD Push** without resolving DB migration drift `P1-04`, seed gap `P1-03`, and `.env` hygiene `P0-02`.)

---

## 1. Infrastructure & Readiness Matrix

| Dimension | Current State | Verdict & Blockers |
| :--- | :--- | :--- |
| **Application Build (`pnpm build`)** | Passes (`exit=0`, `92` pages/routes in Next 16.4.6 Turbopack) | Ready once `P0-06` (`[handle]` soft-404), `P1-07` (CSP/HSTS/X-Powered-By), & `P1-11` error pages are patched. |
| **CI/CD (`.github/workflows/ci.yml`)** | Runs `pnpm install --frozen-lockfile`, `audit --prod`, `lint`, `typecheck`, `test`, `build` w/ `NEXT_PUBLIC_SITE_URL=https://biolio.site` | Good static gate; lacks Playwright/runtime DB checks (`P2-08`) and migration verification step. |
| **Vercel Configuration (`vercel.json`)** | Schedules `/api/jobs/reconcile` (`*/15 * * * *`) | Missing cron for `/api/jobs/purge` (`P1-09`). `CRON_SECRET` missing locally (`P0-02`). |
| **Environment Separation & Secrets** | `.env.local` has plaintext `ADMIN_SUPER_PASSWORD`, missing `NEXT_PUBLIC_SITE_URL`, placeholder Supabase service role & Razorpay keys (`cli_discovery.txt:7170-7216`) | **Blocked (`P0-02`).** Never share production Supabase ref `ainjrwbmsndsypbblqqo` directly as both dev and prod. |
| **Domain, Origin, Sitemap & Robots** | `site-origin.ts:28` throws in prod without `NEXT_PUBLIC_APP_URL`/`SITE_URL`/`VERCEL_URL`; emits `localhost:3000` locally (`P2-02`) | **Blocked (`P0-02`, `P2-02`).** Configure `NEXT_PUBLIC_SITE_URL=https://biolio.site` and verify DNS/TLS on hosting target. |
| **Supabase Database & Migrations** | `32` remote migrations applied, `39` local files (`008`–`016` missing remotely, `006` edited post-apply, `feature_flags` = `0` rows, duplicate `free` plan, `creator-api` Edge Function `verify_jwt: false`) | **Blocked (`P0-03`, `P0-04`, `P1-03`, `P1-04`).** Cannot safely replay migrations cleanly until reconciled via forward-only repair migration. |
| **Health & Readiness Monitoring** | `/api/health` (`200`) and `/api/ready` (`200`, checks `bio_templates`) exist | Ready; `/admin/health` needs `'dead_letter'` SQL fix (`P1-06`). External uptime alerts / Sentry error monitoring not configured. |
| **Backups & Rollback Strategy** | Not verifiable via MCP SQL (`ainjrwbmsndsypbblqqo` plan PITR/backup status requires Supabase Dashboard inspection) | Verify automated daily backups / PITR and reversible forward-only SQL rollback scripts before launch (`§8.6`). |
