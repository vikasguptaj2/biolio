# 22 — Production Migration & Cutover Runbook (`S02`, `S26`)

> [!CAUTION]
> **Hard Safety Boundary:** Do **NOT** execute any step below against live Supabase project `ainjrwbmsndsypbblqqo` without explicit founder approval, a verified pre-change database backup, and clean local `supabase db reset` + SQL fixture replay first.

---

## 1. Current Migration Inventory & Remote State

- **Local Migrations Pending Clean Reconciliation + Forward Push:**
  - `20261203153000_phase01_reconcile_and_hardening.sql`: Read-only verification on `ainjrwbmsndsypbblqqo` (`2026-12-04 14:18:36 UTC`) showed its SQL effects (`admin_sessions.last_seen_at`, `6` `feature_flags`, `free_default`, `upsert/get/delete_instagram_credentials`, `20` indexes, `deny_all_client_access` policies) are **already present live without a `supabase_migrations.schema_migrations` row** (`32` entries ending at `20261129151620`). Keep this file byte-identical and repair its `schema_migrations` status after confirming diff parity.
  - `20261204150000_phase01_final_hardening.sql`: **New unapplied forward migration** closing remaining S08 (`admin_manage_role` `mfa_enforced = false`), S11 (`bio_links_url_check` `tel:` parity), S16 (`workspace_entitlements` column defaults), S18 (IG v0 `TO authenticated` + `WITH CHECK`, revoking `anon` `bio_profiles`/`bio_blog_posts` column grants, scoping `authenticated` `INSERT` columns on workflow tables, locking `gen_opaque_token` from `PUBLIC`/`anon`), and S19 (`39` `idx_fk_*` active FK indexes).

---

## 2. Local Verification First (Docker Desktop + Supabase CLI)

1. Start **Docker Desktop** and confirm `docker info` succeeds.
2. Verify full clean replay from `000` through `20261204150000` locally:
   ```powershell
   Set-Location "C:\Users\vikas\AI-Product-OS\Projects\Biolio\web"
   supabase start
   supabase db reset
   ```
3. Execute transactional SQL verification fixtures (`BEGIN ... ROLLBACK`) against the local database (`psql "$localDbUrl" -v ON_ERROR_STOP=1 -f ...`):
   - `supabase/tests/phase01_reconcile_checks.sql`
   - `supabase/tests/portfolio_publication.sql`
   - `supabase/tests/phase4_rls_isolation.sql` (requires two seeded workspaces)
4. Stop local stack cleanly (`supabase stop`) only after zero SQL errors.

---

## 3. Approved Remote Cutover Sequence (`ainjrwbmsndsypbblqqo` or Staging Twin)

### Step A — Mandatory Pre-Change Backup
```powershell
pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-privileges -f "biolio_pre_phase01_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"
```
Confirm dump file is non-empty and verify Supabase Dashboard Backups ([21_SUPABASE_DASHBOARD_CHECKLIST.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/21_SUPABASE_DASHBOARD_CHECKLIST.md)).

### Step B — Reconcile Migration History (Read Status First)
```powershell
supabase link --project-ref ainjrwbmsndsypbblqqo
supabase migration list
```
After confirming `supabase migration list` side-by-side against live database objects:
1. Repair historical out-of-band entries (`008`–`016`, `031` if missing) plus `20261123182511` / `20261123182252` only as indicated by `supabase migration list`.
2. Mark `20261203153000` as applied ONLY after verifying live schema parity:
   ```powershell
   supabase migration repair --status applied 20261203153000
   ```
3. Inspect dry-run plan before pushing `20261204150000`:
   ```powershell
   supabase db push --dry-run
   ```

### Step C — Push Forward Final Hardening Migration (`20261204150000`)
```powershell
supabase db push
```

### Step D — Post-Cutover Read-Only & Transactional Smoke Verification
1. Run `supabase/tests/phase01_reconcile_checks.sql` (`BEGIN; ... ROLLBACK;`).
2. Verify live projection rows & tightening:
   ```sql
   SELECT id, name, currency, is_active_for_sale FROM public.billing_plans WHERE id IN ('free', 'free_default');
   SELECT workspace_id, bio_state, ig_state FROM public.workspace_entitlements;
   SELECT key, is_enabled FROM public.feature_flags ORDER BY key;
   SELECT column_default FROM information_schema.columns
   WHERE table_schema='public' AND table_name='workspace_entitlements'
     AND column_name IN ('ig_state','automation_monthly_action_quota');
   SELECT count(*) AS remaining_anon_col_grants FROM information_schema.role_column_grants
   WHERE table_schema='public' AND grantee='anon' AND table_name IN ('bio_profiles','bio_blog_posts');
   ```
3. Bootstrap single `super_admin` if not yet provisioned (replacing `<SINGLE_ADMIN_AUTH_USER_UUID>` with private admin `auth.users.id` holding ZERO workspaces):
   ```sql
   SELECT public.admin_bootstrap_super_admin('<SINGLE_ADMIN_AUTH_USER_UUID>'::uuid);
   ```
4. Deploy verified Next.js build and smoke test `/api/health` (`200`), `/nonexistent-biolio-test-404` (`404`), and published creator handles.

---

## 4. Compensating Rollback Strategy (`20261203153000` & `20261204150000`)

1. **Full Recovery:** Restore the Step A `pg_dump` snapshot or roll back the Next.js deployment independently if app-only.
2. **Compensating SQL for `20261204150000` (if targeted schema reversal is required without data loss):**
   ```sql
   BEGIN;
   DROP INDEX IF EXISTS
     public.idx_fk_bio_links_profile_workspace, public.idx_fk_bio_gallery_profile_workspace,
     public.idx_fk_bio_blog_posts_profile_workspace, public.idx_fk_bio_collaborations_profile_workspace,
     public.idx_fk_bio_contact_submissions_profile_workspace, public.idx_fk_bio_published_versions_profile_workspace,
     public.idx_fk_bio_published_versions_published_by, public.idx_fk_analytics_daily_agg_bio_profile,
     public.idx_fk_analytics_events_automation_rule, public.idx_fk_handle_history_workspace,
     public.idx_fk_media_upload_intents_actor, public.idx_fk_admin_role_permissions_perm,
     public.idx_fk_admin_sessions_role, public.idx_fk_admin_user_roles_assigned_by,
     public.idx_fk_admin_user_roles_role, public.idx_fk_data_requests_approved_by,
     public.idx_fk_data_requests_user_id, public.idx_fk_data_requests_workspace_id,
     public.idx_fk_moderation_appeals_resolved_by, public.idx_fk_moderation_appeals_submitted_by,
     public.idx_fk_moderation_appeals_workspace, public.idx_fk_moderation_cases_reviewed_by,
     public.idx_fk_support_messages_sender, public.idx_fk_support_tickets_assigned_admin,
     public.idx_fk_support_tickets_requester, public.idx_fk_security_events_actor_user,
     public.idx_fk_feature_flags_updated_by, public.idx_fk_platform_settings_updated_by,
     public.idx_fk_promotions_created_by, public.idx_fk_provider_events_workspace,
     public.idx_fk_refund_events_initiated_by, public.idx_fk_subscriptions_plan,
     public.idx_fk_coupon_code_batches_created_by, public.idx_fk_coupon_code_batches_last_exported_by,
     public.idx_fk_coupon_code_batches_promotion, public.idx_fk_coupon_codes_assigned_workspace,
     public.idx_fk_coupon_codes_batch, public.idx_fk_coupon_redemptions_plan,
     public.idx_fk_coupon_redemptions_redeemed_by;
   ALTER TABLE public.bio_links DROP CONSTRAINT IF EXISTS bio_links_url_check,
     ADD CONSTRAINT bio_links_url_check CHECK (url ~* '^(https://|mailto:)');
   GRANT EXECUTE ON FUNCTION public.gen_opaque_token(integer) TO anon;
   COMMIT;
   ```
   *(Restore prior function definitions, `workspace_entitlements` defaults, `20261203153000` `20` indexes / `8` `deny_all_client_access` policies / `upsert,get,delete_instagram_credentials`, and `GRANT` statements from the Step A dump if rolling back further.)*
