# Biolio V1.0 — Operations & Release Runbook

Operational rules for local verification, hosted Supabase governance, Cloudinary isolation, Vercel configuration, backup/recovery, and deployment.

> [!CAUTION]
> **Hosted Project Safety Boundary:** The only authorized hosted Supabase project is **`ainjrwbmsndsypbblqqo`** (name: `linksy`, organization: `tsvieefitcgnhwistbmq`, URL: `https://ainjrwbmsndsypbblqqo.supabase.co`). Never run `supabase db reset`, unapproved DDL, or destructive E2E suites against the hosted project, and never link or modify unrelated CLI projects (`gwemtoyfzhzbkolfggpf`, `uvqmqruezufgbinzpvgd`).

---

## 1. Environment Configuration Contract

Reference [`.env.example`](../.env.example) and [`lib/server/config/env.ts`](../lib/server/config/env.ts):

| Variable | Classification | Required for V1.0 | Notes |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public URL | **Yes** | Hosted project endpoint or `http://127.0.0.1:54321` locally |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` (or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`) | Public client key | **Yes** | Governed by Postgres RLS & column grants |
| `SUPABASE_SERVICE_ROLE_KEY` | **Server Secret** | **Yes** | Used exclusively by server `createAdminClient()` |
| `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_APP_URL`, `NEXT_PUBLIC_BASE_DOMAIN` | Public Origin / Domain | **Yes** | Canonical origin (`https://www.biolio.site` / `biolio.site`; `http://localhost:3000` locally) |
| `CLOUDINARY_CLOUD_NAME`, `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Media CDN + **Server Secret** | **Yes** | Signed authenticated uploads, server proxy, asset deletion; local/E2E sets `CLOUDINARY_FOLDER_PREFIX=biolio-e2e-test/workspaces` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH` | Operator Auth (**Secret**) | **Yes** | Scrypt format `scrypt$16384$8$1$<saltHex>$<hashHex>` generated via `node scripts/admin-password-hash.mjs`; in dotenv files on Windows/Next.js, escape literal `$` (`\$`) where needed or verify parsed value |
| `ADMIN_SESSION_SECRET`, `ADMIN_SESSION_EPOCH`, `ADMIN_IP_ALLOWLIST` | Admin Session **Secrets** | **Yes** (`>=32` chars secret) | Increment `ADMIN_SESSION_EPOCH` to invalidate all active admin sessions globally |
| `CRON_SECRET` | Bearer **Secret** | **Yes** | Constant-time auth (`x-cron-secret` or `Authorization: Bearer`) for `/api/jobs/reconcile` (`*/15 * * * *`) and `/api/jobs/purge` (`0 3 * * *`) in `vercel.json` |
| `VISITOR_HASH_SALT` | Privacy Salt (**Secret**) | **Yes** (`>=32` chars) | Daily HMAC for analytics visitor deduplication and inquiry IP rate-limiting |
| `COUPON_HASH_PEPPER`, `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET` | Crypto **Secrets** | Conditional / Future | Kept blank or set safely while commercial billing / IG automation remain paused |
| `RAZORPAY_*`, `META_*`, `INSTAGRAM_*` | Integration **Secrets** | Optional (Paused) | Must not break Biolio Bio when unset |

Note: Loopback HTTP (`localhost` / `127.0.0.1`) omits `Strict-Transport-Security` and CSP `upgrade-insecure-requests` (`next.config.ts`, `proxy.ts`), while real HTTPS production origins enforce both.

---

## 2. Local Verification Workflow

Use the consolidated verification script [scripts/verify-release.ps1](../scripts/verify-release.ps1):

```powershell
# Fast static checks (ESLint, Next typegen + tsc, Node unit tests — no Docker required)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -StaticOnly

# Single runtime E2E suite reusing running local Supabase and .next cache
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -Suites media_concurrency -SkipStatic
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -Suites auth_e2e -SkipStatic
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -Suites batch02_product_e2e -SkipStatic

# Full clean release gate (Docker, clean supabase db reset, 4 SQL tests, prod audit, clean build + smoke, all 5 runtime suites)
pnpm verify:full
```

---

## 3. Hosted Supabase Migration Ledger, Backup & Cutover Governance

1. **Preflight Inspection (`pnpm supabase:inspect`):**
   - Runs [scripts/supabase-remote.ps1](../scripts/supabase-remote.ps1) with `-Action inspect` (fail-closed against stale `SUPABASE_ACCESS_TOKEN` / wrong project refs).
   - If `VisibleCLIProjects` lists unrelated projects instead of `ainjrwbmsndsypbblqqo`, re-authenticate the Supabase CLI with the account owning organization `tsvieefitcgnhwistbmq` (`npx supabase logout` then `npx supabase login`).
2. **Known Migration Ledger Divergence (Requires Controlled Reconciliation):**
   - Local `supabase/migrations/` holds **46** SQL files (ending at `20261208010000_ensure_super_admin_permissions.sql`), whereas live `supabase_migrations.schema_migrations` historically recorded 32 baseline entries ending at `20261129151620`, legacy entries `20261015142820`/`20261015142901`, template timestamp split `20261123182511` vs local `20261123182252`, and out-of-band DDL effects for `008`–`016` and December Phase 01 migrations.
3. **Mandatory Backup & Restore Verification Before Any Remote Ledger Repair:**
   - Capture BOTH logical data + schema and schema-only backups via `pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-acl` and `--schema-only`, verify Supabase Dashboard daily backup/PITR retention, and test restore integrity into a separate non-production database/project before running any repair.
   - Only after verified backup, founder approval, and read-only CLI inspection (`npx --yes supabase migration list --remote`, `npx --yes supabase db diff --remote`), reconcile confirmed already-applied ledger versions cleanly (`supabase migration repair`) and apply genuine remaining forward migrations via `supabase db push --dry-run` -> `supabase db push`.

---

## 4. Production Launch & Dashboard Operations Checklist

- [ ] **Supabase CLI Auth & Ledger Reconciliation:** Authenticate CLI to org `tsvieefitcgnhwistbmq`, complete verified backup/restore drill, reconcile `schema_migrations`, and apply any verified pending forward migrations up through `20261208010000_ensure_super_admin_permissions.sql`.
- [ ] **Supabase Auth & Security Settings (`ainjrwbmsndsypbblqqo` Dashboard):**
  - Enable Leaked Password Protection (HIBP).
  - Verify Production Site URL & Redirect URLs (`/auth/callback`, `/auth/continue`, `/auth/reset-password`, `/reset-password`) match `https://www.biolio.site` / `https://biolio.site` cleanly (remove localhost redirects from dedicated production config if separated).
  - Verify Google OAuth client ID/secret and callback `https://ainjrwbmsndsypbblqqo.supabase.co/auth/v1/callback`.
  - Configure production custom SMTP & Auth rate limits (built-in Supabase email limits are capped).
  - Confirm Data API exposed schema is strictly `public` (`max_rows = 1000`) and Supabase Storage remains unused/disabled.
- [ ] **Legacy Edge Function `creator-api` Disposition:** Inspect 30-day invocations in Dashboard (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`); back up `creator_pages`/`page_tabs`/`page_blocks` if any legacy rows remain, then disable/remove `creator-api` with founder sign-off (`verify_jwt: false` service-role surface).
- [ ] **Founder Super Admin Bootstrap:** Provision the dedicated single founder `auth.users` account (holding ZERO creator workspaces), configure `ADMIN_EMAIL` and `ADMIN_PASSWORD_HASH` (scrypt hash, no hardcoded fallbacks) + `ADMIN_SESSION_SECRET` + `ADMIN_IP_ALLOWLIST`, and execute `public.admin_bootstrap_super_admin('<uuid>'::uuid)`.
- [ ] **Vercel Production Deployment:** Verify environment variables, custom canonical domain consistency (`https://www.biolio.site`), cron schedules (`/api/jobs/reconcile`, `/api/jobs/purge`) authenticating with `CRON_SECRET`, and run non-destructive live smoke checks (`/api/health`, `/api/ready`, marketing pages, creator login/public handle check, admin login gate).
