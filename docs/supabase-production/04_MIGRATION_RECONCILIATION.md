# 04 — Migration Reconciliation Report (`S16`–`S19`)

Audit of local migrations under `supabase/migrations/` against live `supabase_migrations.schema_migrations` on remote project `ainjrwbmsndsypbblqqo`.

---

## 1. Local vs Live Remote Divergence Summary

- **Live `schema_migrations` count:** `32` applied entries.
- **Local `supabase/migrations/` files:** `40` files total (`39` existing + `1` Phase 01 reconciliation migration `20261203153000_phase01_reconcile_and_hardening.sql`).
- **Four Observed Drift Causes:**
  1. **Hotfix / Remote-First Core Entries:** `20261015142820` (`link_bio_core`) and `20261015142901` (`explicit_deny_policies`) exist in remote `schema_migrations` without identically named local files.
  2. **Unrecorded Local `008`–`016` Range:** Local files `008_v6_enterprise_entitlements_and_admin_lock.sql` through `016_v6_compliance_and_reserved_routes.sql` do not appear in remote `schema_migrations`, even though key objects from `012` and `016` exist live via out-of-band execution.
  3. **Post-Execution Edit of `006_v6_seeds_and_bootstrap.sql` & Skipped `030`:** Local `006` was later modified (USD pricing, `17` templates, `ops_admin`, `'Creator'` display name, `6` `feature_flags` rows), whereas remote retains an earlier seed (`INR`, `8` templates with `3` active, `platform_admin`/`ops_engineer` roles, `0` `feature_flags` rows, duplicate `free` + `free_default` plans). Repo numbering also skips `030` between `029` and `031`.
  4. **Timestamp Split on Curated Templates:** Remote recorded `20261123182511_curated_creator_templates`, while the repo file is named `20261123182252_curated_creator_templates.sql`.

---

## 2. Full Reconciliation Matrix

| Migration File / Version | Local Presence | Remote `schema_migrations` Status | Action / Resolution |
| :--- | :--- | :--- | :--- |
| `20261015142820_link_bio_core`, `20261015142901_explicit_deny_policies` | Remote only | **Applied** | Legacy v0 baseline already live; record/preserve during repair (do not drop) |
| `000_phase0_linksy_lockdown.sql` .. `007_v6_pgtap_and_privilege_verification.sql` | Local (`8` files) | **Applied** | Recorded in remote history (`006` drift healed by `20261203153000`) |
| `008` .. `016` (`9` files) | Local (`9` files) | **Not in `schema_migrations`** | Objects largely applied out-of-band; `20261203153000` idempotently reconciles missing constraints/seeds/policies without re-running `008`–`016` destructively |
| `017` .. `029` (`13` files) | Local (`13` files) | **Applied** (`020` as `phase_1_bio_atomic_studio`, `021`–`029` as `v6_*`) | Active schema baseline |
| `(030 skipped)` | Absent | Absent | Intentional numbering gap preserved |
| `031_bio_snapshot_publication.sql` | Local | **Present locally; verify timestamp alignment** | Verified via `bio_publication_requests` / `publish_bio_snapshot` live presence; align via migration repair runbook before pushing |
| `20261123182252_curated_creator_templates.sql` | Local (`182252`) | **Applied as `20261123182511`** | Timestamp mismatch healed cleanly with `supabase migration repair --status applied` in cutover runbook |
| `032` .. `038` (`7` files) | Local (`7` files) | **Applied** (`creator_onboarding` .. `preserve_portfolio_item_visibility`) | Active Studio/Bio v6 baseline |
| `20261203153000_phase01_reconcile_and_hardening.sql` | Local (New Phase 01 forward migration) | **Not yet applied remotely** | **Prepared locally — awaiting local CLI run / remote approval** |

---

## 3. What `20261203153000_phase01_reconcile_and_hardening.sql` Reconciles

1. **Stage S08 (`admin_sessions` & Single Super Admin):** Adds `last_seen_at timestamptz` if missing; enforces single-active `super_admin`, workspace-member exclusion, and `mfa_enforced = false` in `admin_bootstrap_super_admin(uuid)` and `admin_role_definitions`.
2. **Stage S16 (Plans, Entitlements & Billing RPC Overloads):** Retires legacy `free` plan (`is_active_for_sale = false`), aligns `free_default` (`Starter (Biolio Bio Free)`, `INR`), updates `project_workspace_entitlements(uuid)` (`v_ig_state := 'locked'` fallback + snake_case/dot-notation key parity + backfills existing workspaces), and drops ambiguous legacy RPC overloads (`reserve_coupon_for_checkout` 10-arg `text/integer`, `process_razorpay_payment` 5-arg, `process_razorpay_refund` 3-arg).
3. **Stage S17 (RPC Hardening, IG Secret RPCs & Seeds):** Tightens `is_module_unlocked(uuid, text)` with active workspace membership check, aligns `admin_get_health_snapshot(uuid, text)` to `'dead_letter'`/`'paused'` `job_queue` states, creates `service_role`-only `upsert_instagram_credentials`, `get_instagram_credentials`, and `delete_instagram_credentials` RPCs, seeds `6` `feature_flags` rows, and reserves `'content'` and `'inquiries'` handles.
4. **Stages S18 & S19 (RLS Advisors & Index Hygiene):** Consolidates duplicate policies on `user_profiles` and `reserved_handles`, caches `auth.uid()` as `(SELECT auth.uid())` on `instagram_accounts`, `legacy_automation_rules_v0`, and `dm_logs`, adds explicit `deny_all_client_access` policies on all `8` service-only tables, drops duplicate `idx_analytics_events_workspace_time`, and creates `20` covering FK/lookup indexes.
