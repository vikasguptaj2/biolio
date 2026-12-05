# Biolio Phase 02 — Migration Reproducibility & Schema Remediation

## Historical `provision_bio_workspace` Compatibility Guard

Clean local replays previously failed in [`supabase/migrations/20261123182252_curated_creator_templates.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261123182252_curated_creator_templates.sql) because both `032_creator_onboarding.sql` and [`035_provision_template_and_public_projects.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/035_provision_template_and_public_projects.sql) already declared `public.provision_bio_workspace(text, text, text, text)` with hardened admin-isolation and `handle` collision logic.

The forward compatibility guard (`to_regprocedure('public.provision_bio_workspace(text,text,text,text)') IS NULL`) in `20261123182252_curated_creator_templates.sql` preserves migration order cleanly without altering or renumbering `032`, `035`, or remote history.

## Forward Migration `20261205120000_phase02_auth_and_catalog_hardening.sql`

To make clean local database resets and hosted production parity completely self-contained, [`supabase/migrations/20261205120000_phase02_auth_and_catalog_hardening.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261205120000_phase02_auth_and_catalog_hardening.sql) closes three schema/runtime gaps forward-only:

1. **Reproducible `public.rate_limits` & `public.consume_rate_limit` (Task 01):**
   - Previous migration history inherited `consume_rate_limit` and `rate_limits` from unversioned `v0` Linksy database state (`20261015142820`/`20261015142901`), causing clean `supabase db reset` PostgREST probes to return `PGRST202`.
   - The migration idempotently creates `public.rate_limits (bucket_key text PRIMARY KEY, hit_count integer CHECK (hit_count >= 0), reset_at timestamptz NOT NULL)`, `idx_rate_limits_reset_at`, enables RLS with a `deny_all_client_access` policy for `anon, authenticated`, revokes client table privileges, and defines `public.consume_rate_limit(p_bucket_key text, p_window_seconds integer, p_max_hits integer)` (`VOLATILE SECURITY DEFINER`, `SET search_path = ''`, `SQLSTATE 22023` parameter validation, atomic `INSERT ... ON CONFLICT DO UPDATE` using `clock_timestamp()`). Execution is restricted exclusively to `service_role`.
2. **Separated Public vs. Admin Catalogue RLS Policies (Task 03):**
   - `004_v6_grants_and_complete_rls_policies.sql` previously evaluated `is_active_for_sale = TRUE OR public.has_admin_permission('plans.manage')` inside a single `SELECT` policy targeting `TO anon, authenticated` on `public.billing_plans` (and similarly on `public.platform_settings`). Because `has_admin_permission` rightly revokes `EXECUTE` from `PUBLIC` and `anon`, querying inactive rows caused `SQLSTATE 42501` (`permission denied for function has_admin_permission`) on anonymous Data API requests.
   - The migration separates `public_read_active_plans` (`TO anon, authenticated`, `USING (is_active_for_sale = true AND effective_from <= pg_catalog.now())`) from `admin_read_all_plans` (`TO authenticated`, `USING (public.has_admin_permission('plans.manage'))`), and splits `public.platform_settings` read policies the same way (`public_read_settings` vs. `admin_read_settings`), while preserving `REVOKE ... FROM PUBLIC, anon` on `has_admin_permission`.
3. **Account Deletion Unicity & Lease RPCs (Task 06):**
   - Adds partial unique index `uidx_data_requests_one_active_deletion` on `(user_id, workspace_id, request_type)` for active deletion states and introduces service-only `claim_or_create_account_deletion` (`pg_advisory_xact_lock`, outcome `claimed | in_progress | completed | legal_hold`) and `release_account_deletion_lease`.
4. **Schema Parity for Data Export (`public.payments.receipt_number`):**
   - Idempotently adds `receipt_number TEXT` on `public.payments` (`ADD COLUMN IF NOT EXISTS receipt_number TEXT`), aligning clean local resets with [`src/types/database.types.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/src/types/database.types.ts) and [`app/api/account/export/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/account/export/route.ts).
   - Ends with `NOTIFY pgrst, 'reload schema';`.

## Forward Migration `20261205180000_phase02_deletion_lease_fencing.sql`

To prevent an expired worker whose external Auth/API call exceeded the 60-second lease from overwriting a newer worker's checkpoint or finalized state, [`supabase/migrations/20261205180000_phase02_deletion_lease_fencing.sql`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/supabase/migrations/20261205180000_phase02_deletion_lease_fencing.sql) adds two `service_role`-only RPCs (`SECURITY DEFINER`, `SET search_path = ''`, row-locked `FOR UPDATE`):

- `public.update_account_deletion_progress(p_request_id, p_lease_owner, p_summary, p_lease_seconds)`: validates `leaseOwner` and non-expired `leaseExpiresAt` before writing a checkpoint, atomically extending `leaseExpiresAt`.
- `public.complete_account_deletion(p_request_id, p_lease_owner, p_requester_email, p_summary, p_completed_at)`: validates active lease ownership and `status = 'processing'` before transitioning to `'completed'`, returning `'lease_stolen'`, `'lease_expired'`, or `'already_completed'` safely instead of clobbering newer state.

## Repository Hygiene & Remote Ledger Status

- Tracked generated local CLI metadata files (`supabase/.branches/*`, `supabase/.temp/*`) were excluded via [`.gitignore`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/.gitignore) (`/supabase/.branches/`, `/supabase/.temp/`) and untracked from Git index while keeping [`.env.example`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/.env.example) sanitized.
- Remote migration-ledger alignment on Supabase project `ainjrwbmsndsypbblqqo` (`32` remote entries vs `44` local migration files, including the 4 live December migrations and new forward fencing migration `20261205180000`) is documented in [`05_HOSTED_MIGRATION_RECONCILIATION_RUNBOOK.md`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/phase02-auth/05_HOSTED_MIGRATION_RECONCILIATION_RUNBOOK.md) and must not be mutated without explicit founder approval.
