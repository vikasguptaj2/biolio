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
| `CRON_SECRET` | Bearer **Secret** | **Yes** | Constant-time auth (`x-cron-secret` or `Authorization: Bearer`) for `/api/jobs/reconcile` (`0 2 * * *`) and `/api/jobs/purge` (`0 3 * * *`) in `vercel.json` |
| `VISITOR_HASH_SALT` | Privacy Salt (**Secret**) | **Yes** (`>=32` chars) | Daily HMAC for analytics visitor deduplication and inquiry IP rate-limiting |
| `COUPON_HASH_PEPPER`, `CREATOR_MFA_RECOVERY_SECRET`, `TOKEN_ENCRYPTION_SECRET`, `OAUTH_STATE_SECRET` | Crypto **Secrets** | Conditional / Required for MFA & Credentials | `CREATOR_MFA_RECOVERY_SECRET` (`>=32` chars, plus optional `CREATOR_MFA_RECOVERY_KEYS_PREVIOUS`) signs creator MFA backup recovery codes (legacy `TOKEN_ENCRYPTION_SECRET` is verification-only; zero fallback to `ADMIN_SESSION_SECRET` / `SUPABASE_SERVICE_ROLE_KEY`). `INSTAGRAM_TOKEN_ENCRYPTION_KEY` (with optional `INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS`) & `INSTAGRAM_OAUTH_STATE_SECRET` encrypt IG tokens (`v1.<keyId8>.<payload>`) and sign OAuth states. |
| `INSTADM_MODE`, `INSTAGRAM_SANDBOX`, `RESEND_API_KEY`, `EMAIL_FROM` | Mode & Mail (**Config/Secret**) | Optional (Fail-Closed) | `INSTADM_MODE` defaults fail-closed to `disabled` in production and `sandbox` locally (`live` blocked while `CREATOR_PILOT.automationPaused = true`; `INSTAGRAM_SANDBOX=true` rejected if `NODE_ENV=production`). Transactional invite mail reports `delivered: false` unless `RESEND_API_KEY` + `EMAIL_FROM` confirm HTTP 2xx |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_REDIRECT_URI`, `INSTAGRAM_WEBHOOK_VERIFY_TOKEN`, `META_GRAPH_API_VERSION` | Instagram Login (**Config/Secret**) | Optional until Live OAuth | Official *Instagram API with Instagram Login* credentials prioritized ahead of legacy `META_APP_*` fallback; Graph API defaults to `v24.0`. `RAZORPAY_*` stays paused until billing launch. |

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
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -Suites instadm_phase3_e2e -SkipStatic
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -Suites instadm_phase4_e2e -SkipStatic

# Local SQL verification fixtures & concurrent DB queue verification (loopback Docker Postgres only)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-sql-tests.ps1

# Full release gate (non-destructive forward-only local migrations, exact supabase_db_biolio container + label validation, all discovered SQL fixtures + Phase 2/5 DB concurrency, prod audit, clean build + smoke, all 9 runtime suites)
pnpm verify:full

# Explicit clean-install disposable DB reset (ONLY when resetting an intentionally disposable local stack)
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode full -CleanInstallReset -AuthorizeDisposableLocalDb biolio-disposable-local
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

---

## 5. Meta Developer Configuration Guide (Instagram API with Instagram Login)

Follow this sequence before enabling Live Instagram OAuth on `https://biolio.site`:

> [!IMPORTANT]
> **Instagram App ID vs Parent Facebook App ID:** Under *Meta App Dashboard → Instagram → API setup with Instagram login*, Meta displays an **Instagram App ID** and **Instagram App Secret** distinct from the top-level Facebook App ID/Secret. Always place those Instagram Login values in `INSTAGRAM_APP_ID` and `INSTAGRAM_APP_SECRET` (kept prioritized ahead of `META_APP_*`). Using the parent Facebook App ID breaks token exchange on `api.instagram.com/oauth/access_token`.

### 9-Step Setup Sequence

1. **Create App:** In [Meta Developers](https://developers.facebook.com/), create a Business/Other app named `Biolio` (or select the existing `Biolio` app).
2. **Add Product:** Add **Instagram** and open **API setup with Instagram login** (do not configure legacy Basic Display or Facebook-Page-linked Login unless deliberately bridging legacy apps).
3. **Copy Credentials:** Copy **Instagram App ID** (`INSTAGRAM_APP_ID`) and **Instagram App Secret** (`INSTAGRAM_APP_SECRET`) into server environment secrets.
4. **Configure OAuth Redirect URI:** Under *Instagram Business Login Settings*, add:
   - Production: `https://biolio.site/api/instagram/callback` (set `INSTAGRAM_REDIRECT_URI` identically if pinned explicitly)
   - Local Live OAuth Test (optional): `http://localhost:3000/api/instagram/callback`
5. **Configure Compliance & Deletion Endpoints:** Under *App Settings → Basic* and Instagram webhooks/compliance hooks:
   - **Deauthorize Callback URL:** `https://biolio.site/api/webhooks/instagram/deauthorize`
   - **Data Deletion Request URL:** `https://biolio.site/api/webhooks/instagram/data-deletion`
   - **Privacy / Deletion Confirmation Status URL:** `https://biolio.site/privacy/data-deletion`
6. **Configure Encryption, Recovery & State Secrets:** Generate distinct 32+ character secrets for `INSTAGRAM_TOKEN_ENCRYPTION_KEY`, `INSTAGRAM_OAUTH_STATE_SECRET`, `CREATOR_MFA_RECOVERY_SECRET`, and `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` (zero fallback to admin/service-role keys). For zero-downtime rotation, set new primary keys in `INSTAGRAM_TOKEN_ENCRYPTION_KEY` / `CREATOR_MFA_RECOVERY_SECRET` and list retired keys comma-separated in `INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS` / `CREATOR_MFA_RECOVERY_KEYS_PREVIOUS`.
7. **Configure Webhooks & Ingestion Gate:** Point Meta Webhook callback to `https://biolio.site/api/webhooks/instagram` with `INSTAGRAM_WEBHOOK_VERIFY_TOKEN` and subscribe to `comments`, `messages`, `messaging_postbacks`, `live_comments`. `GET /api/webhooks/instagram` verifies the Meta handshake cleanly even before live dispatch opens; `POST /api/webhooks/instagram` validates `X-Hub-Signature-256` on bounded raw bytes (`<= 256 KB`) and safely returns `200 { status: "paused_live_ingestion" }` while `CREATOR_PILOT.automationPaused = true` or `feature.instagram_webhook_ingestion_enabled = false`. Keep `feature.instagram_automation_enabled = false` until Phases 6–7 launch unlock.
8. **Tester Roles Before App Review:** While the Meta app is in Development mode, add target Professional (`Business` / `Creator`) Instagram accounts under *App Roles → Roles → Instagram Testers* and accept the tester invite from the Instagram account's *Apps and Websites → Tester Invites* settings.
9. **App Review & Live Publish:** Record screencasts for `instagram_business_basic`, `instagram_business_manage_comments`, and `instagram_business_manage_messages`, complete Data Use Checkup, and switch the Meta app to Live mode only after end-to-end sandbox/staging approval and founder sign-off to unpause automation.

### Phase 5 & Phase 5.1 Local Verification Commands

```powershell
# 1. Apply pending forward-only local Supabase migrations & run SQL/concurrency checks
npx --yes supabase migration up
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/run-sql-tests.ps1

# 2. Regenerate database.types.ts cleanly after migrations pass, then run static & build checks
$typesOut = npx --yes supabase gen types typescript --local
[System.IO.File]::WriteAllText("$PWD\src\types\database.types.ts", ($typesOut -join "`n") + "`n", [System.Text.UTF8Encoding]::new($false))
node scripts/format-db-types.mjs src/types/database.types.ts
pnpm test; pnpm typecheck; pnpm lint; pnpm build

# 3. Focused concurrency & Playwright browser suites
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -Suites instadm_phase5_db,instadm_phase5_e2e,instadm_phase4_e2e,instadm_phase3_e2e,auth_e2e,batch02_product_e2e -SkipStatic
```

### Troubleshooting Reference

| Symptom / Code | Cause | Resolution |
| :--- | :--- | :--- |
| `PERSONAL_ACCOUNT_UNSUPPORTED` | Creator connected a Personal Instagram profile | Switch Instagram profile to **Creator** or **Business** in Instagram Settings and reconnect |
| `Invalid platform app` / `OAuthException` on token exchange | Parent Facebook App ID placed in `INSTAGRAM_APP_ID` | Replace with **Instagram App ID** & **Instagram App Secret** from *API setup with Instagram login* |
| `OAUTH_NONCE_INVALID` / `TOKEN_INVALID` | Replayed callback link, expired 10m state, or wrong user session | Initiate a fresh connection from **Dashboard → Automation → Instagram accounts** |
| `CHANNEL_NEEDS_REAUTH` (`190` / `401`) | Creator revoked access on Instagram or token expired past refresh window | Use **Reconnect** button on the account card (dependent rules remain paused until restored) |
| `MESSAGING_WINDOW_CLOSED` | DM reply outside Instagram's 24-hour customer service window | Expected Meta policy enforcement; wait for a new user DM/postback or use a valid human-agent window |
| `Waiting for webhook events` badge | Live connection healthy (`>=15m` since verify/connect) with no webhook traffic | Confirm Meta tester role is active, Webhook subscriptions (`POST .../subscribe`) succeeded, and app is enabled |

## 6. InstaDM Phase 7 Worker Operations & Reconciliation Runbook

- **Fail-Closed Pilot State:** Live Instagram automation (`CREATOR_PILOT.automationPaused = true`, `feature.instagram_automation_enabled = false`, `feature.instagram_webhook_ingestion_enabled = false`) stays paused by default. `POST /api/jobs/drain` stays retired (`501 OUTBOUND_WORKER_REQUIRED`), and `POST /api/jobs/instadm-worker` rejects `targetMode: "live"` with `409 FEATURE_PAUSED` unless all live feature flags, killswitches (`killswitch.instadm_global`, `killswitch.automation_dispatch`), and `LIVE_AUTOMATION_ENABLED=true` are deliberately enabled.
- **Running the Standalone Worker CLI (Sandbox or Authorized Live):**
  ```powershell
  Set-Location 'C:\Users\vikas\AI-Product-OS\Projects\Biolio\web'
  pnpm worker:instadm -- --mode=sandbox --once
  # Continuous polling with graceful SIGINT/SIGTERM drain:
  pnpm worker:instadm -- --mode=sandbox --poll-ms=3000 --lease-seconds=60
  ```
- **Reconciling `OUTCOME_UNKNOWN` Deliveries:**
  - Any delivery or attempt locked in `OUTCOME_UNKNOWN` (e.g., upstream Meta POST timeout or worker crash mid-`dispatching`) is **never auto-retried** and cannot be replayed via DLQ tools (`409 OUTCOME_UNKNOWN_REPLAY_FORBIDDEN`).
  - Operators inspect `Provider Send Attempts` in **Dashboard → Automation → Activity → Inspect** or `GET /api/admin/instadm/queues`, verify delivery in Meta Business Suite / webhook logs, and record an audited resolution (`confirmed_accepted` or `confirmed_not_sent`) with `evidenceType`, optional `evidenceRef`, and reason via the inline UI panel, `POST /api/instadm/activity/[id]`, or `POST /api/admin/instadm/queues`.
- **Canceling or Replaying Definitively Unsent Actions:** Unsent actions (`BLOCKED`, `READY`, `DEFERRED`, `RETRY_SCHEDULED`) can be canceled safely (`cancel_unsent`), and definitively unsent dead-letter jobs can be replayed with audit trail via `POST /api/admin/instadm/queues` (`replay_unsent_dead_letter`).

## 7. Phase 9 Maintenance Orchestrator, Key Rotation & Operational Runbook

- **Scheduled Maintenance Inside Existing `vercel.json` Crons:** Keep strictly `2` cron schedules (`/api/jobs/reconcile` & `/api/jobs/purge`). Both crons authenticate `CRON_SECRET` cleanly and invoke `runMaintenanceSuite(...)` across bounded budgets (`instadm_claim_maintenance_task` -> `instadm_complete_maintenance_task`), while `GET /api/jobs/refresh-tokens` fails closed (`409 FEATURE_PAUSED`) until pilot launch unlock.
- **Manual Founder Operations (`/admin/instadm`, `/admin/settings`):**
  - Inspect worker fleet health, `OUTCOME_UNKNOWN` reconciliations, cooldown connections, Meta deletion receipts, and manually run any of the `11` registered maintenance tasks (`POST /api/admin/instadm/overview` with step-up auth + audit reason).
  - Verify platform readiness across Supabase, Cloudinary, Meta/Instagram, Key Ring, Mail/Resend, Cron, Worker Fleet, and Pilot Safety flags on `/admin/settings` (`GET /api/admin/settings/diagnostics` never exposes raw secrets).
- **Zero-Downtime Key Rotation:** Generate new `INSTAGRAM_TOKEN_ENCRYPTION_KEY` (or `CREATOR_MFA_RECOVERY_SECRET`), place the prior key(s) in `INSTAGRAM_TOKEN_ENCRYPTION_KEYS_PREVIOUS`, deploy, and trigger `credential_encryption_rotation` via `/admin/instadm` to re-encrypt legacy ciphertexts safely under the active primary `key_id`.
- **Operational Email Notifications:** Configure workspace alert opt-ins & language (`en`/`es`) in `/dashboard/automation/settings` (`/api/instadm/settings/notifications`). When `RESEND_API_KEY` + `EMAIL_FROM` are unset, alerts deduplicate cleanly in `private_integrations.instadm_notification_deliveries` with honest status `skipped_unconfigured`.

## 8. Phase 10 Hardening, Manual DM Recovery & Phase 11 Scheduler Plan

- **Manual DM Idempotency & `outcome_unknown` Recovery:**
  - Both `/dashboard/automation/inbox` (`inbox-client.tsx`) and the inline Inbox tab in `/dashboard/automation/accounts` (`accounts-client.tsx`) send a draft-scoped `Idempotency-Key` header, omit client `recipientId`, and guard double-submits via ref locks.
  - Durable intents live in `private_integrations.instadm_manual_message_sends` (`FORCE ROW LEVEL SECURITY`, `UNIQUE (workspace_id, connection_id, idempotency_key)`). Expired `sending` leases (`45s`) transition to `outcome_unknown`, and missing `provider_message_id` responses are forced to `outcome_unknown` (never fabricated IDs).
  - Retrying the same `Idempotency-Key` returns `200` (`replay_sent`), `409 MESSAGE_SEND_IN_FLIGHT`, or `504 OUTCOME_UNKNOWN` without re-sending blindly. Operators must verify in Instagram/Meta Business Suite before creating a new message draft.
- **Truthful Cron & Admin Ops HTTP Codes:**
  - `/api/jobs/reconcile`, `/api/jobs/purge`, `/api/jobs/refresh-tokens`, and `POST /api/admin/instadm/overview` return honest HTTP statuses: `200` (`ok: true`, all requested tasks succeeded), `207` (`ok: false`, partial failure or upstream provider errors), `409` (`ALREADY_RUNNING` or `FEATURE_PAUSED`), `500` (`ok: false`, failed), and `503` (`FLAGS_UNAVAILABLE`). `purge` includes `abandoned_instadm_asset_cleanup` in failure checks and surfaces `skippedTaskKeys`.
- **Phase 11 Scheduler Plan for `instagram_token_refresh`:**
  - `vercel.json` intentionally retains strictly `2` cron schedules: `/api/jobs/reconcile` (`0 2 * * *`) and `/api/jobs/purge` (`0 3 * * *`).
  - `instagram_token_refresh` is **not scheduled** in Phase 10 because live Instagram integration remains paused (`CREATOR_PILOT.automationPaused = true`, `feature.instagram_automation_enabled = false`, `feature.instagram_webhook_ingestion_enabled = false`). Today it runs only via explicit `GET /api/jobs/refresh-tokens` (with `CRON_SECRET`, returning `409 FEATURE_PAUSED` while paused) or manual trigger in `/admin/instadm`.
  - **Phase 11 activation plan (after live Meta approval & founder unlock):** add a dedicated external scheduler (e.g., hourly/6-hourly Vercel Cron or GitHub/Supabase scheduled runner authenticated via `CRON_SECRET`) targeting `/api/jobs/refresh-tokens` with alerting on `207`/`500`/`503` and consecutive `409 ALREADY_RUNNING` overlaps, keeping per-account lease fencing and `token_version` checks active.
- **DPDP Export Completeness:** `GET /api/account/export` (`export_version: "1.3"`, `28` queries) detects truncation explicitly via `limit + 1` reads and emits `export_meta` (`workspace_id`, `scope`, `complete`, `truncated_tables`, `limits`, `counts`). If `export_meta.complete === false`, fulfill the data request using paginated SQL export before closing the compliance ticket.
