# 22 — Production Migration & Cutover Runbook (`S02`, `S26`, Task 04)

> [!CAUTION]
> **Hard Safety Boundary:** Do **NOT** run destructive commands, unapproved DDL, or blind migration pushes against live Supabase project `ainjrwbmsndsypbblqqo`. Both `20261203153000` and `20261204150000` already have their SQL effects live out-of-band without `schema_migrations` entries — repair history first before pushing **`20261204180000_phase01_closure_hardening.sql`**.

---

## 1. Current Migration Inventory & Remote State

- **Live `supabase_migrations.schema_migrations`:** `32` rows ending at `20261129151620`.
- **Repo `supabase/migrations/`:** `42` files:
  - `20261203153000_phase01_reconcile_and_hardening.sql`: **SQL effects live out-of-band; missing `schema_migrations` row.** Keep byte-identical; mark `applied` via `supabase migration repair`.
  - `20261204150000_phase01_final_hardening.sql`: **SQL effects live out-of-band; missing `schema_migrations` row.** Keep byte-identical; mark `applied` via `supabase migration repair`.
  - `20261204180000_phase01_closure_hardening.sql`: **Unapplied forward closure migration** (Task 02 `is_module_unlocked` `SECURITY INVOKER` fix, Task 03 single-admin partial unique index/check/`admin_bootstrap_super_admin` lock/`admin_manage_role` assign block/`bootstrap_first_super_admin` revoke, Task 07 `feature.instagram_automation_enabled` flag, clamped `project_workspace_entitlements`, `billing_plans` IG/bundle off-sale, `apply_workspace_plan_entitlements` drop, `expire_due_bio_subscriptions` hardening).

---

## 2. Isolated Local Verification First (Docker Desktop + Supabase CLI)

1. Start **Docker Desktop** and verify `docker info` succeeds.
2. Execute a clean isolated reset and all 3 transactional SQL verification suites (`BEGIN ... ROLLBACK` inside `psql` with `ON_ERROR_STOP=1`):
   ```powershell
   Set-Location "C:\Users\vikas\AI-Product-OS\Projects\Biolio\web"
   supabase start
   supabase db reset
   # Resolve local DB URL cleanly via supabase status -o env, then run all 3 suites:
   # psql "$localDbUrl" -v ON_ERROR_STOP=1 -f supabase/tests/phase01_reconcile_checks.sql
   # psql "$localDbUrl" -v ON_ERROR_STOP=1 -f supabase/tests/portfolio_publication.sql
   # psql "$localDbUrl" -v ON_ERROR_STOP=1 -f supabase/tests/phase4_rls_isolation.sql
   ```
3. Stop local stack (`supabase stop`) after zero SQL errors.

---

## 3. Approved Remote Cutover Sequence (`ainjrwbmsndsypbblqqo` or Staging Twin)

### Step A — Mandatory Pre-Change Backup
```powershell
pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-privileges -f "biolio_pre_closure_$(Get-Date -Format 'yyyyMMdd_HHmmss').dump"
```
Verify non-empty dump and confirm automated backups/PITR in [21_SUPABASE_DASHBOARD_CHECKLIST.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/21_SUPABASE_DASHBOARD_CHECKLIST.md).

### Step B — Inspect & Repair Migration History (Never Blindly Re-Run Applied DDL)
```powershell
supabase link --project-ref ainjrwbmsndsypbblqqo
supabase migration list
```
After verifying `supabase migration list` side-by-side against live database objects:
1. Reconcile any unrecorded legacy local entries shown (`008`–`016` range + `20261123182511`/`20261123182252`) strictly per CLI output.
2. Mark both out-of-band Phase 01 migrations as applied ONLY after verifying live schema parity:
   ```powershell
   supabase migration repair --status applied 20261203153000
   supabase migration repair --status applied 20261204150000
   ```
3. Confirm **`20261204180000_phase01_closure_hardening.sql`** is the **only** pending migration:
   ```powershell
   supabase db push --dry-run
   ```

### Step C — Push Closure Migration (`20261204180000`)
```powershell
supabase db push
```

### Step D — Post-Cutover Read-Only & Transactional Smoke Verification
1. Run `supabase/tests/phase01_reconcile_checks.sql`, `supabase/tests/portfolio_publication.sql`, and `supabase/tests/phase4_rls_isolation.sql` (synthetic rollback-only) against staging/approved target.
2. Verify closure invariants:
   ```sql
   SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure('public.is_module_unlocked(uuid,text)'); -- expect false
   SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uidx_admin_user_roles_single_active';
   SELECT key, is_enabled FROM public.feature_flags WHERE key = 'feature.instagram_automation_enabled'; -- expect false
   SELECT id, module, is_active_for_sale FROM public.billing_plans WHERE module IN ('instagram_automation', 'bundle') OR id IN ('free', 'free_default');
   SELECT workspace_id, bio_state, ig_state, automation_monthly_action_quota FROM public.workspace_entitlements;
   ```
3. Bootstrap single `super_admin` if not yet provisioned (dedicated admin-only `auth.users.id` holding ZERO workspaces):
   ```sql
   SELECT public.admin_bootstrap_super_admin('<SINGLE_ADMIN_AUTH_USER_UUID>'::uuid);
   ```

---

## 4. Compensating Rollback Strategy (`20261203153000`, `20261204150000`, `20261204180000`)

1. **Full Recovery:** Restore the Step A `pg_dump` snapshot or roll back app deployment independently if app-only.
2. **Targeted Compensating SQL for `20261204180000` (if schema reversal without data loss is required):**
   ```sql
   BEGIN;
   DROP INDEX IF EXISTS public.uidx_admin_user_roles_single_active;
   ALTER TABLE public.admin_user_roles DROP CONSTRAINT IF EXISTS admin_user_roles_single_super_admin_only;
   COMMIT;
   ```
   *(Restore prior function bodies of `is_module_unlocked`, `admin_bootstrap_super_admin`, `admin_manage_role`, `project_workspace_entitlements`, `expire_due_bio_subscriptions`, plus prior `20261204150000` / `20261203153000` indexes/constraints/grants from the Step A `pg_dump`.)*
