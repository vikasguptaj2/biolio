# 04 — Migration Reconciliation Report (`S02`, `S16`–`S19`)

Audit of local migrations under `supabase/migrations/` against live `supabase_migrations.schema_migrations` on remote project `ainjrwbmsndsypbblqqo`.

---

## 1. Local vs Live Remote Divergence Summary

- **Live `schema_migrations` count:** `32` recorded entries (ending at `20261129151620`).
- **Local `supabase/migrations/` files:** `41` files total (`39` baseline `000`–`038` + `20261123182252` + `20261203153000_phase01_reconcile_and_hardening.sql` + `20261204150000_phase01_final_hardening.sql`).
- **Five Observed Drift Conditions:**
  1. **Hotfix / Remote-First Core Entries:** `20261015142820` (`link_bio_core`) and `20261015142901` (`explicit_deny_policies`) exist in remote `schema_migrations` without identically named local files.
  2. **Unrecorded Local `008`–`016` Range:** Local files `008_v6_enterprise_entitlements_and_admin_lock.sql` through `016_v6_compliance_and_reserved_routes.sql` do not appear in remote `schema_migrations`, even though key objects from `012`, `015`, and `016` exist live via out-of-band execution.
  3. **Post-Execution Edit of `006_v6_seeds_and_bootstrap.sql`, Skipped `030`, & Timestamp Ordering:** Local `006` was edited after `20261103` execution (USD pricing, `17` templates, `ops_admin`, `'Creator'`), whereas remote ran an earlier seed. Repo numbering skips `030`, and local `031` (`20261126114716`) / `032` (`20261125094217`) & `033` (`114734`) / `034` (`114719`) carry inverted live timestamps.
  4. **Timestamp Split on Curated Templates:** Remote recorded `20261123182511_curated_creator_templates`, while the repo file is named `20261123182252_curated_creator_templates.sql`.
  5. **Out-of-Band Execution of `20261203153000` on `ainjrwbmsndsypbblqqo`:** Live schema inspection confirms all statements from `20261203153000_phase01_reconcile_and_hardening.sql` (including `admin_sessions.last_seen_at`, `free_default` alignment, `ig_state = 'locked'`, `6` `feature_flags` rows, `51` `reserved_handles`, `0` `auth_rls_initplan`/`multiple_permissive_policies`/`duplicate_index`/`rls_enabled_no_policy`, and `20` indexes reducing unindexed FKs from `66` to `46`) **are already applied live** (`updated_at: 2026-12-04 14:18:36 UTC`), **without** inserting `'20261203153000'` into `supabase_migrations.schema_migrations`.

---

## 2. Full Reconciliation Matrix

| Migration File / Version | Local Presence | Remote `schema_migrations` / Live State | Action / Resolution |
| :--- | :--- | :--- | :--- |
| `20261015142820_link_bio_core`, `20261015142901_explicit_deny_policies` | Remote only | **Applied** | Legacy v0 baseline already live; record/preserve during repair (do not drop) |
| `000_phase0_linksy_lockdown.sql` .. `007_v6_pgtap_and_privilege_verification.sql` | Local (`8` files) | **Applied** | Recorded in remote history (`006` seed divergence reconciled forward) |
| `008` .. `016` (`9` files) | Local (`9` files) | **Not in `schema_migrations`** | Objects applied out-of-band; mark applied after verifying live diff in CLI |
| `017` .. `029` (`13` files) | Local (`13` files) | **Applied** (`020` as `phase_1_bio_atomic_studio`, `021`–`029` as `v6_*`) | Active schema baseline |
| `(030 skipped)` | Absent | Absent | Intentional numbering gap preserved |
| `20261123182252_curated_creator_templates.sql` | Local (`182252`) | **Applied as `20261123182511`** | Reconcile timestamp mismatch (`migration repair`) during cutover |
| `031` .. `038` (`8` files, incl. `031_bio_snapshot_publication.sql`) | Local (`8` files) | **Applied** (`20261125094217` `032`, `20261126114716` `031`, `20261126114719` `034`, `20261126114734` `033`, `035`–`038`) | Already recorded in remote `schema_migrations`; check `supabase migration list` format parity before `db push` |
| `20261203153000_phase01_reconcile_and_hardening.sql` | Local (`Phase 01 pass 1`) | **SQL effects live (`2026-12-04 14:18:36Z`); missing `schema_migrations` row** | Run `supabase migration repair --status applied 20261203153000` (after CLI inspection & backup) rather than re-running unrecorded |
| `20261204150000_phase01_final_hardening.sql` | Local (`Phase 01 pass 2`, full S02 header) | **Not yet applied remotely** | **Apply via approved `supabase db push` after local `supabase db reset` + SQL tests** |

---

## 3. Summary of Forward Migrations (`20261203153000` + `20261204150000`)

1. **`20261203153000_phase01_reconcile_and_hardening.sql`:**
   - Adds `admin_sessions.last_seen_at`; aligns `admin_role_definitions.requires_mfa = false` and single-active `super_admin` `admin_bootstrap_super_admin(uuid)`.
   - Retires `billing_plans.id='free'`, aligns `free_default` (`Starter (Biolio Bio Free)`, `INR`), hardens `project_workspace_entitlements`, `is_module_unlocked`, and `admin_get_health_snapshot` (`dead_letter`/`paused`), drops 3 duplicate RPC overloads (`reserve_coupon_for_checkout` 10-arg, `process_razorpay_payment` 5-arg, `process_razorpay_refund` 3-arg).
   - Creates `service_role` IG credential RPCs, seeds `6` `feature_flags` rows & `'content'`/`'inquiries'` reserved handles, eliminates `auth_rls_initplan` / `multiple_permissive_policies` / `duplicate_index` / `rls_enabled_no_policy`, adds `deny_all_client_access` on 8 tables, and adds 20 covering indexes.
2. **`20261204150000_phase01_final_hardening.sql` (Stage S02 Hardened Follow-Up):**
   - Aligns `admin_manage_role(assign)` to `mfa_enforced = false`.
   - Sets column defaults `workspace_entitlements.ig_state = 'locked'` and `automation_monthly_action_quota = 0`.
   - Updates `bio_links_url_check` to match Bio Studio & `/r/[token]` (`https://`, `mailto:`, `tel:` without control characters).
   - Scopes all 12 legacy v0 IG RLS policies strictly `TO authenticated` (replacing `TO public`) and adds explicit `WITH CHECK` clauses to all `UPDATE` policies on `instagram_accounts`, `legacy_automation_rules_v0`, and `dm_logs`.
   - Revokes lingering unused `anon` `SELECT` column grants on `bio_profiles` & `bio_blog_posts`, narrows `authenticated` `INSERT` grants on `data_requests`, `moderation_appeals`, and `support_tickets` away from admin status/approval/assignment columns, and restricts `gen_opaque_token(integer)` from `PUBLIC` & `anon`.
   - Creates `39` covering B-tree FK indexes covering all active Bio, Analytics, Billing/Coupon, Moderation, Support, Admin, and Compliance foreign keys (leaving only `7` paused IG automation / `job_queue` FKs deferred).
   - Compensating rollback SQL for all non-destructive changes is documented in [22_PRODUCTION_MIGRATION_RUNBOOK.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/22_PRODUCTION_MIGRATION_RUNBOOK.md).
