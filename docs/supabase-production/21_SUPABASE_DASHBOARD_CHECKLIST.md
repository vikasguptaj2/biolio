# 21 — Hosted Supabase & Vercel Dashboard Checklist (`S25`, `P2-10`, Task 10)

> [!IMPORTANT]
> **`supabase/config.toml` Does NOT Configure Hosted Supabase:** [`supabase/config.toml`](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/config.toml) governs only the **local** CLI stack (`supabase start`). Every Authentication, URL, OAuth, SMTP, Rate-Limit, Data API, Storage, Backup/PITR, and Edge Function setting on hosted project **`ainjrwbmsndsypbblqqo`** MUST be verified or applied directly in the hosted Supabase Dashboard before production launch.

---

## 1. Hosted Supabase Authentication, OAuth & Security Settings

- [ ] **Enable Leaked Password Protection (HIBP):**
  - *Location:* Supabase Dashboard -> **Authentication -> Sign In / Security**
  - *Action:* Enable HIBP breached-password protection to clear Advisor `auth_leaked_password_protection` (`WARN`).
- [ ] **Configure Site URL & Redirect URL Allowlist (parity with `config.toml`):**
  - *Location:* Supabase Dashboard -> **Authentication -> URL Configuration**
  - *Production Site URL:* `https://biolio.site`
  - *Required Production Redirect URLs:*
    - `https://biolio.site/auth/callback`
    - `https://biolio.site/auth/continue`
    - `https://biolio.site/auth/reset-password`
    - `https://biolio.site/reset-password`
  - *Local/Staging Only:* Retain matching `/auth/callback`, `/auth/continue`, `/auth/reset-password`, `/reset-password` under `http://localhost:3000` and `http://127.0.0.1:3000` only for dev/staging environments (remove localhost URLs from dedicated prod instances if separated).
- [ ] **Confirm Session, JWT & Email Sign-In Controls:**
  - *Location:* Supabase Dashboard -> **Authentication -> Sessions & Providers -> Email**
  - *Required Settings:* `jwt_expiry = 3600` (`1h`), `enable_refresh_token_rotation = true`, `refresh_token_reuse_interval = 10`s, `enable_signup = true`, `minimum_password_length >= 8`, `enable_confirmations = true`, `double_confirm_changes = true`, anonymous sign-ins **disabled**.
- [ ] **Verify Google OAuth Provider (if enabled for `/signin` / `/signup`):**
  - *Location:* Supabase Dashboard -> **Authentication -> Sign In / Providers -> Google**
  - *Action:* Confirm Client ID/Secret and authorized Google Cloud OAuth callback `https://ainjrwbmsndsypbblqqo.supabase.co/auth/v1/callback`.
- [ ] **Configure Production Custom SMTP & Auth Rate Limits:**
  - *Location:* Supabase Dashboard -> **Project Settings -> Authentication -> SMTP Settings** and **Authentication -> Rate Limits**
  - *Reason:* Default built-in Supabase email throughput is capped and unsuitable for production signup/recovery reliability.

---

## 2. Hosted PostgREST Data API, Storage & Backups

- [ ] **Lock Data API Exposed Schemas & Row Cap:**
  - *Location:* Supabase Dashboard -> **Project Settings -> Data API / API Settings**
  - *Required Posture:* Exposed schemas strictly `public` (`private_integrations` MUST stay unexposed); `max_rows = 1000`.
- [ ] **Confirm Supabase Storage Posture:**
  - *Location:* Supabase Dashboard -> **Storage**
  - *Expected Posture:* Unused / disabled in app (`Cloudinary` handles image storage; `storage.enabled = false` in local `config.toml`).
- [ ] **Verify Automated Backup Retention & PITR:**
  - *Location:* Supabase Dashboard -> **Project Settings -> Database -> Backups**
  - *Action:* Confirm daily backups and/or Point-in-Time Recovery (PITR) status against SLA, and verify a fresh local `pg_dump` before any migration cutover.

---

## 3. Legacy Edge Function `creator-api` & Vercel Runtime Settings

- [ ] **Review Legacy Edge Function `creator-api` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`):**
  - *Location:* Supabase Dashboard -> **Edge Functions -> `creator-api`**
  - *Action:* Check 30-day invocations; export `creator_pages`/`page_tabs`/`page_blocks` backup; once zero legacy dependency is confirmed and founder sign-off is given, delete/disable `creator-api` (`verify_jwt: false` service-role bypass risk).
- [ ] **Vercel Production Environment & Cron Schedule:**
  - Set secrets per [07_ENVIRONMENT_CONFIGURATION.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/07_ENVIRONMENT_CONFIGURATION.md) (`NEXT_PUBLIC_SITE_URL="https://biolio.site"`, `NEXT_PUBLIC_APP_URL="https://biolio.site"`, `NEXT_PUBLIC_BASE_DOMAIN="biolio.site"`, `VISITOR_HASH_SALT`, `CRON_SECRET`, `ADMIN_EMAIL`, rotated scrypt `ADMIN_PASSWORD_HASH`, `ADMIN_SESSION_SECRET`, `ADMIN_SESSION_EPOCH="1"`, static `ADMIN_IP_ALLOWLIST`).
  - Confirm `vercel.json` crons (`/api/jobs/reconcile` `*/15 * * * *`, `/api/jobs/purge` `0 3 * * *`) are active and authenticated via `CRON_SECRET`.
