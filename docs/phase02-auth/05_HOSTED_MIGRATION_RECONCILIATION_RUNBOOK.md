# Biolio Phase 02 — Hosted Migration Ledger & Safe Cutover Procedure (`ainjrwbmsndsypbblqqo`)

> [!CAUTION]
> **Do NOT run `supabase db reset` against `ainjrwbmsndsypbblqqo` and do NOT repair/push remote migration history without explicit founder approval and a verified `pg_dump` backup first.**

## Current Ledger State

- **Local repository (`supabase/migrations/`):** `44` SQL files (`43` reviewed at `d965ac6d077d0b89fc83d3c399094f7ed4a777c0`, plus [`20261205180000_phase02_deletion_lease_fencing.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261205180000_phase02_deletion_lease_fencing.sql)).
- **Live remote `supabase_migrations.schema_migrations` (`ainjrwbmsndsypbblqqo`):** `32` recorded entries ending at `20261129151620`.
- **Observable Out-of-Band Divergence:**
  - `20261015142820_link_bio_core`, `20261015142901_explicit_deny_policies`, and timestamp split `20261123182511` (`20261123182252_curated_creator_templates.sql`) exist remotely per [`docs/supabase-production/04_MIGRATION_RECONCILIATION.md`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/04_MIGRATION_RECONCILIATION.md).
  - Local `008`–`016` and the four December hardening migrations (`20261203153000`, `20261204150000`, `20261204180000`, `20261205120000`) have verified observable effects present in live Supabase, without corresponding rows in remote `schema_migrations`.
  - Forward migration `20261205180000_phase02_deletion_lease_fencing.sql` (adding `update_account_deletion_progress` & `complete_account_deletion`) has not been pushed remotely yet.

## Backed-Up Reconciliation Procedure (Run Only After Founder Sign-Off)

1. **Take Mandatory Full Logical & Schema Backups First:**
   ```powershell
   pg_dump "$env:SUPABASE_DB_URL" --format=custom --no-owner --no-acl -f "biolio_pre_reconcile_$(Get-Date -Format yyyyMMdd_HHmmss).dump"
   pg_dump "$env:SUPABASE_DB_URL" --schema-only --no-owner --no-acl -f "biolio_pre_reconcile_schema_$(Get-Date -Format yyyyMMdd_HHmmss).sql"
   ```
2. **Inspect Exact Ledger Parity (Read-Only):**
   ```powershell
   npx --yes supabase migration list --linked
   ```
   Confirm whether `supabase_migrations.schema_migrations` lists the expected 32 baseline versions and which local versions (`008`–`016`, `20261123182252` vs `20261123182511`, and the 4 live December entries `20261203153000`, `20261204150000`, `20261204180000`, `20261205120000`) are absent.
3. **Repair Already-Applied Ledger Entries Without Re-Running Destructive DDL:**
   Only after confirming live object parity for each version (and never marking `20261205180000` applied prior to executing it):
   ```powershell
   # Reconcile legacy timestamp split & unrecorded out-of-band migrations verified live
   npx --yes supabase migration repair --status reverted 20261123182511
   npx --yes supabase migration repair --status applied 008 009 010 011 012 013 014 015 016 20261123182252 20261203153000 20261204150000 20261204180000 20261205120000
   ```
   *(Double-check exact version strings printed by `supabase migration list --linked` before executing `repair`.)*
4. **Push Only Unapplied Forward Migrations (`20261205180000`):**
   ```powershell
   npx --yes supabase db push --dry-run
   npx --yes supabase db push
   ```
5. **Post-Cutover Read-Only Verification:**
   - Verify `npx --yes supabase migration list --linked` shows full Local = Remote convergence (`44` migrations, preserving historical `20261015*` if kept or documented).
   - Run read-only REST check confirming `billing_plans` returns `200` for `anon`, and privileged RPCs (`consume_rate_limit`, `claim_or_create_account_deletion`, `update_account_deletion_progress`, `complete_account_deletion`) remain rejected (`401`/`403`/`404`) for `anon`/`authenticated`.
