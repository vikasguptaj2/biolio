# 22 — Production Migration & Cutover Runbook

> [!CAUTION]
> **Hard Safety Boundary:** Do **NOT** execute any step below against live Supabase project `ainjrwbmsndsypbblqqo` without explicit founder approval, a verified pre-change database backup, and successful local/staging verification first.

---

## 1. Local Verification First (Docker Desktop + Supabase CLI)

1. Start **Docker Desktop** and confirm `docker info` succeeds.
2. Ensure Supabase CLI is available (`npx supabase --version` or install native `supabase` binary).
3. Verify full migration replay locally from scratch (`000`..`038` + `20261123182252` + `20261203153000`):
   ```powershell
   Set-Location "C:\Users\vikas\AI-Product-OS\Projects\Biolio\web"
   supabase start
   supabase db reset
   ```
4. Execute transactional verification fixtures against the local DB (`BEGIN ... ROLLBACK`):
   - `supabase/tests/phase01_reconcile_checks.sql`
   - `supabase/tests/portfolio_publication.sql`
   - `supabase/tests/phase4_rls_isolation.sql` (requires two test workspaces if seeded)
5. Stop local stack cleanly (`supabase stop`) only after zero SQL errors.

---

## 2. Approved Remote Cutover Sequence (`ainjrwbmsndsypbblqqo` or Staging Twin)

### Step A — Mandatory Pre-Change Backup
```powershell
pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-privileges -f "biolio_pre_phase01_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"
```
Verify the dump file is non-empty and check Supabase Dashboard Backups (`21_SUPABASE_DASHBOARD_CHECKLIST.md`).

### Step B — Reconcile Migration History (Read Status First)
```powershell
supabase link --project-ref ainjrwbmsndsypbblqqo
supabase migration list
```
Only after confirming out-of-band object presence and matching live schema:
- Mark out-of-band historical files `008` through `016` and `031` if missing from `schema_migrations`, AND align `20261123182252` vs remote `20261123182511`:
  ```powershell
  # Run only after reviewing `supabase migration list` output side-by-side:
  supabase migration repair --status applied 008 009 010 011 012 013 014 015 016
  # Inspect 031 and 20261123182511 in migration list before choosing applied/reverted repair!
  ```
- Inspect dry-run plan before mutating:
  ```powershell
  supabase db push --dry-run
  ```

### Step C — Apply Forward Migration (`20261203153000_phase01_reconcile_and_hardening.sql`)
```powershell
supabase db push
```

### Step D — Post-Cutover Read-Only & Transactional Smoke Verification
1. Run `supabase/tests/phase01_reconcile_checks.sql` (wrapped in `BEGIN; ... ROLLBACK;`).
2. Verify live projection rows:
   ```sql
   SELECT id, name, currency, is_active_for_sale FROM public.billing_plans WHERE id IN ('free', 'free_default');
   SELECT workspace_id, bio_state, ig_state FROM public.workspace_entitlements;
   SELECT key, is_enabled FROM public.feature_flags ORDER BY key;
   SELECT handle, reason FROM public.reserved_handles WHERE handle IN ('content', 'inquiries');
   ```
3. Bootstrap single super_admin (replacing `<SINGLE_ADMIN_AUTH_USER_UUID>` with private admin `auth.users.id` that has ZERO `workspaces`/`workspace_members`):
   ```sql
   SELECT public.admin_bootstrap_super_admin('<SINGLE_ADMIN_AUTH_USER_UUID>'::uuid);
   ```
4. Deploy verified Next.js build with updated env vars (`ADMIN_EMAIL`, `ADMIN_PASSWORD_HASH`, `ADMIN_SESSION_SECRET`, `ADMIN_SESSION_EPOCH`, `ADMIN_IP_ALLOWLIST`), and verify:
   - `GET /api/health` (`200`)
   - `GET /nonexistent-biolio-test-404` (`404`, no `X-Powered-By`, security headers active)
   - Published creator page (`/vikasgupta` / `/vikasgupta28`) returns `200` and renders cleanly.

---

## 3. Rollback Strategy

If an unexpected issue occurs post-cutover:
1. **Preferred Method (Zero Drift):** Restore from the Step A `pg_dump` or Supabase Dashboard snapshot, OR roll back Next.js deployment independently if the regression is app-only.
2. **Targeted SQL Reverting Indexes / Policies (Forward Fix):**
   ```sql
   BEGIN;
   DROP INDEX IF EXISTS
     public.idx_bio_profiles_avatar_media,
     public.idx_bio_profiles_cover_media,
     public.idx_bio_profiles_template,
     public.idx_bio_profiles_published_version,
     public.idx_bio_gallery_media_asset,
     public.idx_bio_blog_cover_media,
     public.idx_bio_collaborations_logo_media,
     public.idx_analytics_events_bio_profile,
     public.idx_payments_subscription_id,
     public.idx_refund_events_workspace_id,
     public.idx_checkout_sessions_user_id,
     public.idx_checkout_sessions_coupon_redemption,
     public.idx_coupon_redemptions_code_id,
     public.idx_coupon_redemptions_promotion_id,
     public.idx_coupon_redemptions_subscription_id,
     public.idx_media_assets_uploaded_by,
     public.idx_support_messages_ticket_id,
     public.idx_moderation_cases_workspace_id,
     public.idx_moderation_appeals_case_id,
     public.idx_admin_audit_logs_actor_user;
   COMMIT;
   ```
   *(Restore prior function definitions for `project_workspace_entitlements`, `is_module_unlocked`, `admin_get_health_snapshot`, `admin_bootstrap_super_admin` from the Step A dump if needed; never delete data rows.)*
