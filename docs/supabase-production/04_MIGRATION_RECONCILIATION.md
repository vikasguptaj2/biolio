# 04 — Migration Reconciliation Report (`S02`, `S16`–`S19`, Closure)

Audit of local migrations under `supabase/migrations/` against live `supabase_migrations.schema_migrations` on remote project `ainjrwbmsndsypbblqqo`.

---

## 1. Local vs Live Remote Divergence Summary

- **Live `schema_migrations` count:** `32` recorded entries (ending at `20261129151620`).
- **Local `supabase/migrations/` files:** `42` SQL files total (`38` numbered `000`–`038` with `030` skipped + `20261123182252` + `20261203153000` + `20261204150000` + `20261204180000`).
- **Confirmed Drift Conditions:**
  1. **Hotfix / Remote-First Core Entries:** `20261015142820` (`link_bio_core`) and `20261015142901` (`explicit_deny_policies`) exist in remote `schema_migrations` without identically named local files.
  2. **Unrecorded Local `008`–`016` Range:** Local files `008_v6_enterprise_entitlements_and_admin_lock.sql` through `016_v6_compliance_and_reserved_routes.sql` (`008`, `009`, `010`, ..., `015`, `016`) do not appear in remote `schema_migrations`, even though objects from `009`, `010`, `015`, and `016` exist live via out-of-band execution.
  3. **Post-Execution Edit of `006_v6_seeds_and_bootstrap.sql`, Skipped `030`, & Timestamp Ordering:** Local `006` was edited after `20261103` execution (USD pricing, `17` templates, `ops_admin`, `'Creator'`), whereas remote ran an earlier seed. Repo numbering intentionally skips `030`, and `031` (`20261126114716`) / `032` (`20261125094217`) & `033` (`114734`) / `034` (`114719`) carry inverted live timestamps.
  4. **Timestamp Split on Curated Templates:** Remote recorded `20261123182511_curated_creator_templates`, while the repo file is named `20261123182252_curated_creator_templates.sql`.
  5. **Out-of-Band Execution of BOTH `20261203153000` and `20261204150000` on `ainjrwbmsndsypbblqqo`:** Live inspection confirmed the schema, seed, RPC, RLS, grant, and index effects of **both** `20261203153000_phase01_reconcile_and_hardening.sql` and `20261204150000_phase01_final_hardening.sql` are already present on `ainjrwbmsndsypbblqqo` **without** corresponding rows in `supabase_migrations.schema_migrations`.
  6. **Unapplied Forward Closure Migration (`20261204180000_phase01_closure_hardening.sql`):** Authored locally to close remaining `is_module_unlocked`, single-admin DB invariant, and pilot entitlement lock gaps. Not yet applied remotely.

---

## 2. Full Reconciliation Matrix

| Migration File / Version | Local Presence | Remote `schema_migrations` / Live State | Action / Resolution |
| :--- | :--- | :--- | :--- |
| `20261015142820_link_bio_core`, `20261015142901_explicit_deny_policies` | Remote only | **Applied** | Legacy v0 baseline already live; record/preserve during repair (never drop) |
| `000_phase0_linksy_lockdown.sql` .. `007_v6_pgtap_and_privilege_verification.sql` | Local (`8` files) | **Applied** | Recorded in remote history (`006` seed divergence reconciled forward) |
| `008` .. `016` (`9` files, incl. `008`, `009`, `010`, `015`, `016`) | Local (`9` files) | **Not in `schema_migrations`** | Objects applied out-of-band; mark applied after verifying `supabase migration list` & live diff |
| `017` .. `029` (`13` files) | Local (`13` files) | **Applied** (`020` as `phase_1_bio_atomic_studio`, `021`–`029` as `v6_*`) | Active schema baseline |
| `(030 skipped)` | Absent | Absent | Intentional numbering gap preserved |
| `20261123182252_curated_creator_templates.sql` | Local (`182252`) | **Applied as `20261123182511`** | Align local/remote history (`supabase migration repair`) during cutover |
| `031` .. `038` (`8` files, incl. `031_bio_snapshot_publication.sql`) | Local (`8` files) | **Applied** (`20261125094217` `032`, `20261126114716` `031`, `20261126114719` `034`, `20261126114734` `033`, `035`–`038`) | Already recorded in remote `schema_migrations`; confirm filename/timestamp parity in `supabase migration list` |
| `20261203153000_phase01_reconcile_and_hardening.sql` | Local (historical) | **SQL effects live out-of-band; missing `schema_migrations` row** | Keep byte-identical; run `supabase migration repair --status applied 20261203153000` (after CLI diff verification & `pg_dump`) rather than re-running DDL |
| `20261204150000_phase01_final_hardening.sql` | Local (historical) | **SQL effects live out-of-band; missing `schema_migrations` row** | Keep byte-identical; run `supabase migration repair --status applied 20261204150000` (after CLI diff verification & `pg_dump`) rather than blindly re-running DDL |
| `20261204180000_phase01_closure_hardening.sql` | Local (closure) | **Not yet applied remotely** | **Apply ONLY via approved `supabase db push` after local `supabase db reset`, SQL tests, `pg_dump`, and history repair** |

---

## 3. Summary of Forward Hardening Migrations (`20261203153000`, `20261204150000`, `20261204180000`)

1. **`20261203153000_phase01_reconcile_and_hardening.sql` (live out-of-band):** Reconciles `admin_sessions.last_seen_at`, `requires_mfa = false`, `free`/`free_default`, initial `project_workspace_entitlements`, `admin_get_health_snapshot`, `upsert/get/delete_instagram_credentials`, `6` `feature_flags`, `'content'`/`'inquiries'` reserved handles, drops 3 redundant billing/coupon RPC overloads, consolidates RLS initplan/permissive policies, adds `deny_all_client_access` on 8 tables, and adds 20 indexes.
2. **`20261204150000_phase01_final_hardening.sql` (live out-of-band):** Aligns `admin_manage_role` (`mfa_enforced = false`), `workspace_entitlements` defaults (`ig_state = 'locked'`, quota `0`), `bio_links_url_check` (`https://`/`mailto:`/`tel:` without control chars), IG v0 RLS `TO authenticated` + `WITH CHECK`, revokes `anon` `bio_profiles`/`bio_blog_posts` grants, narrows `authenticated` `INSERT` columns on workflow tables, revokes `gen_opaque_token` from `PUBLIC`/`anon`, and creates `39` covering `idx_fk_*` indexes.
3. **`20261204180000_phase01_closure_hardening.sql` (new closure migration — pending cutover):**
   - Converts `public.is_module_unlocked(uuid, text)` from `SECURITY DEFINER` to `SECURITY INVOKER` so caller privilege (`authenticated` vs `service_role`) cannot be bypassed by function-owner identity (`postgres`) or `user_metadata`.
   - Enforces single active `super_admin` structurally via `uidx_admin_user_roles_single_active`, `admin_user_roles_single_super_admin_only`, advisory lock + second-admin `23505` guard in `admin_bootstrap_super_admin`, `0A000` assign block in `admin_manage_role`, and `REVOKE` on legacy `private_integrations.bootstrap_first_super_admin`.
   - Seeds `feature.instagram_automation_enabled = false`, hardens `project_workspace_entitlements` and `expire_due_bio_subscriptions` against accidental IG unlock during pilot, marks `instagram_automation`/`bundle` `billing_plans` `is_active_for_sale = false`, and drops legacy unrevoked `008` helper `apply_workspace_plan_entitlements` cleanly.
   - Compensating rollback SQL is documented in [22_PRODUCTION_MIGRATION_RUNBOOK.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/22_PRODUCTION_MIGRATION_RUNBOOK.md).
