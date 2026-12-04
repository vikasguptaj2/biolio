# 19 — Backup, Retention & Disaster Recovery Plan (`S24`)

---

## 1. Current Verification Boundary & SLA Posture

> [!IMPORTANT]
> **PITR & Automated Backup Status Unverified:** Point-in-Time Recovery (PITR), physical daily backup retention windows, and Supabase subscription add-ons on project `ainjrwbmsndsypbblqqo` are **NOT queryable via SQL or `supabase_mcp`**, and therefore **are NOT assumed enabled**. Before applying Phase 01 migrations or serving production traffic, the founder must inspect **Supabase Dashboard -> Project Settings -> Database -> Backups** and capture an explicit pre-change logical dump (`pg_dump`).

- **Target Launch Recovery Posture:** Capture a verified offline `pg_dump` before every schema cutover (`RPO = 0` at maintenance window boundaries); confirm Supabase Dashboard automated daily backups (`RPO <= 24h`) or PITR add-on for continuous production `RPO`, targeting `RTO <= 60 minutes` for controlled logical restore or rollback.
- **Automated Operational Data Pruning (`/api/jobs/purge`):** Daily `03:00 UTC` cron in `vercel.json` purges expired `instagram_webhook_events`, `analytics_events` (via `purge_expired_analytics()` RPC), `admin_login_attempts` / expired `admin_sessions` (`> 30d`), abandoned `checkout_sessions` (`> 7d`), expired `rate_limits` (`> 24h`), and stale `media_upload_intents` (`> 24h`).

---

## 2. Mandatory Pre-Cutover Logical Backup

Before modifying remote database `ainjrwbmsndsypbblqqo` (or any production project), capture a local verified custom dump:

1. **Full Schema + Data Custom Dump (PowerShell 5.1):**
   ```powershell
   pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-privileges -f "biolio_pre_phase01_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"
   ```
2. **Legacy Table Snapshot Export (Required Before Edge Function `creator-api` Retirement):**
   Export `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, and `contact_messages` alongside active `workspaces`, `bio_profiles`, `bio_published_versions`, and `workspace_entitlements`.

---

## 3. Incident Recovery Playbooks

| Failure Scenario | Primary Recovery Action | Data Impact & Protection |
| :--- | :--- | :--- |
| **Bad Migration / Schema Regression** | Restore the pre-cutover `pg_dump` (`pg_restore`) or Supabase Dashboard snapshot into a staging branch/DB, or run the targeted compensating rollback SQL in [22_PRODUCTION_MIGRATION_RUNBOOK.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/22_PRODUCTION_MIGRATION_RUNBOOK.md) | Zero destructive `DROP TABLE` / `TRUNCATE` statements in `20261203153000` or `20261204150000` |
| **Admin Credential or Cookie Compromise** | 1. Increment `ADMIN_SESSION_EPOCH` immediately in Vercel/runtime env (`1 -> 2`).<br>2. Generate a fresh scrypt `ADMIN_PASSWORD_HASH` and rotate `ADMIN_SESSION_SECRET`.<br>3. Tighten `ADMIN_IP_ALLOWLIST`.<br>4. Inspect immutable `public.admin_audit_logs` | All prior `admin_sessions` fail validation immediately on epoch mismatch (`lib/admin-auth.ts`) |
| **Creator Site Published Broken Content** | Republish a verified draft or inspect `public.bio_published_versions` immutable JSON snapshot history (`bio_profile_id`, `version_number`) | Every publish retains an append-only `bio_published_versions` snapshot row |
| **Account Erasure Dispute / Audit (`DPDP`)** | Inspect `public.security_events` (`event_type = 'account.erasure_request'`); deleted creators have `bio_profiles` unpublished & cleared, `instagram_credentials` purged, workspace set to `closed_anonymized`, and Auth login banned | `DELETE /api/account/delete` writes mandatory `security_events` audit record before anonymization |
| **Webhook / Checkout Desync (When Sales Enabled)** | Trigger `/api/jobs/reconcile` (`CRON_SECRET` auth); inspect `provider_events` and `refund_events` `idempotency_key` | DB constraints and idempotency keys prevent double charges/refunds |
| **Cloudinary Asset / Ledger Mismatch** | PostgreSQL `public.media_assets` tracks workspace ownership (`uploaded_by`, `delivery_type`, `lifecycle_state`); binaries reside in Cloudinary (`biolio/workspaces/{workspaceId}/{purpose}`) | Image deletions unbind DB references immediately; background Cloudinary binary sweep remains tracked for Phase 2 (`P2-10`) |
