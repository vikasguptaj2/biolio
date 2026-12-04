# 19 — Backup, Retention & Disaster Recovery Plan

---

## 1. Current Verification Boundary (Important Disclosure)

> [!IMPORTANT]
> **PITR & Automated Backup Status Unverified:** Point-in-Time Recovery (PITR), physical daily backup retention windows, and Supabase subscription add-ons on project `ainjrwbmsndsypbblqqo` are **NOT queryable via SQL or `supabase_mcp`**, and therefore **are NOT assumed enabled**. Before applying Phase 01 migrations or serving production traffic, the founder must inspect **Supabase Dashboard → Database → Backups** and record an explicit pre-change logical dump (`pg_dump`).

---

## 2. Mandatory Pre-Cutover Logical Backup

Before modifying remote database `ainjrwbmsndsypbblqqo` (or any production project), take a local encrypted/offline dump:

1. **Full Schema + Data Custom Dump:**
   ```bash
   pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --no-privileges -f biolio_pre_phase01_$(date +%Y%m%d_%H%M%S).dump
   ```
2. **Legacy Table Snapshot Export (Recommended Before Edge Function Retirement):**
   Export `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, and `contact_messages` (total `65` live rows) alongside `workspaces`, `bio_profiles`, and `workspace_entitlements`.

---

## 3. Incident Recovery Playbooks

| Failure Scenario | Primary Recovery Action | Data Impact & Protection |
| :--- | :--- | :--- |
| **Bad Migration / Schema Regression** | Restore pre-cutover `pg_dump` or Supabase Dashboard snapshot into a clean branch / staging DB, or execute targeted forward-fix SQL | Zero destructive `DROP TABLE` / `TRUNCATE` statements in `20261203153000` |
| **Admin Credential or Cookie Compromise** | 1. Increment `ADMIN_SESSION_EPOCH` immediately in Vercel/runtime env (`1 -> 2`).<br>2. Rotate `ADMIN_PASSWORD_HASH` and `ADMIN_SESSION_SECRET`.<br>3. Tighten `ADMIN_IP_ALLOWLIST`.<br>4. Inspect immutable `public.admin_audit_logs` | All active `admin_sessions` fail validation immediately on epoch mismatch (`lib/admin-auth.ts`) |
| **Creator Site Published Broken Content** | Republish a healthy draft or inspect `public.bio_published_versions` JSON snapshot history for `bio_profile_id` | Every publish stores an immutable `bio_published_versions` row (`snapshot`, `version_number`) |
| **Webhook / Checkout Desync (When Sales Enabled)** | Trigger `/api/jobs/reconcile` (`CRON_SECRET` Bearer auth); inspect `provider_events` and `refund_events` `idempotency_key` | Idempotency keys prevent double charges/refunds |
| **Cloudinary Asset / Link Mishap** | Metadata lives in `public.media_assets`; binaries remain in Cloudinary until lifecycle purge | Audit trail via `uploaded_by` & `lifecycle_state` |
