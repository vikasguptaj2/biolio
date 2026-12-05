# Biolio Phase 02 — Hosted Migration Ledger & Safe Cutover Procedure (`ainjrwbmsndsypbblqqo`)

> [!CAUTION]
> **Do NOT run `supabase db reset` against `ainjrwbmsndsypbblqqo` and do NOT repair/push remote migration history without explicit founder approval and a verified `pg_dump` backup first.**

## Current Ledger State

- **Local repository (`supabase/migrations/`):** `44` SQL files (`43` reviewed at `d965ac6d077d0b89fc83d3c399094f7ed4a777c0`, plus [`20261205180000_phase02_deletion_lease_fencing.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261205180000_phase02_deletion_lease_fencing.sql)).
- **Live remote `supabase_migrations.schema_migrations` (`ainjrwbmsndsypbblqqo`):** `32` recorded entries ending at `20261129151620`.
- **Observable Out-of-Band Divergence:**
  - `20261015142820_link_bio_core`, `20261015142901_explicit_deny_policies`, and timestamp split `20261123182511` (`20261123182252_curated_creator_templates.sql`) exist remotely per [`docs/supabase-production/04_MIGRATION_RECONCILIATION.md`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/04_MIGRATION_RECONCILIATION.md).
  - Local `008`–`016` and all **five** December hardening migrations (`20261203153000`, `20261204150000`, `20261204180000`, `20261205120000`, and `20261205180000`) already have verified observable effects present in live Supabase (including `update_account_deletion_progress` and `complete_account_deletion` verified remotely), without corresponding rows in remote `schema_migrations`.
  - Do **not** blindly mark historical migrations as applied without verifying full schema/function equivalence first, and do **not** re-execute already-applied DDL over live production objects.

## Backed-Up Reconciliation Procedure (Run Only After Founder Sign-Off)

1. **Take Mandatory Full Logical & Schema Backups First:**
   ```powershell
   pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-acl -f "biolio_pre_reconcile_$(Get-Date -Format yyyyMMdd_HHmmss).dump"
   pg_dump "$env:SUPABASE_DB_URL" --schema-only --no-owner --no-acl -f "biolio_pre_reconcile_schema_$(Get-Date -Format yyyyMMdd_HHmmss).sql"
   ```
2. **Inspect Exact Ledger Parity & Live Schema Equivalence (Read-Only):**
   ```powershell
   npx --yes supabase migration list --linked
   npx --yes supabase db diff --linked
   ```
   Verify `supabase_migrations.schema_migrations` currently contains the 32 baseline entries and independently verify live schema/policy/function equivalence for every local version absent from `schema_migrations` (`008`–`016`, `20261123182252` vs `20261123182511`, and the five December entries `20261203153000`, `20261204150000`, `20261204180000`, `20261205120000`, `20261205180000`).
3. **Repair Already-Applied Ledger Entries ONLY for Equivalence-Verified Migrations:**
   Only after backup + founder approval + live equivalence confirmation for every version listed:
   ```powershell
   # Reconcile legacy timestamp split & verified out-of-band migrations without re-running DDL
   npx --yes supabase migration repair --status reverted 20261123182511
   npx --yes supabase migration repair --status applied 008 009 010 011 012 013 014 015 016 20261123182252 20261203153000 20261204150000 20261204180000 20261205120000 20261205180000
   ```
   *(Inspect exact versions printed by `supabase migration list --linked` before executing `repair`. If any object differs during step 2, apply a targeted forward fix first rather than marking it applied.)*
4. **Push Any Remaining Unapplied Forward Migrations (If Any):**
   ```powershell
   npx --yes supabase db push --dry-run
   npx --yes supabase db push
   ```
5. **Post-Cutover Read-Only Verification:**
   - Verify `npx --yes supabase migration list --linked` shows full Local = Remote convergence (`44` migrations, preserving historical `20261015*` if kept or documented).
   - Run read-only REST check confirming `billing_plans` returns `200` for `anon`, and privileged RPCs (`consume_rate_limit`, `claim_or_create_account_deletion`, `update_account_deletion_progress`, `complete_account_deletion`) remain rejected (`401`/`403`/`404`) for `anon`/`authenticated`.
