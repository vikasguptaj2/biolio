# 21 — Supabase & Vercel Dashboard Verification Checklist (`P2-10`)

Items in this checklist exist outside SQL schema/code inspection and require manual verification in the Supabase & Vercel Dashboards before production launch.

---

## 1. Supabase Authentication & Security Settings

- [ ] **Enable Leaked Password Protection (HIBP):**
  - *Location:* Supabase Dashboard → **Authentication → Sign In / Security**
  - *Reason:* Live advisor `auth_leaked_password_protection` (`WARN`) reported HIBP breach-check protection disabled.
- [ ] **Verify Site URL & Redirect URL Allowlist:**
  - *Location:* Supabase Dashboard → **Authentication → URL Configuration**
  - *Required Production Site URL:* `https://biolio.site`
  - *Required Redirect URLs:* `https://biolio.site/auth/callback`, `https://biolio.site/auth/continue`, `https://biolio.site/auth/reset-password`, `https://biolio.site/reset-password` (plus local `http://localhost:3000/...` on dev projects).
- [ ] **Verify Custom SMTP Provider:**
  - *Location:* Supabase Dashboard → **Project Settings → Authentication → SMTP Settings**
  - *Reason:* Default Supabase built-in email limits are insufficient for signup/password recovery reliability in production.
- [ ] **Review Auth Rate Limits:**
  - *Location:* Supabase Dashboard → **Authentication → Rate Limits**

---

## 2. Database Backups & Edge Functions

- [ ] **Confirm Automated Backup Retention & PITR Status:**
  - *Location:* Supabase Dashboard → **Project Settings → Database → Backups**
  - *Action:* Confirm daily backups and/or Point-in-Time Recovery match launch SLA; capture pre-cutover snapshot before touching migrations.
- [ ] **Inspect Legacy Edge Function `creator-api` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`):**
  - *Location:* Supabase Dashboard → **Edge Functions → creator-api**
  - *Reason:* Currently `ACTIVE` with `verify_jwt: false`. Export `creator_pages`/`page_tabs`/`page_blocks` and obtain explicit founder sign-off to disable/delete once zero legacy traffic is confirmed.

---

## 3. Vercel / Runtime Environment Settings

- [ ] Configure production secrets matching [07_ENVIRONMENT_CONFIGURATION.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/07_ENVIRONMENT_CONFIGURATION.md).
- [ ] Set `NEXT_PUBLIC_SITE_URL="https://biolio.site"` and `NEXT_PUBLIC_BASE_DOMAIN="biolio.site"`.
- [ ] Populate `ADMIN_EMAIL`, a fresh scrypt `ADMIN_PASSWORD_HASH`, `ADMIN_SESSION_SECRET`, `ADMIN_SESSION_EPOCH="1"`, and static operator IPs in `ADMIN_IP_ALLOWLIST`.
- [ ] Confirm `vercel.json` crons (`/api/jobs/reconcile` `*/15 * * * *`, `/api/jobs/purge` `0 3 * * *`) are enabled with `CRON_SECRET`.
